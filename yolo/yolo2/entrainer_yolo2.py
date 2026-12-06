"""YOLO 2 · herbe saine / infectée (classification des découpes du YOLO 1), comparaison de 2 familles.

    python entrainer_yolo2.py --etiquettes etiquettes_yolo2.json [--graines 0 1 2] [--epoques 40]

- Étiquettes : faites à la main sur 320 découpes de mergeddata (page etiquetage_yolo2.html),
  240 tirées de train/val et 80 du test (jamais vues). « incertain » est exclu.
- Modèles comparés dans les mêmes conditions : YOLO11n-cls (famille 1) et YOLO26n-cls (famille 2),
  3 graines chacun → moyenne ± écart-type (exigence de rigueur du cahier des charges).
- Sortie : resultats_yolo2.json, resultats_yolo2.md, meilleur modèle copié en modeles/yolo2_etat.pt
"""
import argparse
import json
import random
import shutil
import statistics as st
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

ICI = Path(__file__).resolve().parent
DS = ICI / "dataset_yolo2"


def construire(etiq: dict, ech: list, graine: int, sur: int = 1):
    if DS.exists():
        shutil.rmtree(DS)
    tv = [d for d in ech if d["split"] != "test" and etiq.get(d["id"], "sain") != "incertain"]
    te = [d for d in ech if d["split"] == "test" and etiq.get(d["id"], "sain") != "incertain"]
    rnd = random.Random(graine)
    val = set()
    for cl in ("sain", "infecte"):                  # 20 % de validation, stratifiée
        ids = [d["id"] for d in tv if etiq.get(d["id"], "sain") == cl]
        rnd.shuffle(ids)
        val |= set(ids[: max(1, len(ids) // 5)])
    for d in tv + te:
        split = "test" if d["split"] == "test" else ("val" if d["id"] in val else "train")
        cl = etiq.get(d["id"], "sain")
        out = DS / split / cl
        out.mkdir(parents=True, exist_ok=True)
        rgb = np.asarray(Image.open(d["img"]).convert("RGB"))
        x1, y1, x2, y2 = d["box"]
        Image.fromarray(cv2.resize(rgb[y1:y2, x1:x2], (160, 160), interpolation=cv2.INTER_AREA)).save(out / f"{d['id']}.jpg", quality=92)
    for s in ("train", "val", "test"):
        for cl in ("sain", "infecte"):
            (DS / s / cl).mkdir(parents=True, exist_ok=True)
    for p in list((DS / "train" / "infecte").glob("*.jpg")):      # sur-échantillonnage de la classe rare
        for k in range(1, sur):
            shutil.copy(p, p.with_name(f"{p.stem}_r{k}.jpg"))
    return {s: {cl: len(list((DS / s / cl).glob("*.jpg"))) for cl in ("sain", "infecte")} for s in ("train", "val", "test")}


def probas(modele, split, imgsz):
    from ultralytics import YOLO
    m = YOLO(modele)
    vrai, pi, lat = [], [], []
    for cl in ("sain", "infecte"):
        for p in sorted((DS / split / cl).glob("*.jpg")):
            t = time.perf_counter()
            r = m.predict(str(p), imgsz=imgsz, verbose=False, device="cpu")[0]
            lat.append((time.perf_counter() - t) * 1000)
            vrai.append(cl == "infecte")
            pi.append(float(r.probs.data[[k for k, v in r.names.items() if "infect" in v][0]]))
    return np.array(vrai), np.array(pi), lat


def scores(vrai, pred):
    tp = int((vrai & pred).sum()); fp = int((~vrai & pred).sum()); fn = int((vrai & ~pred).sum()); tn = int((~vrai & ~pred).sum())
    prec = tp / (tp + fp) if tp + fp else 0.0
    rap = tp / (tp + fn) if tp + fn else 0.0
    return {"exactitude": (tp + tn) / len(vrai), "precision_infecte": prec, "rappel_infecte": rap,
            "f1_infecte": 2 * prec * rap / (prec + rap) if prec + rap else 0.0,
            "matrice": {"sain→sain": tn, "sain→infecte": fp, "infecte→sain": fn, "infecte→infecte": tp}}


def evaluer(modele, split="test", imgsz=128):
    """Seuil de décision choisi sur la VALIDATION (meilleur F1), puis appliqué tel quel au TEST."""
    vv, pv, _ = probas(modele, "val", imgsz)
    seuils = np.arange(0.2, 0.96, 0.05)
    seuil = float(max(seuils, key=lambda t: (scores(vv, pv >= t)["f1_infecte"], t)))
    vt, pt, lat = probas(modele, split, imgsz)
    r = scores(vt, pt >= seuil)
    r.update(seuil=round(seuil, 2), f1_seuil_0_5=scores(vt, pt >= 0.5)["f1_infecte"],
             latence_p50_ms=float(np.percentile(lat[3:], 50)), latence_p95_ms=float(np.percentile(lat[3:], 95)), n=len(vt))
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--etiquettes", required=True)
    ap.add_argument("--echantillon", default=str(ICI / "echantillon.json"))
    ap.add_argument("--modeles", nargs="+", default=["yolo11n-cls.pt", "yolo26n-cls.pt"])
    ap.add_argument("--graines", nargs="+", type=int, default=[0, 1, 2])
    ap.add_argument("--epoques", type=int, default=40)
    ap.add_argument("--imgsz", type=int, default=128)
    ap.add_argument("--sur", type=int, default=1, help="répétition des découpes infectées dans train")
    ap.add_argument("--sortie", default="resultats_yolo2")
    a = ap.parse_args()
    from ultralytics import YOLO
    from ultralytics.utils.torch_utils import get_flops, get_num_params

    etiq = json.loads(Path(a.etiquettes).read_text())
    ech = json.loads(Path(a.echantillon).read_text())
    res, meilleur = {"repartition": None, "modeles": {}}, (None, -1)
    for mod in a.modeles:
        runs = []
        for g in a.graines:
            res["repartition"] = construire(etiq, ech, g, a.sur)
            nom = f"{a.sortie}_{Path(mod).stem}_s{g}"
            t0 = time.time()
            YOLO(mod).train(data=str(DS), epochs=a.epoques, imgsz=a.imgsz, batch=32, seed=g, deterministic=True, device="cpu",
                            workers=2, project=str(ICI / "runs"), name=nom, exist_ok=True, verbose=False, plots=False,
                            fliplr=0.5, flipud=0.5, degrees=15, hsv_h=0.005, patience=15)
            best = ICI / "runs" / nom / "weights" / "best.pt"
            ev = evaluer(str(best), imgsz=a.imgsz)
            ev.update(graine=g, duree_min=round((time.time() - t0) / 60, 1))
            runs.append(ev)
            print(nom, {k: round(v, 3) for k, v in ev.items() if isinstance(v, float)})
            if ev["f1_infecte"] > meilleur[1]:
                meilleur = (best, ev["f1_infecte"])
        m = YOLO(mod).model
        agg = {k: {"moyenne": st.mean(r[k] for r in runs), "ecart_type": st.pstdev(r[k] for r in runs)}
               for k in ("exactitude", "precision_infecte", "rappel_infecte", "f1_infecte", "latence_p50_ms", "latence_p95_ms")}
        res["modeles"][mod] = {"parametres_M": round(get_num_params(m) / 1e6, 2), "gflops": round(get_flops(m, a.imgsz), 3), "imgsz": a.imgsz,
                               "agregat": agg, "runs": runs}
    (ICI / "modeles").mkdir(exist_ok=True)
    shutil.copy(meilleur[0], ICI / "modeles" / f"{a.sortie}_meilleur.pt")
    res["meilleur"] = str(meilleur[0])
    (ICI / f"{a.sortie}.json").write_text(json.dumps(res, indent=1, ensure_ascii=False))
    lignes = ["| Modèle | Param. (M) | GFLOPs | Exactitude | Précision infecté | Rappel infecté | F1 infecté | Latence p50 CPU (ms) |",
              "|---|---|---|---|---|---|---|---|"]
    f = lambda d: f"{d['moyenne']:.3f} ± {d['ecart_type']:.3f}"
    for mod, r in res["modeles"].items():
        g = r["agregat"]
        lignes.append(f"| {Path(mod).stem} | {r['parametres_M']} | {r['gflops']} | {f(g['exactitude'])} | {f(g['precision_infecte'])} | "
                      f"{f(g['rappel_infecte'])} | {f(g['f1_infecte'])} | {g['latence_p50_ms']['moyenne']:.1f} |")
    (ICI / f"{a.sortie}.md").write_text("\n".join(lignes) + f"\n\nRépartition des découpes : {res['repartition']}\n")
    print("\n".join(lignes))


if __name__ == "__main__":
    main()
