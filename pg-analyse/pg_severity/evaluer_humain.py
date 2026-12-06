"""Évaluation du Transformer de gravité contre le JUGEMENT HUMAIN (découpes du test jamais vues).

Pour chaque découpe : ratio de tissu abîmé = pixels « abîmés » / pixels de feuille.
  - Transformer (SegFormer entraîné sur les pseudo-masques corrigés)
  - règle couleur brute (ce que la plateforme utilisait avant)
On mesure à quel point ce ratio sépare les découpes jugées infectées des saines : AUC (sans seuil), et F1 avec un
seuil choisi sur la validation puis appliqué tel quel au test. Plus mIoU contre les masques corrigés du test.

    python -m pg_severity.evaluer_humain --modeles models/gravite_s0 models/gravite_s1 models/gravite_s2 --data donnees_gravite
"""
from __future__ import annotations

import argparse
import json
import random
import statistics as st
from pathlib import Path

import numpy as np
from PIL import Image
from sklearn.metrics import f1_score, precision_score, recall_score, roc_auc_score

from .infer import SeverityTransformer
from .pseudo_labels import pseudo_mask
from .train import miou


def ratio(m):
    leaf = (m > 0).sum()
    return float((m == 2).sum() / leaf) if leaf else 0.0


def charge(dossier: Path, noms):
    X, M = [], []
    for n in noms:
        X.append(np.asarray(Image.open(dossier / "images" / f"{n}.jpg").convert("RGB")))
        M.append(np.asarray(Image.open(dossier / "masks" / f"{n}.png")))
    return X, M


def meilleur_seuil(r, y):
    seuils = np.unique(np.round(np.r_[np.linspace(0, 0.9, 91)], 3))
    return float(max(seuils, key=lambda t: (f1_score(y, r >= t, zero_division=0), -abs(t - 0.1))))


def scores(r_val, y_val, r_te, y_te):
    t = meilleur_seuil(np.array(r_val), np.array(y_val))
    p = np.array(r_te) >= t
    return {"auc": round(roc_auc_score(y_te, r_te), 4), "seuil_val": t, "f1": round(f1_score(y_te, p), 4),
            "precision": round(precision_score(y_te, p, zero_division=0), 4), "rappel": round(recall_score(y_te, p), 4),
            "f1_seuil_10pc": round(f1_score(y_te, np.array(r_te) >= 0.10), 4)}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--modeles", nargs="+", required=True)
    ap.add_argument("--data", default="donnees_gravite")
    ap.add_argument("--size", type=int, default=128)
    ap.add_argument("--sortie", default="models/evaluation_gravite.json")
    a = ap.parse_args(argv)
    root = Path(a.data)
    import csv
    idx = {r["id"]: r for r in csv.DictReader(open(root / "index.csv", encoding="utf-8"))}
    te_noms = sorted(p.stem for p in (root / "test" / "masks").glob("*.png"))
    Xte, Mte = charge(root / "test", te_noms)
    yte = np.array([idx[n]["etiquette"] == "infecte" for n in te_noms])
    res = {"n_test": len(te_noms), "n_test_infectees": int(yte.sum()), "modeles": {}}
    couleur_te = [ratio(pseudo_mask(x)) for x in Xte]
    agg = []
    for md in a.modeles:
        meta = json.loads((Path(md) / "metrics.json").read_text())
        seed = meta["seed"]
        tr_noms = sorted(p.stem for p in (root / "train" / "masks").glob("*.png"))
        random.Random(seed).shuffle(tr_noms)
        va_noms = tr_noms[: max(1, len(tr_noms) // 6)]                # même découpage que train.py
        Xva, _ = charge(root / "train", va_noms)
        yva = np.array([idx[n]["etiquette"] == "infecte" for n in va_noms])
        st_ = SeverityTransformer(md, size=a.size)
        Pte = [st_.segment(x) for x in Xte]
        rte = [ratio(m) for m in Pte]
        rva = [ratio(st_.segment(x)) for x in Xva]
        m_iou, ious = miou(np.concatenate([p.ravel() for p in Pte]), np.concatenate([m.ravel() for m in Mte]))
        s = scores(rva, yva, rte, yte)
        s.update(miou_test=round(m_iou, 4), iou_tissu_abime=round(ious[2], 4), graine=seed)
        couleur = scores([ratio(pseudo_mask(x)) for x in Xva], yva, couleur_te, yte)
        res["modeles"][md] = {"transformer": s, "regle_couleur_meme_validation": couleur}
        agg.append(s)
        print(md, "Transformer", s, "| couleur", couleur)
    res["transformer_moyenne"] = {k: {"moyenne": round(st.mean(x[k] for x in agg), 4), "ecart_type": round(st.pstdev(x[k] for x in agg), 4)}
                                  for k in ("auc", "f1", "precision", "rappel", "miou_test", "iou_tissu_abime")}
    res["regle_couleur_auc_test"] = round(roc_auc_score(yte, couleur_te), 4)
    Path(a.sortie).write_text(json.dumps(res, indent=1, ensure_ascii=False))
    print(json.dumps({k: res[k] for k in ("transformer_moyenne", "regle_couleur_auc_test")}, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
