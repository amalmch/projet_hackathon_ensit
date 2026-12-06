"""Test du Transformer de gravité sur données synthétiques : pseudo-étiquettes → entraînement (mini modèle)
→ évaluation → inférence dans l'API (seules les herbes infectées) → export ONNX.

    python tests/test_severity.py
"""
import io
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.chdir(ROOT)
W = Path("data_test_sev")
shutil.rmtree(W, ignore_errors=True)

import numpy as np
from PIL import Image, ImageDraw

ok = lambda m: print("  ✓", m)


def herb(necrose, seed, w=7, n=24):
    rng = np.random.default_rng(seed)
    im = Image.new("RGB", (320, 320), (38, 92, 128))
    d = ImageDraw.Draw(im)
    for i in range(n):
        x = 20 + i * 12
        col = (120, 80, 40) if rng.random() < necrose else (52, 140, 60)
        d.line([(x, 315), (x + int(rng.integers(-15, 15)), 40)], fill=col, width=w)
        if rng.random() < necrose:      # taches brunes sur les feuilles vertes
            y = int(rng.integers(80, 280)); d.ellipse((x - 5, y - 8, x + 5, y + 8), fill=(110, 70, 35))
    return im


print("1. Jeu synthétique au format YOLO (mergeddata simulé)")
(W / "ds/images").mkdir(parents=True); (W / "ds/labels").mkdir(parents=True)
etats = {}
for k in range(36):
    nec = [0.0, 0.05, 0.2, 0.5, 0.8][k % 5]
    herb(nec, k).save(W / f"ds/images/img{k}.jpg", quality=92)
    (W / f"ds/labels/img{k}.txt").write_text("0 0.5 0.55 0.92 0.85\n")
    etats[f"img{k}.jpg"] = ["sain" if nec == 0 else "infecte"]
(W / "etats.json").write_text(json.dumps(etats))
from pg_severity import pseudo_labels
rows = pseudo_labels.main(["--images", str(W / "ds/images"), "--labels", str(W / "ds/labels"), "--out", str(W / "sev"),
                           "--etats", str(W / "etats.json"), "--size", "128"])
ok(f"{len(rows)} découpes ; ratios pseudo : {sorted(set(round(r['ratio_pseudo'], 2) for r in rows))[:8]}")

print("2. Entraînement (mini SegFormer, CPU)")
from pg_severity import train
m = train.main(["--data", str(W / "sev"), "--out", str(W / "model"), "--epochs", "6", "--batch", "8", "--size", "128", "--tiny", "--lr", "1e-3"])
ok(f"mIoU {m['meilleur_miou']} · {m['parametres']:,} paramètres")
assert m["meilleur_miou"] > 0.3

print("3. Évaluation (niveaux « humains » simulés à partir des pseudo-ratios)")
from pg_severity import LEVELS, level, evaluate
with open(W / "niveaux.csv", "w") as f:
    f.write("crop,espece,niveau\n")
    for r in rows:
        if r["ratio_pseudo"] >= 0.02:
            f.write(f"{r['crop']},posidonie,{level(r['ratio_pseudo'], 'posidonie')}\n")
res = evaluate.main(["--model", str(W / "model"), "--data", str(W / "sev"), "--niveaux", str(W / "niveaux.csv"), "--out", str(W / "eval.json")])
ok(f"exactitude des niveaux {res.get('exactitude_niveaux')} · kappa {res.get('kappa')}")

print("4. Dans l'API : seules les herbes infectées passent par le Transformer")
os.environ["PG_DB"] = str(W / "pg.sqlite"); os.environ["PG_SEVERITY_MODEL"] = str(W / "model")
from pg_analyse import config as C
C.IMAGES_DIR = str(W / "images")
from fastapi.testclient import TestClient
from pg_analyse.api import app
cl = TestClient(app)
img = Image.new("RGB", (640, 320), (38, 92, 128))
img.paste(herb(0.8, 99), (0, 0)); img.paste(herb(0.0, 98), (320, 0))
b = io.BytesIO(); img.save(b, "JPEG", quality=92)
dets = [{"classe": "posidonie", "etat": "infecte", "conf": .9, "box": [5, 30, 315, 315]},
        {"classe": "cymodocee", "etat": "sain", "conf": .88, "box": [325, 30, 635, 315]}]
r = cl.post("/analyse", files={"image": ("x.jpg", b.getvalue(), "image/jpeg")},
            data={"lat": 33.93, "lon": 10.13, "detections": json.dumps(dets), "temperature_eau": 22.0, "zone_nom": "Test"}).json()
inf = r["analyse"]["infection"]
ok(f"méthode {inf['methode']} · {inf['n_saines']} saine(s), {inf['n_infectees']} infectée(s) · niveaux {inf['niveaux']}")
ok(f"alertes : {[a['type'] for a in r['alertes']]}")
ok(r["resume"])
assert inf["n_infectees"] == 1 and inf["methode"] == "transformer"
Path(W / "annotee.jpg").write_bytes(cl.get("/images/" + Path(r["image_annotee"]).name).content)

print("5. Export ONNX (pour le téléphone)")
from pg_severity import export
export.main(["--model", str(W / "model"), "--out", str(W / "severity.onnx"), "--size", "128"])
assert (W / "severity.onnx").exists()
print("\nTOUT FONCTIONNE.")
