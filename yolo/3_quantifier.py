"""Étape 3 · Quantification et mesure de la perte (cahier : « perte de quantification », latence p50/p95, taille).

Formats produits à partir de best.pt (entrée 640×640, lot 1) :
  onnx_fp32      référence pour le PC
  onnx_int8      ONNX Runtime, quantification statique INT8 (QDQ), calibrée sur des images d'entraînement ;
                 la tête de détection (décodage des boîtes) reste en FP32 : c'est elle qui perd le plus en INT8
  tflite_fp32    pour le téléphone Android (délégué GPU) — LiteRT / TFLite
  tflite_int8    pour le téléphone Android (CPU / NNAPI), INT8 complet calibré sur des images d'entraînement
  tflite_w8a16   poids INT8, activations INT16 : compromis précision / taille

    python 3_quantifier.py --data "mergeddata.v8i.yolov11/data.yaml" --modele sorties/yolo11s_s42/weights/best.pt
    options : --formats onnx_fp32 onnx_int8   --calib 200   --n-latence 100

Sortie : sorties/quantif_<modèle>/quantification.json  (mAP, perte vs FP32, taille, latence p50/p95 sur CE processeur)
"""
from __future__ import annotations

import argparse
import json
import shutil
import time
from pathlib import Path

import numpy as np

from commun import preparer_dataset, SORTIES, appareil, images_du_split

FORMATS = ["pytorch_fp32", "onnx_fp32", "onnx_int8", "tflite_fp32", "tflite_int8", "tflite_w8a16"]
PAR_DEFAUT = ["pytorch_fp32", "onnx_fp32", "onnx_int8", "tflite_fp32", "tflite_int8"]   # w8a16 : très lent sur CPU, à demander explicitement


def letterbox(img, taille=640):
    h, w = img.shape[:2]
    s = min(taille / h, taille / w)
    nh, nw = int(round(h * s)), int(round(w * s))
    import cv2
    r = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
    out = np.full((taille, taille, 3), 114, np.uint8)
    t, l = (taille - nh) // 2, (taille - nw) // 2
    out[t:t + nh, l:l + nw] = r
    return out


def onnx_int8(onnx_fp32: Path, calib: list[Path], sortie: Path, taille=640):
    import cv2
    import onnx
    from onnxruntime.quantization import (CalibrationDataReader, CalibrationMethod, QuantFormat, QuantType, quantize_static)
    from onnxruntime.quantization.shape_inference import quant_pre_process

    class Lecteur(CalibrationDataReader):
        def __init__(self):
            self.it = iter(calib)
            self.nom = onnx.load(str(onnx_fp32)).graph.input[0].name

        def get_next(self):
            p = next(self.it, None)
            if p is None:
                return None
            im = letterbox(cv2.cvtColor(cv2.imread(str(p)), cv2.COLOR_BGR2RGB), taille)
            return {self.nom: (im.transpose(2, 0, 1)[None].astype(np.float32) / 255.0)}

    pre = sortie.with_name(sortie.stem + "_pre.onnx")
    quant_pre_process(str(onnx_fp32), str(pre), skip_symbolic_shape=True)
    m = onnx.load(str(pre))
    # Tête de détection (dernier module) laissée en FP32 : décodage DFL, concaténation, sigmoïde.
    dernier = max(int(n.name.split("/")[1].split(".")[1]) for n in m.graph.node if n.name.startswith("/model."))
    # Branches cv2 (boîtes) et cv3 (classes) : quantifiées. Décodage (DFL, concat, sigmoïde, ancres) : FP32.
    exclus = [n.name for n in m.graph.node if n.name.startswith(f"/model.{dernier}/")
              and "/cv2" not in n.name and "/cv3" not in n.name]
    quantize_static(str(pre), str(sortie), Lecteur(), quant_format=QuantFormat.QDQ, per_channel=True,
                    activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8, calibrate_method=CalibrationMethod.MinMax,
                    nodes_to_exclude=exclus)
    pre.unlink(missing_ok=True)
    return sortie


def export_tflite(best, imgsz, q, data, frac):
    """Ultralytics récent : format « litert » + quantize=32/8/'w8a16'. Ancien (8.3) : format « tflite » + half/int8."""
    from ultralytics import YOLO
    try:
        return Path(YOLO(str(best)).export(format="litert", imgsz=imgsz, quantize=q, data=data, fraction=frac))
    except Exception as e:
        if "litert" not in str(e).lower() and "format" not in str(e).lower():
            raise
        if q == "w8a16":
            raise RuntimeError("w8a16 demande une version récente d'Ultralytics (pip install -U ultralytics)")
        kw = {"int8": True, "data": data, "fraction": frac} if q == 8 else {}
        return Path(YOLO(str(best)).export(format="tflite", imgsz=imgsz, **kw))


