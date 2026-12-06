"""P1 · Jeu d'entraînement propre et équilibré, SANS toucher au test.

    python 6_dataset_propre.py --data "mergeddata.v8i.yolov11/data.yaml"
    → sorties/data_propre.yaml   (à utiliser pour tous les nouveaux entraînements)

1. Fuite : retire de TRAIN (et de VAL) les images presque identiques à une image du TEST (hachage dHash,
   distance ≤ 4 bits sur 64). Sur mergeddata : 37 images du test ont un quasi-doublon dans train.
   Sinon le score sur le test est gonflé (le modèle a « déjà vu » ces images).
2. Équilibrage (obligatoire au cahier des charges) : les images « cymodocée » sont moins nombreuses
   (≈ 1 680 contre 2 788) ; on les répète dans la liste d'entraînement jusqu'à la parité d'images.
3. Écrit sorties/controle_propre.json (avant / après) pour le rapport.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

from commun import SORTIES, preparer_dataset

IMG = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def dhash(p):
    a = np.asarray(Image.open(p).convert("L").resize((9, 8)), dtype=np.int16)
    return (a[:, 1:] > a[:, :-1]).flatten()


def especes(lbl: Path):
    if not lbl.exists():
        return set()
    return {l.split()[0] for l in lbl.read_text().splitlines() if l.strip()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--seuil", type=int, default=4)
    a = ap.parse_args()
    data, _ = preparer_dataset(a.data)
    racine = SORTIES / "dataset_boites"
    imgs = {s: sorted(p for p in (racine / s / "images").iterdir() if p.suffix.lower() in IMG) for s in ("train", "val", "test")}
    lbl = lambda p: p.parent.parent / "labels" / (p.stem + ".txt")

    H_test = np.array([dhash(p) for p in imgs["test"]])
    retirees, garde = {}, {}
    for s in ("train", "val"):
        garde[s], retirees[s] = [], 0
        for p in imgs[s]:
            if (H_test != dhash(p)).sum(1).min() <= a.seuil:
                retirees[s] += 1
            else:
                garde[s].append(p)

    cym = [p for p in garde["train"] if especes(lbl(p)) == {"0"}]
    pos = [p for p in garde["train"] if especes(lbl(p)) == {"1"}]
    autres = [p for p in garde["train"] if p not in set(cym) | set(pos)]
    petit, grand = (cym, pos) if len(cym) < len(pos) else (pos, cym)
    rep = [petit[i % len(petit)] for i in range(len(grand) - len(petit))]
    train = grand + petit + rep + autres

    (SORTIES / "train_propre.txt").write_text("\n".join(str(p.resolve()) for p in train))
    (SORTIES / "val_propre.txt").write_text("\n".join(str(p.resolve()) for p in garde["val"]))
    y = ["names:", "- cymodocee", "- posidonie", "nc: 2",
         f"train: {(SORTIES / 'train_propre.txt').resolve()}",
         f"val: {(SORTIES / 'val_propre.txt').resolve()}",
         f"test: {(racine / 'test' / 'images').resolve()}"]
    (SORTIES / "data_propre.yaml").write_text("\n".join(y) + "\n")
    ctrl = {"quasi_doublons_du_test_retires": retirees, "seuil_dhash": a.seuil,
            "train_avant": {"images_cymodocee": sum(especes(lbl(p)) == {"0"} for p in imgs["train"]),
                            "images_posidonie": sum(especes(lbl(p)) == {"1"} for p in imgs["train"])},
            "train_apres": {"images_cymodocee": len(cym) + (len(rep) if petit is cym else 0),
                            "images_posidonie": len(pos) + (len(rep) if petit is pos else 0),
                            "dont_repetitions": len(rep), "total": len(train)},
            "test": "inchangé (images jamais vues)"}
    (SORTIES / "controle_propre.json").write_text(json.dumps(ctrl, indent=1, ensure_ascii=False))
    print(json.dumps(ctrl, indent=1, ensure_ascii=False))
    print("→", SORTIES / "data_propre.yaml")


if __name__ == "__main__":
    main()
