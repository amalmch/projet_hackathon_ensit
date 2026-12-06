"""Petit dataset synthétique au format Roboflow (polygones + boîtes) pour vérifier que le code tourne."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

racine = Path(sys.argv[1] if len(sys.argv) > 1 else "faux_mergeddata")
rng = np.random.default_rng(0)
for split, n in (("train", 120), ("valid", 30), ("test", 30)):
    (racine / split / "images").mkdir(parents=True, exist_ok=True)
    (racine / split / "labels").mkdir(parents=True, exist_ok=True)
    for k in range(n):
        im = Image.new("RGB", (640, 640), tuple(int(v) for v in rng.integers([20, 60, 90], [50, 110, 150])))
        d = ImageDraw.Draw(im)
        lignes = []
        for _ in range(rng.integers(1, 5)):
            c = int(rng.integers(0, 2))
            w, h = rng.integers(60, 260, 2)
            x, y = rng.integers(0, 640 - w), rng.integers(0, 640 - h)
            for i in range(int(w // (5 if c == 1 else 9))):     # 1 = posidonie (rubans larges), 0 = cymodocée (fins)
                xx = x + i * (5 if c == 1 else 9) + rng.integers(0, 3)
                d.line([(xx, y + h), (xx + rng.integers(-10, 10), y)], fill=(50, 140, 60) if c == 1 else (110, 190, 80), width=6 if c == 1 else 2)
            if rng.random() < 0.5:   # polygone (comme les étiquettes Roboflow de mergeddata)
                pts = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
                lignes.append(f"{c} " + " ".join(f"{px/640:.5f} {py/640:.5f}" for px, py in pts))
            else:
                lignes.append(f"{c} {(x+w/2)/640:.5f} {(y+h/2)/640:.5f} {w/640:.5f} {h/640:.5f}")
        im.save(racine / split / "images" / f"img{k:03d}.jpg", quality=90)
        (racine / split / "labels" / f"img{k:03d}.txt").write_text("\n".join(lignes))
(racine / "data.yaml").write_text("train: ../train/images\nval: ../valid/images\ntest: ../test/images\n\nnc: 2\nnames: ['Cymodocea nodosa', 'Posidonia oceanica']\n")
print("ok", racine)
