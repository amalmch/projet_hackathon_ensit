"""Évaluation sur des données CORRIGÉES À LA MAIN (la seule évaluation qui compte pour le jury).

    python -m pg_severity.evaluate --model models/severity --data data/severity_valide --niveaux niveaux.csv

- data/severity_valide/images + masks : 50 à 100 découpes dont le masque a été corrigé à la main ;
- niveaux.csv (optionnel) : crop,espece,niveau  (niveau donné par un humain : très peu / moyennement infecté / infection critique).
Sorties : mIoU par classe, et pour les niveaux : exactitude, matrice de confusion, kappa de Cohen.
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import numpy as np
from PIL import Image

from . import LEVELS, level
from .infer import SeverityTransformer
from .train import miou


def kappa(cm: np.ndarray) -> float:
    n = cm.sum()
    po = np.trace(cm) / n
    pe = (cm.sum(0) * cm.sum(1)).sum() / n ** 2
    return float((po - pe) / (1 - pe)) if pe < 1 else 1.0


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--model")
    ap.add_argument("--data", required=True)
    ap.add_argument("--niveaux")
    ap.add_argument("--out", default="results/severity_eval.json")
    a = ap.parse_args(argv)
    st = SeverityTransformer(a.model)
    root = Path(a.data)
    P, G, ratios = [], [], {}
    for mf in sorted((root / "masks").glob("*.png")):
        img = np.asarray(Image.open(root / "images" / f"{mf.stem}.jpg").convert("RGB"))
        gt = np.asarray(Image.open(mf))
        pr = st.segment(img)
        P.append(pr.ravel()); G.append(gt.ravel())
        leaf = (pr > 0).sum()
        ratios[mf.stem] = float((pr == 2).sum() / leaf) if leaf else 0.0
    m, ious = miou(np.concatenate(P), np.concatenate(G))
    res = {"methode": st.mode, "n": len(ratios), "miou": round(m, 4), "iou": [round(v, 4) for v in ious]}
    if a.niveaux:
        cm = np.zeros((3, 3), int)
        for r in csv.DictReader(open(a.niveaux, encoding="utf-8")):
            if r["crop"] in ratios and r["niveau"] in LEVELS:
                cm[LEVELS.index(r["niveau"]), LEVELS.index(level(ratios[r["crop"]], r.get("espece", "posidonie")))] += 1
        if cm.sum():
            res.update(exactitude_niveaux=round(float(np.trace(cm) / cm.sum()), 4), kappa=round(kappa(cm), 4),
                       matrice_confusion={"lignes=vérité, colonnes=prédit": LEVELS, "valeurs": cm.tolist()})
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
    print(json.dumps(res, ensure_ascii=False))
    return res


if __name__ == "__main__":
    main()
