"""Entraînement du Transformer de gravité.

    python -m pg_severity.train --data data/severity --out models/severity --epochs 30 --seed 0

Écrit models/severity/ (modèle Hugging Face) et metrics.json (pour l'agent n8n « Expériences »).
"""
from __future__ import annotations

import argparse
import json
import random
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

from . import LABELS
from .model import build

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def to_tensor(rgb: np.ndarray) -> torch.Tensor:
    x = (rgb.astype(np.float32) / 255 - MEAN) / STD
    return torch.from_numpy(x.transpose(2, 0, 1))


class CropSet(torch.utils.data.Dataset):
    def __init__(self, root: Path, names: list[str], size: int, augment: bool):
        self.root, self.names, self.size, self.augment = root, names, size, augment

    def __len__(self):
        return len(self.names)

    def __getitem__(self, i):
        n = self.names[i]
        img = Image.open(self.root / "images" / f"{n}.jpg").convert("RGB").resize((self.size, self.size))
        m = Image.open(self.root / "masks" / f"{n}.png").resize((self.size, self.size), Image.NEAREST)
        x, y = np.asarray(img).copy(), np.asarray(m).astype(np.int64).copy()
        if self.augment:
            if random.random() < .5: x, y = x[:, ::-1], y[:, ::-1]
            if random.random() < .5: x, y = x[::-1], y[::-1]
            k = random.randint(0, 3); x, y = np.rot90(x, k), np.rot90(y, k)
            x = np.clip(x.astype(np.float32) * random.uniform(.8, 1.2) + random.uniform(-15, 15), 0, 255).astype(np.uint8)
        return to_tensor(np.ascontiguousarray(x)), torch.from_numpy(np.ascontiguousarray(y))


def miou(pred: np.ndarray, gt: np.ndarray, n: int = 3) -> tuple[float, list[float]]:
    ious = []
    for c in range(n):
        inter, union = ((pred == c) & (gt == c)).sum(), ((pred == c) | (gt == c)).sum()
        ious.append(float(inter / union) if union else float("nan"))
    return float(np.nanmean(ious)), ious


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/severity")
    ap.add_argument("--out", default="models/severity")
    ap.add_argument("--epochs", type=int, default=30)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--size", type=int, default=256)
    ap.add_argument("--lr", type=float, default=6e-5)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--no-pretrained", action="store_true")
    ap.add_argument("--tiny", action="store_true", help="petit modèle, pour les tests uniquement")
    a = ap.parse_args(argv)

    random.seed(a.seed); np.random.seed(a.seed); torch.manual_seed(a.seed)
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    root = Path(a.data)
    names = sorted(p.stem for p in (root / "masks").glob("*.png"))
    random.Random(a.seed).shuffle(names)
    nv = max(1, len(names) // 6)
    tr = torch.utils.data.DataLoader(CropSet(root, names[nv:], a.size, True), batch_size=a.batch, shuffle=True)
    va = torch.utils.data.DataLoader(CropSet(root, names[:nv], a.size, False), batch_size=a.batch)

    model, pre = build(not a.no_pretrained, a.tiny)
    model.to(dev)
    # Poids de classe : le tissu abîmé est rare, il ne doit pas être ignoré
    counts = np.zeros(len(LABELS))
    for n in names[nv:]:
        counts += np.bincount(np.asarray(Image.open(root / "masks" / f"{n}.png")).ravel(), minlength=len(LABELS))[:len(LABELS)]
    w = torch.tensor(counts.sum() / (len(LABELS) * np.maximum(counts, 1)), dtype=torch.float32, device=dev).clamp(max=10)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr if pre else max(a.lr, 3e-4), weight_decay=0.01)
    best, hist, t0 = -1.0, [], time.time()
    out = Path(a.out)
    for ep in range(a.epochs):
        model.train()
        for x, y in tr:
            x, y = x.to(dev), y.to(dev)
            logits = F.interpolate(model(pixel_values=x).logits, size=y.shape[-2:], mode="bilinear", align_corners=False)
            loss = F.cross_entropy(logits, y, weight=w)
            opt.zero_grad(); loss.backward(); opt.step()
        model.eval(); P, G = [], []
        with torch.no_grad():
            for x, y in va:
                lg = F.interpolate(model(pixel_values=x.to(dev)).logits, size=y.shape[-2:], mode="bilinear", align_corners=False)
                P.append(lg.argmax(1).cpu().numpy()); G.append(y.numpy())
        m, ious = miou(np.concatenate(P), np.concatenate(G))
        hist.append({"epoch": ep + 1, "loss": round(loss.item(), 4), "miou": round(m, 4), "iou_tissu_abime": round(ious[2], 4)})
        print(f"époque {ep+1}/{a.epochs} · perte {loss.item():.3f} · mIoU {m:.3f} · IoU tissu abîmé {ious[2]:.3f}")
        if m > best:
            best = m
            model.save_pretrained(out)
    metrics = {"modele": "SegFormer-B0" if not a.tiny else "SegFormer (mini, test)", "pre_entraine": pre, "seed": a.seed,
               "n_train": len(names) - nv, "n_val": nv, "meilleur_miou": round(best, 4), "historique": hist,
               "parametres": int(sum(p.numel() for p in model.parameters())), "duree_s": round(time.time() - t0, 1),
               "attention": "mIoU mesuré contre des pseudo-masques : valider sur des masques corrigés à la main."}
    (out / "metrics.json").write_text(json.dumps(metrics, indent=1, ensure_ascii=False))
    print(f"meilleur mIoU {best:.3f} → {out}")
    return metrics


if __name__ == "__main__":
    main()
