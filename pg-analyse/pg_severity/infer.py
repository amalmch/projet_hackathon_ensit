"""Inférence : ne traite QUE les herbes que le YOLO 2 a classées « infectées ».

Entrée : l'image complète + la liste des détections fusionnées des deux YOLO :
    [{"classe": "posidonie", "etat": "infecte", "conf": .9, "box": [x1,y1,x2,y2]}, ...]
Sortie pour chaque herbe infectée : ratio de tissu abîmé, niveau (très peu / moyennement infecté / infection critique),
masque. Si aucun modèle n'est disponible, repli sur les pseudo-masques par couleur (même sortie).
"""
from __future__ import annotations

import time

import cv2
import numpy as np

from . import MIN_INFECTED_RATIO, label, level
from .pseudo_labels import pseudo_mask
from .train import to_tensor

INFECTED = {"infecte", "infecté", "infected", "malade", "1", 1, True}


class SeverityTransformer:
    def __init__(self, model_path: str | None = None, size: int = 256):
        self.size, self.model = size, None
        self.erreur = None
        if model_path:
            try:
                from .model import load
                self.model = load(model_path)
                cfg = getattr(self.model, "config", None)
                self.size = int(getattr(cfg, "pg_taille_entree", size) or size)
            except Exception as e:      # torch / transformers absents, dossier introuvable : la plateforme continue
                self.erreur = f"{type(e).__name__}: {str(e)[:120]}"
                print(f"[gravité] Transformer non chargé ({self.erreur}) : repli sur la mesure couleur")

    @property
    def mode(self) -> str:
        return "transformer" if self.model is not None else "repli couleur"

    def segment(self, crop_rgb: np.ndarray) -> np.ndarray:
        h, w = crop_rgb.shape[:2]
        if self.model is None:
            return pseudo_mask(crop_rgb)
        import torch
        import torch.nn.functional as F
        x = to_tensor(cv2.resize(crop_rgb, (self.size, self.size), interpolation=cv2.INTER_AREA))[None]
        with torch.no_grad():
            lg = F.interpolate(self.model(pixel_values=x).logits, size=(h, w), mode="bilinear", align_corners=False)
        return lg.argmax(1)[0].numpy().astype(np.uint8)

    def __call__(self, image_rgb: np.ndarray, detections: list[dict]) -> list[dict]:
        H, W = image_rgb.shape[:2]
        out = []
        for i, d in enumerate(detections):
            etat = d.get("etat", d.get("state"))
            if etat not in INFECTED and str(etat).lower() not in INFECTED:
                continue                                   # on ne traite que les infectées
            x1, y1, x2, y2 = [int(round(v)) for v in d["box"]]
            x1, y1, x2, y2 = max(0, x1), max(0, y1), min(W, x2), min(H, y2)
            if x2 - x1 < 8 or y2 - y1 < 8:
                continue
            t0 = time.perf_counter()
            m = self.segment(image_rgb[y1:y2, x1:x2])
            leaf = int((m > 0).sum())
            ratio = float((m == 2).sum() / leaf) if leaf else 0.0
            sp = d.get("classe", "posidonie")
            out.append({"index": i, "classe": sp, "box": [x1, y1, x2, y2],
                        "ratio_tissu_abime": round(ratio, 4),
                        "pourcentage_abime": round(ratio * 100, 1),
                        "infection_confirmee": ratio >= MIN_INFECTED_RATIO,
                        "niveau": level(ratio, sp) if ratio >= MIN_INFECTED_RATIO else "infection non confirmée",
                        "affichage": label(ratio, sp) if ratio >= MIN_INFECTED_RATIO else f"infection non confirmée · {ratio * 100:.0f} %",
                        "latence_ms": round((time.perf_counter() - t0) * 1000, 1), "methode": self.mode, "_mask": m})
        return out


def overlay(image_rgb: np.ndarray, results: list[dict]) -> np.ndarray:
    """Tissu abîmé en rouge, tissu sain en vert, niveau écrit au-dessus de chaque herbe."""
    img = image_rgb.copy()
    for r in results:
        x1, y1, x2, y2 = r["box"]
        sub, m = img[y1:y2, x1:x2], r["_mask"]
        sub[m == 2] = (0.4 * sub[m == 2] + 0.6 * np.array([230, 50, 40])).astype(np.uint8)
        sub[m == 1] = (0.7 * sub[m == 1] + 0.3 * np.array([40, 200, 90])).astype(np.uint8)
        col = (230, 50, 40) if "critique" in r["niveau"] else (255, 176, 32) if "moyen" in r["niveau"] else (79, 209, 232)
        cv2.rectangle(img, (x1, y1), (x2, y2), col, 2)
        cv2.putText(img, f"{r['niveau'].replace('é', 'e')} {r['ratio_tissu_abime']*100:.0f}%", (x1 + 3, max(14, y1 - 5)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, col, 1, cv2.LINE_AA)
    return img
