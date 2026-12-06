"""Lance la page de test du Transformer en une commande.

    python demo_rapide.py                          # entraîne d'abord un petit modèle de démonstration (≈ 1-2 min, CPU)
    python demo_rapide.py --model models/severity  # utilise VOTRE modèle entraîné sur mergeddata
    python demo_rapide.py --couleur                # sans Transformer : repli par couleur, pour comparer

Puis ouvrir http://localhost:8100/demo
ATTENTION : le petit modèle de démonstration est entraîné sur des images SYNTHÉTIQUES. Il sert à voir
la chaîne fonctionner, pas à juger la qualité sur de vraies photos : pour cela, entraînez sur mergeddata.
"""
import argparse
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
sys.path.insert(0, str(ROOT))


def train_demo_model(out: Path):
    import numpy as np
    from PIL import Image, ImageDraw
    from pg_severity import pseudo_labels, train
    ds = Path("data_demo")
    (ds / "images").mkdir(parents=True, exist_ok=True)
    (ds / "labels").mkdir(parents=True, exist_ok=True)
    for k in range(60):
        rng = np.random.default_rng(k)
        nec = [0.0, 0.05, 0.15, 0.35, 0.6, 0.85][k % 6]
        bg = tuple(int(v) for v in rng.integers([20, 60, 90], [50, 110, 150]))
        im = Image.new("RGB", (320, 320), bg)
        d = ImageDraw.Draw(im)
        for i in range(int(rng.integers(14, 28))):
            x = int(rng.integers(5, 315))
            g = (int(rng.integers(35, 80)), int(rng.integers(110, 175)), int(rng.integers(40, 85)))
            col = (int(rng.integers(95, 140)), int(rng.integers(60, 95)), int(rng.integers(25, 50))) if rng.random() < nec else g
            d.line([(x, 318), (x + int(rng.integers(-30, 30)), int(rng.integers(20, 120)))], fill=col, width=int(rng.integers(3, 9)))
            if rng.random() < nec:
                y = int(rng.integers(80, 300))
                d.ellipse((x - 5, y - 9, x + 5, y + 9), fill=(110, 70, 35))
        im.save(ds / "images" / f"d{k}.jpg", quality=92)
        (ds / "labels" / f"d{k}.txt").write_text("0 0.5 0.5 0.98 0.98\n")
    pseudo_labels.main(["--images", str(ds / "images"), "--labels", str(ds / "labels"), "--out", str(ds / "sev"), "--size", "128"])
    train.main(["--data", str(ds / "sev"), "--out", str(out), "--epochs", "8", "--batch", "8", "--size", "128", "--tiny", "--lr", "1e-3"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", help="dossier d'un modèle entraîné (pg_severity.train)")
    ap.add_argument("--couleur", action="store_true", help="sans Transformer (repli par couleur)")
    ap.add_argument("--port", type=int, default=8100)
    a = ap.parse_args()
    env = dict(os.environ, PG_DB="data_demo/demo.sqlite")
    if not a.couleur:
        model = Path(a.model) if a.model else Path("models/severity_demo")
        if not (model / "config.json").exists():
            print("Entraînement du petit modèle de démonstration (images synthétiques)…")
            train_demo_model(model)
        env["PG_SEVERITY_MODEL"] = str(model)
    print(f"\n→ Ouvrez http://localhost:{a.port}/demo\n")
    subprocess.run([sys.executable, "-m", "uvicorn", "pg_analyse.api:app", "--port", str(a.port)], env=env)


if __name__ == "__main__":
    main()
