"""P3 · Indice de couverture des herbiers (part de chaque espèce) calculé pour CHAQUE image du test.

    python 7_indice_couverture.py --pred sorties/chaima_yolo11s/predictions_test_coco.json \
                                  --verite sorties/chaima_yolo11s/verite_test_coco.json --conf 0.25

Indice = surface couverte par l'union des boîtes de l'espèce / surface de l'image (posidonie, cymodocée, fond nu).
Calculé sur les prédictions du modèle ET sur la vérité terrain, pour mesurer l'erreur de l'indice (MAE, en points).
Sorties : sorties/indice_couverture_test.csv et .json (résumé).
"""
import argparse
import csv
import json
from pathlib import Path

import numpy as np

ICI = Path(__file__).resolve().parent
ECH = 4   # rasterisation à 1/4 de la résolution : largement assez précis pour une part de surface


def couverture(anns, w, h, noms):
    W, H = max(1, w // ECH), max(1, h // ECH)
    m = {n: np.zeros((H, W), bool) for n in noms.values()}
    for a in anns:
        x, y, bw, bh = a["bbox"]
        x1, y1 = int(max(0, x) / ECH), int(max(0, y) / ECH)
        x2, y2 = int(np.ceil(min(w, x + bw) / ECH)), int(np.ceil(min(h, y + bh) / ECH))
        m[noms[a["category_id"]]][y1:y2, x1:x2] = True
    tout = np.zeros((H, W), bool)
    r = {}
    for n, mk in m.items():
        r[n] = float(mk.mean())
        tout |= mk
    r["fond_nu"] = float(1 - tout.mean())
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pred", required=True)
    ap.add_argument("--verite", required=True)
    ap.add_argument("--conf", type=float, default=0.25)
    ap.add_argument("--sortie", default=str(ICI / "sorties" / "indice_couverture_test"))
    a = ap.parse_args()
    gt = json.loads(Path(a.verite).read_text())
    preds = [p for p in json.loads(Path(a.pred).read_text()) if p["score"] >= a.conf]
    noms = {c["id"]: c["name"] for c in gt["categories"]}
    noms = {k: ("cymodocee" if "cymodoc" in v.lower() else "posidonie" if "posidon" in v.lower() else v) for k, v in noms.items()}
    par_img_p, par_img_g = {}, {}
    for p in preds:
        par_img_p.setdefault(p["image_id"], []).append(p)
    for g in gt["annotations"]:
        par_img_g.setdefault(g["image_id"], []).append(g)
    lignes, err = [], {n: [] for n in list(noms.values()) + ["fond_nu"]}
    for im in gt["images"]:
        cp = couverture(par_img_p.get(im["id"], []), im["width"], im["height"], noms)
        cg = couverture(par_img_g.get(im["id"], []), im["width"], im["height"], noms)
        l = {"image": im["file_name"]}
        for n in cp:
            l[f"{n}_pred_%"] = round(100 * cp[n], 1)
            l[f"{n}_verite_%"] = round(100 * cg[n], 1)
            err[n].append(abs(cp[n] - cg[n]))
        l["espece_dominante_pred"] = max((k for k in cp if k != "fond_nu"), key=cp.get) if max(cp[k] for k in cp if k != "fond_nu") > 0 else "aucune"
        lignes.append(l)
    out = Path(a.sortie)
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out.with_suffix(".csv"), "w", newline="", encoding="utf-8") as f:
        wr = csv.DictWriter(f, fieldnames=list(lignes[0]))
        wr.writeheader()
        wr.writerows(lignes)
    resume = {"n_images": len(lignes), "seuil_conf": a.conf,
              "erreur_absolue_moyenne_points": {n: round(100 * float(np.mean(v)), 2) for n, v in err.items()},
              "couverture_moyenne_pred_%": {n: round(float(np.mean([l[f"{n}_pred_%"] for l in lignes])), 1) for n in err},
              "couverture_moyenne_verite_%": {n: round(float(np.mean([l[f"{n}_verite_%"] for l in lignes])), 1) for n in err}}
    out.with_suffix(".json").write_text(json.dumps(resume, indent=1, ensure_ascii=False))
    print(json.dumps(resume, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