def latence(modele_path, imgs, taille, n):
    from ultralytics import YOLO
    m = YOLO(str(modele_path), task="detect")
    tot, inf = [], []
    for i, p in enumerate((imgs * (n // max(len(imgs), 1) + 1))[: n + 5]):
        r = m.predict(str(p), imgsz=taille, device="cpu", verbose=False, conf=0.25)[0]
        if i >= 5:                    # 5 passages de chauffe
            tot.append(sum(r.speed.values())); inf.append(r.speed["inference"])
    return {"p50_ms": round(float(np.percentile(tot, 50)), 1), "p95_ms": round(float(np.percentile(tot, 95)), 1),
            "inference_p50_ms": round(float(np.percentile(inf, 50)), 1), "fps": round(1000 / float(np.mean(tot)), 1)}


def main(a=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True)
    ap.add_argument("--modele", required=True, help="best.pt")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--formats", nargs="*", default=PAR_DEFAUT)
    ap.add_argument("--calib", type=int, default=200, help="images d'entraînement pour calibrer l'INT8")
    ap.add_argument("--n-latence", type=int, default=100)
    a = ap.parse_args(a)

    from ultralytics import YOLO
    data, _ = preparer_dataset(a.data)
    best = Path(a.modele).resolve()
    out = SORTIES / f"quantif_{best.parent.parent.name}"
    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(0)
    train = images_du_split(data, "train")
    calib = [train[i] for i in rng.choice(len(train), min(a.calib, len(train)), replace=False)]
    test = images_du_split(data, "test")

    fichiers = {"pytorch_fp32": best}
    base = YOLO(str(best))
    if {"onnx_fp32", "onnx_int8"} & set(a.formats):
        fichiers["onnx_fp32"] = Path(base.export(format="onnx", imgsz=a.imgsz, opset=17, simplify=True, dynamic=False))
    if "onnx_int8" in a.formats:
        fichiers["onnx_int8"] = onnx_int8(fichiers["onnx_fp32"], calib, out / f"{best.stem}_int8.onnx", a.imgsz)
    frac = min(1.0, a.calib / max(len(train), 1))
    for fmt, q in (("tflite_fp32", 32), ("tflite_int8", 8), ("tflite_w8a16", "w8a16")):
        if fmt not in a.formats:
            continue
        try:
            f = export_tflite(best, a.imgsz, q, str(data), frac)
            cible = out / f"{best.stem}_{fmt}.tflite"
            shutil.copy(f, cible)
            fichiers[fmt] = cible
        except Exception as e:
            print(f"[{fmt}] export impossible ici : {type(e).__name__}: {str(e)[:300]}")

    res = {}
    for fmt in [f for f in FORMATS if f in fichiers and f in a.formats]:
        p = fichiers[fmt]
        print(f"\n== {fmt} : {p.name}")
        v = YOLO(str(p), task="detect").val(data=str(data), split="test", imgsz=a.imgsz, batch=1, device="cpu",
                                           conf=0.001, iou=0.6, plots=False, verbose=False, project=str(out), name=f"val_{fmt}", exist_ok=True)
        res[fmt] = {"fichier": str(p), "taille_mo": round(p.stat().st_size / 1e6, 2), "map50": round(float(v.box.map50), 4),
                    "map50_95": round(float(v.box.map), 4), "precision": round(float(v.box.mp), 4), "rappel": round(float(v.box.mr), 4),
                    "latence_cpu_ici": latence(p, test[:50], a.imgsz, a.n_latence)}
        print(json.dumps(res[fmt], ensure_ascii=False))
    ref = res.get("pytorch_fp32") or res.get("onnx_fp32")
    for fmt, r in res.items():
        r["perte_map50_95_pts"] = round((ref["map50_95"] - r["map50_95"]) * 100, 2)
        r["perte_map50_pts"] = round((ref["map50"] - r["map50"]) * 100, 2)
        r["compression_x"] = round(res["pytorch_fp32"]["taille_mo"] / r["taille_mo"], 2) if "pytorch_fp32" in res else None
    (out / "quantification.json").write_text(json.dumps({"modele": str(best), "imgsz": a.imgsz, "n_calibration": len(calib),
                                                         "remarque": "latences mesurées sur le processeur de cette machine, pas sur le téléphone",
                                                         "formats": res}, indent=1, ensure_ascii=False))
    print("\nFormat        mAP50-95  perte(pts)  taille(Mo)  p50(ms)")
    for fmt, r in res.items():
        print(f"{fmt:13s} {r['map50_95']:.4f}    {r['perte_map50_95_pts']:+.2f}      {r['taille_mo']:6.2f}     {r['latence_cpu_ici']['p50_ms']}")
    return res


if __name__ == "__main__":
    main()
