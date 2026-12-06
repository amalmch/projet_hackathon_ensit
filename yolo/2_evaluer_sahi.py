"""Étape 2 · Compare l'inférence normale et l'inférence découpée SAHI (Slicing Aided Hyper Inference) sur le split TEST.

SAHI découpe l'image en tuiles qui se chevauchent, détecte dans chaque tuile agrandie, puis fusionne :
les petites touffes d'herbier deviennent plus grandes pour le modèle. Le prix : une inférence par tuile.

    python 2_evaluer_sahi.py --data "mergeddata.v8i.yolov11/data.yaml" --modele sorties/yolo11s_s42/weights/best.pt
    options : --max-images 200 (plus rapide)  --modele best.onnx (marche aussi avec un modèle quantifié)

Sorties (sorties/sahi_<modèle>/) : comparaison.json, predictions_<config>_coco.json, exemples.jpg
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from commun import preparer_dataset, SORTIES, appareil, coco_map, coco_verite, images_du_split

CONFIGS = {
    # nom : (taille de tuile, chevauchement, fusion, garder la prédiction sur l'image entière)
    "normal_640": None,
    "sahi_320_chev20": (320, 0.20, "NMS", True),
    "sahi_416_chev25": (416, 0.25, "GREEDYNMM", True),
    "sahi_320_seul": (320, 0.20, "NMS", False),
    # Variante adaptée aux herbiers (objets souvent GRANDS) : prédiction normale pour les grandes zones,
    # + seulement les PETITES boîtes des tuiles (aire < 2 % de l'image, loin des bords de tuile) pour les petites touffes.
    "sahi_hybride_320": ("hybride", 320, 0.20),
}
AIRE_MAX_TUILE = 0.02


def main(a=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True)
    ap.add_argument("--modele", required=True)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--conf", type=float, default=0.05, help="seuil bas pour mesurer le mAP (SAHI impose NMS sous 0,05)")
    ap.add_argument("--max-images", type=int, default=0, help="0 = tout le split test")
    ap.add_argument("--configs", nargs="*", default=list(CONFIGS))
    a = ap.parse_args(a)

    import logging
    logging.getLogger("sahi").setLevel(logging.ERROR)
    from sahi import AutoDetectionModel
    from sahi.predict import get_prediction, get_sliced_prediction
    from PIL import Image

    data, _ = preparer_dataset(a.data)
    gt = coco_verite(data, "test")
    imgs = images_du_split(data, "test")
    if a.max_images:
        imgs = imgs[: a.max_images]
        garder = {p.name for p in imgs}
        gt["images"] = [i for i in gt["images"] if i["file_name"] in garder]
        idk = {i["id"] for i in gt["images"]}
        gt["annotations"] = [x for x in gt["annotations"] if x["image_id"] in idk]
    ids = {im["file_name"]: im["id"] for im in gt["images"]}
    dev = appareil()
    mod = AutoDetectionModel.from_pretrained(model_type="ultralytics", model_path=a.modele, confidence_threshold=a.conf,
                                             device="cuda:0" if dev != "cpu" else "cpu", image_size=a.imgsz)
    out_dir = SORTIES / f"sahi_{Path(a.modele).resolve().parent.parent.name}_{Path(a.modele).suffix[1:]}"
    out_dir.mkdir(parents=True, exist_ok=True)

    resultats = {}
    for nom in a.configs:
        cfg = CONFIGS[nom]
        preds, lat = [], []
        for k, p in enumerate(imgs):
            im = np.asarray(Image.open(p).convert("RGB"))
            t0 = time.perf_counter()
            if cfg is None:
                r = get_prediction(im, mod)
            elif cfg[0] == "hybride":
                r = hybride(im, mod, cfg[1], cfg[2], get_prediction, get_sliced_prediction)
            else:
                tuile, chev, fusion, standard = cfg
                r = get_sliced_prediction(im, mod, slice_height=tuile, slice_width=tuile, overlap_height_ratio=chev,
                                          overlap_width_ratio=chev, perform_standard_pred=standard, postprocess_type=fusion,
                                          postprocess_match_metric="IOS", postprocess_match_threshold=0.5, verbose=0)
            lat.append((time.perf_counter() - t0) * 1000)
            for o in r.object_prediction_list:
                x1, y1, x2, y2 = o.bbox.to_xyxy()
                preds.append({"image_id": ids[p.name], "category_id": int(o.category.id),
                              "bbox": [round(x1, 2), round(y1, 2), round(x2 - x1, 2), round(y2 - y1, 2)], "score": round(float(o.score.value), 5)})
        m = coco_map(gt, preds)
        m.update({"latence_ms_p50": round(float(np.percentile(lat, 50)), 1), "latence_ms_p95": round(float(np.percentile(lat, 95)), 1),
                  "n_images": len(imgs), "tuiles": None if cfg is None else (
                      {"hybride": True, "taille": cfg[1], "chevauchement": cfg[2], "aire_max_boite_tuile": AIRE_MAX_TUILE} if cfg[0] == "hybride"
                      else {"taille": cfg[0], "chevauchement": cfg[1], "fusion": cfg[2], "image_entiere_en_plus": cfg[3]})})
        resultats[nom] = m
        (out_dir / f"predictions_{nom}_coco.json").write_text(json.dumps(preds))
        print(f"{nom:18s} mAP50-95 {m['map50_95']:.4f}  mAP50 {m['map50']:.4f}  petits {m['map_petits']:.4f}  "
              f"p50 {m['latence_ms_p50']} ms  p95 {m['latence_ms_p95']} ms")

    ref = resultats.get("normal_640")
    if ref:
        for nom, m in resultats.items():
            m["gain_map50_95_vs_normal"] = round(m["map50_95"] - ref["map50_95"], 4)
            m["cout_latence_x"] = round(m["latence_ms_p50"] / max(ref["latence_ms_p50"], 1e-6), 2)
    (out_dir / "comparaison.json").write_text(json.dumps({"modele": a.modele, "resultats": resultats}, indent=1, ensure_ascii=False))
    planche(data, gt, out_dir, [c for c in a.configs if c in ("normal_640", "sahi_320_chev20", "sahi_hybride_320")][:3] or a.configs[:2])
    print(f"\nRésultats : {out_dir / 'comparaison.json'}\nExemples  : {out_dir / 'exemples.jpg'}")
    return resultats


class _Res:
    def __init__(self, l):
        self.object_prediction_list = l


def hybride(im, mod, tuile, chev, get_prediction, get_sliced_prediction):
    """Prédiction normale + petites boîtes trouvées dans les tuiles, fusion par NMS par classe."""
    import torch
    from torchvision.ops import batched_nms
    H, W = im.shape[:2]
    normal = get_prediction(im, mod).object_prediction_list
    tu = get_sliced_prediction(im, mod, slice_height=tuile, slice_width=tuile, overlap_height_ratio=chev, overlap_width_ratio=chev,
                               perform_standard_pred=False, postprocess_type="NMS", postprocess_match_metric="IOU",
                               postprocess_match_threshold=0.5, verbose=0).object_prediction_list
    pas = int(tuile * (1 - chev))
    bords = sorted({min(k * pas, max(W, H) - tuile) for k in range(0, max(W, H) // pas + 1)} | {min(k * pas, max(W, H) - tuile) + tuile for k in range(0, max(W, H) // pas + 1)})

    def pres_bord(v, limite):
        return any(abs(v - b) < 4 and 4 < b < limite - 4 for b in bords)
    petits = []
    for o in tu:
        x1, y1, x2, y2 = o.bbox.to_xyxy()
        if (x2 - x1) * (y2 - y1) > AIRE_MAX_TUILE * W * H:
            continue
        if pres_bord(x1, W) or pres_bord(x2, W) or pres_bord(y1, H) or pres_bord(y2, H):
            continue                      # boîte coupée par un bord de tuile : morceau d'un objet plus grand
        petits.append(o)
    tous = normal + petits
    if not tous:
        return _Res([])
    b = torch.tensor([o.bbox.to_xyxy() for o in tous], dtype=torch.float32)
    sc = torch.tensor([o.score.value for o in tous], dtype=torch.float32)
    cl = torch.tensor([o.category.id for o in tous])
    garde = batched_nms(b, sc, cl, 0.5).tolist()
    return _Res([tous[i] for i in garde])


def police(t):
    from PIL import ImageFont
    for f in ("DejaVuSans.ttf", "arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/arial.ttf"):
        try:
            return ImageFont.truetype(f, t)
        except OSError:
            pass
    return ImageFont.load_default()


def planche(data, gt, out_dir, colonnes, n=6, seuil=0.35):
    """Planche d'exemples à partir des prédictions COCO enregistrées : vérité terrain puis une colonne par configuration.
    Images choisies pour mélanger les deux espèces."""
    from PIL import Image, ImageDraw
    coul = {0: (255, 150, 40), 1: (40, 220, 90)}
    noms = {c["id"]: c["name"] for c in gt["categories"]}
    preds = {c: json.loads((out_dir / f"predictions_{c}_coco.json").read_text()) for c in colonnes
             if (out_dir / f"predictions_{c}_coco.json").exists()}
    colonnes = list(preds)
    par_img = {}
    for a in gt["annotations"]:
        par_img.setdefault(a["image_id"], []).append(a)
    cym = [i for i, v in par_img.items() if any(x["category_id"] == 0 for x in v)]
    pos = [i for i, v in par_img.items() if all(x["category_id"] == 1 for x in v)]
    choix = [l[k * len(l) // (n // 2)] for l in (cym, pos) for k in range(n // 2) if l][:n]
    dossier = {im["id"]: im for im in gt["images"]}
    base = Path(images_du_split(data, "test")[0]).parent
    W, f = 300, police(14)
    lignes = []
    for iid in choix:
        cases = []
        sources = [("Vérité terrain", [(x["bbox"], x["category_id"]) for x in par_img.get(iid, [])])]
        sources += [(c, [(x["bbox"], x["category_id"]) for x in preds[c] if x["image_id"] == iid and x["score"] >= seuil]) for c in colonnes]
        for titre, boites in sources:
            im = Image.open(base / dossier[iid]["file_name"]).convert("RGB")
            k = W / im.width
            im = im.resize((W, int(im.height * k)))
            d = ImageDraw.Draw(im)
            for (x, y, w, h), c in boites:
                d.rectangle([x * k, y * k, (x + w) * k, (y + h) * k], outline=coul.get(c, (80, 170, 255)), width=3)
            d.rectangle([0, 0, W, 20], fill=(0, 0, 0))
            d.text((5, 2), f"{titre} · {len(boites)} boîte(s)", fill=(255, 255, 255), font=f)
            cases.append(im)
        ligne = Image.new("RGB", (W * len(cases) + 4 * (len(cases) - 1), max(c.height for c in cases)), (20, 20, 20))
        for i, c in enumerate(cases):
            ligne.paste(c, (i * (W + 4), 0))
        lignes.append(ligne)
    if not lignes:
        return
    pl = Image.new("RGB", (lignes[0].width, sum(l.height + 4 for l in lignes) + 26), (20, 20, 20))
    d = ImageDraw.Draw(pl)
    d.text((6, 5), f"Orange = {noms.get(0)} · vert = {noms.get(1)} · prédictions de confiance ≥ {seuil}", fill=(255, 255, 255), font=f)
    y = 26
    for l in lignes:
        pl.paste(l, (0, y)); y += l.height + 4
    pl.save(out_dir / "exemples.jpg", quality=88)


if __name__ == "__main__":
    main()
