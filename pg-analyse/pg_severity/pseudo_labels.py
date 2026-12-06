"""Construit le jeu d'entraînement du Transformer à partir de mergeddata.

Aucun jeu public « herbier infecté » n'existe pour la posidonie et la cymodocée. On crée donc des
pseudo-masques par couleur (fond / tissu sain / tissu abîmé) sur les découpes des boîtes YOLO, nettoyés
par morphologie. Le Transformer apprend ensuite à généraliser au-delà des seuils de couleur.
IMPORTANT : corriger à la main 50 à 100 masques (CVAT, Label Studio) et les garder pour l'évaluation.

    python -m pg_severity.pseudo_labels --images mergeddata/train/images --labels mergeddata/train/labels --out data/severity
    # option : --etats etats.json  ({"image.jpg": ["sain","infecte",...]} dans l'ordre des lignes du .txt, issu du YOLO 2)
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from pg_analyse.config import CLASSES
from pg_analyse.vision import tissue_masks

EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def pseudo_mask(crop_rgb: np.ndarray) -> np.ndarray:
    """0 = fond (eau, sable), 1 = tissu sain, 2 = tissu abîmé."""
    green, damaged = tissue_masks(crop_rgb)
    k = np.ones((3, 3), np.uint8)
    green = cv2.morphologyEx(green.astype(np.uint8), cv2.MORPH_OPEN, k) > 0
    damaged = cv2.morphologyEx(damaged.astype(np.uint8), cv2.MORPH_OPEN, k) > 0
    m = np.zeros(crop_rgb.shape[:2], np.uint8)
    m[green] = 1
    m[damaged] = 2
    return m


def crops_from_yolo(img_rgb: np.ndarray, txt: Path, pad: float = 0.05):
    h, w = img_rgb.shape[:2]
    if not txt.exists():
        return
    for i, line in enumerate(txt.read_text().split("\n")):
        p = line.split()
        if len(p) < 5:
            continue
        c, cx, cy, bw, bh = int(p[0]), *map(float, p[1:5])
        x1, y1 = int(max(0, (cx - bw / 2 - pad * bw) * w)), int(max(0, (cy - bh / 2 - pad * bh) * h))
        x2, y2 = int(min(w, (cx + bw / 2 + pad * bw) * w)), int(min(h, (cy + bh / 2 + pad * bh) * h))
        if x2 - x1 >= 16 and y2 - y1 >= 16:
            yield i, CLASSES.get(c, str(c)), img_rgb[y1:y2, x1:x2]


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--out", default="data/severity")
    ap.add_argument("--etats", help="JSON des états (sain/infecte) donnés par le YOLO 2")
    ap.add_argument("--size", type=int, default=256)
    a = ap.parse_args(argv)
    etats = json.loads(Path(a.etats).read_text()) if a.etats else {}
    out = Path(a.out)
    (out / "images").mkdir(parents=True, exist_ok=True)
    (out / "masks").mkdir(parents=True, exist_ok=True)
    rows = []
    for f in sorted(Path(a.images).iterdir()):
        if f.suffix.lower() not in EXT:
            continue
        rgb = np.asarray(Image.open(f).convert("RGB"))
        for i, species, crop in crops_from_yolo(rgb, Path(a.labels) / (f.stem + ".txt")):
            etat = (etats.get(f.name) or [None] * (i + 1))[i] if f.name in etats else None
            crop = cv2.resize(crop, (a.size, a.size), interpolation=cv2.INTER_AREA)
            m = pseudo_mask(crop)
            leaf = (m > 0).sum()
            ratio = float((m == 2).sum() / leaf) if leaf else 0.0
            name = f"{f.stem}_{i}"
            Image.fromarray(crop).save(out / "images" / f"{name}.jpg", quality=92)
            Image.fromarray(m).save(out / "masks" / f"{name}.png")
            rows.append({"crop": name, "espece": species, "etat_yolo2": etat, "ratio_pseudo": round(ratio, 4)})
    with open(out / "index.csv", "w", newline="", encoding="utf-8") as fh:
        wr = csv.DictWriter(fh, fieldnames=["crop", "espece", "etat_yolo2", "ratio_pseudo"])
        wr.writeheader()
        wr.writerows(rows)
    print(f"{len(rows)} découpes → {out}")
    return rows


if __name__ == "__main__":
    main()
