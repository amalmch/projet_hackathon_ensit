"""Analyse d'un dossier d'images → CSV de l'indice de couverture (livrable P3 du cahier).

    python -m pg_analyse.batch --images test/images --model best.pt --out couverture_test.csv
    python -m pg_analyse.batch --images test/images --labels test/labels --out couverture_verite.csv

Avec --labels (fichiers YOLO .txt), on calcule la couverture « vraie » à partir des annotations :
utile pour mesurer l'erreur de l'indice de couverture prédit.
"""
from __future__ import annotations

import argparse
import csv
from pathlib import Path

import numpy as np
from PIL import Image

from .detections import Detection, YoloRunner
from .config import CLASSES
from .vision import analyse_image

EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def yolo_labels(txt: Path, w: int, h: int) -> list[Detection]:
    out = []
    if txt.exists():
        for line in txt.read_text().split("\n"):
            p = line.split()
            if len(p) >= 5:
                c, cx, cy, bw, bh = int(p[0]), *map(float, p[1:5])
                out.append(Detection(CLASSES.get(c, str(c)), 1.0, ((cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h)))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True)
    ap.add_argument("--model")
    ap.add_argument("--labels")
    ap.add_argument("--out", default="couverture.csv")
    a = ap.parse_args(argv)
    if not a.model and not a.labels:
        ap.error("--model ou --labels")
    runner = YoloRunner(a.model) if a.model else None
    rows = []
    for f in sorted(Path(a.images).iterdir()):
        if f.suffix.lower() not in EXT:
            continue
        rgb = np.asarray(Image.open(f).convert("RGB"))
        h, w = rgb.shape[:2]
        dets = runner(rgb) if runner else yolo_labels(Path(a.labels) / (f.stem + ".txt"), w, h)
        r = analyse_image(rgb, dets)
        e = r["especes"]
        rows.append({"image": f.name, "couv_posidonie": e["posidonie"]["couverture"], "couv_cymodocee": e["cymodocee"]["couverture"],
                     "couv_totale": r["couverture_totale"], "fond_nu": r["fond_nu"], "indice_sante": r["indice_sante"],
                     "necrose": r["necrose"], "gravite": r["gravite"], "n_pos": e["posidonie"]["n_detections"],
                     "n_cym": e["cymodocee"]["n_detections"]})
    with open(a.out, "w", newline="", encoding="utf-8") as fh:
        wr = csv.DictWriter(fh, fieldnames=list(rows[0].keys()) if rows else ["image"])
        wr.writeheader()
        wr.writerows(rows)
    if rows:
        print(f"{len(rows)} images · couverture moyenne {np.mean([r['couv_totale'] for r in rows])*100:.1f} % → {a.out}")
    return rows


if __name__ == "__main__":
    main()
