"""Analyse d'image : couverture par espèce, indice de santé, nécrose, panache de rejet.

Tout est calculé à partir de l'image et des détections, sans second modèle à entraîner.
"""
from __future__ import annotations

import cv2
import numpy as np

from . import config as C
from .detections import Detection


def white_balance(rgb: np.ndarray) -> np.ndarray:
    """Correction gray-world : atténue la dominante bleue/verte de l'eau avant l'analyse des couleurs."""
    f = rgb.astype(np.float32)
    mean = f.reshape(-1, 3).mean(0) + 1e-6
    f *= np.clip(mean.mean() / mean, 0.85, 1.25)   # bornée : évite de transformer le vert clair en brun
    return np.clip(f, 0, 255).astype(np.uint8)


def species_masks(dets: list[Detection], h: int, w: int) -> dict[str, np.ndarray]:
    """Un masque par espèce. Si le modèle ne donne que des boîtes, la boîte sert de zone.
    Chevauchement : chaque pixel va à la détection la plus confiante."""
    conf_map = np.zeros((h, w), np.float32)
    owner = np.full((h, w), -1, np.int16)
    for i, d in enumerate(dets):
        if d.mask is not None:
            region = d.mask.astype(bool)
        else:
            x1, y1, x2, y2 = [int(round(v)) for v in d.box]
            region = np.zeros((h, w), bool)
            region[max(0, y1):min(h, y2), max(0, x1):min(w, x2)] = True
        better = region & (d.conf > conf_map)
        conf_map[better] = d.conf
        owner[better] = i
    out = {}
    for name in C.CLASSES.values():
        idx = [i for i, d in enumerate(dets) if d.cls == name]
        out[name] = np.isin(owner, idx) if idx else np.zeros((h, w), bool)
    return out


def tissue_masks(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Pixels de feuille vivante et de feuille abîmée (brune ou noircie)."""
    img = white_balance(rgb) if C.WHITE_BALANCE else rgb
    hsv = cv2.cvtColor(img, cv2.COLOR_RGB2HSV)
    green = cv2.inRange(hsv, np.array(C.HSV_GREEN[0]), np.array(C.HSV_GREEN[1])) > 0
    brown = cv2.inRange(hsv, np.array(C.HSV_BROWN[0]), np.array(C.HSV_BROWN[1])) > 0
    dark = hsv[..., 2] <= C.DARK_V_MAX
    return green, (brown | dark) & ~green


def severity(ratio: float) -> str:
    for limit, label in C.SEVERITY:
        if ratio < limit:
            return label
    return C.SEVERITY[-1][1]


def plume(rgb: np.ndarray, plant: np.ndarray) -> float:
    """Part de l'eau (hors herbier) qui est blanchâtre et trouble : signature d'un panache de gypse."""
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    whitish = (hsv[..., 1] <= C.PLUME_S_MAX) & (hsv[..., 2] >= C.PLUME_V_MIN)
    # Un panache est une eau trouble LISSE ; le sable clair est blanchâtre aussi, mais granuleux.
    # On garde seulement les pixels blanchâtres peu texturés (laplacien moyen local faible).
    gris = cv2.GaussianBlur(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32), (0, 0), 1.0)
    texture = cv2.blur(np.abs(cv2.Laplacian(gris, cv2.CV_32F, ksize=3)), (15, 15))
    lisse = texture < C.PLUME_TEXTURE_MAX
    water = ~plant
    return float((whitish & lisse & water).sum() / max(1, water.sum()))


def analyse_image(rgb: np.ndarray, dets: list[Detection]) -> dict:
    h, w = rgb.shape[:2]
    sp = species_masks(dets, h, w)
    green, damaged = tissue_masks(rgb)
    plant_any = np.zeros((h, w), bool)
    per_species = {}
    for name, m in sp.items():
        plant_any |= m
        g, d = int((green & m).sum()), int((damaged & m).sum())
        ratio = d / max(1, g + d)
        per_species[name] = {"couverture": round(float(m.mean()), 4), "necrose": round(ratio, 4),
                             "gravite": severity(ratio) if g + d > 0 else None,
                             "n_detections": sum(1 for x in dets if x.cls == name)}
    pos, cym = per_species["posidonie"]["couverture"], per_species["cymodocee"]["couverture"]
    g_all, d_all = int((green & plant_any).sum()), int((damaged & plant_any).sum())
    nec = d_all / max(1, g_all + d_all)
    sante = pos / (pos + cym) if pos + cym > 0 else None
    pr = plume(rgb, plant_any)
    for d in dets:   # nécrose par détection, pour la fiche détaillée
        x1, y1, x2, y2 = [int(round(v)) for v in d.box]
        m = d.mask if d.mask is not None else np.zeros((h, w), bool)
        if d.mask is None:
            m[max(0, y1):min(h, y2), max(0, x1):min(w, x2)] = True
        g, dd = int((green & m).sum()), int((damaged & m).sum())
        d.necrose = round(dd / max(1, g + dd), 4)
    return {
        "taille": [w, h],
        "couverture_totale": round(float(plant_any.mean()), 4),
        "especes": per_species,
        "indice_sante": None if sante is None else round(sante, 4),   # part de posidonie dans l'herbier
        "fond_nu": round(1 - float(plant_any.mean()), 4),
        "necrose": round(nec, 4),
        "gravite": severity(nec) if g_all + d_all > 0 else None,
        "panache_ratio": round(pr, 4),
        "panache_probable": pr >= C.PLUME_RATIO_ALERT,
        "detections": [dict(x.to_dict(), necrose=getattr(x, "necrose", None)) for x in dets],
    }


def annotate(rgb: np.ndarray, dets: list[Detection], result: dict) -> np.ndarray:
    """Image annotée pour la plateforme : boîtes par espèce, nécrose en rouge, bandeau de synthèse."""
    out = rgb.copy()
    _, damaged = tissue_masks(rgb)
    plant = np.zeros(rgb.shape[:2], bool)
    for m in species_masks(dets, *rgb.shape[:2]).values():
        plant |= m
    sel = damaged & plant
    out[sel] = (0.45 * out[sel] + 0.55 * np.array([230, 60, 50])).astype(np.uint8)
    bgr = cv2.cvtColor(out, cv2.COLOR_RGB2BGR)
    for d in dets:
        col = C.COLORS.get(d.cls, (255, 255, 255))[::-1]
        x1, y1, x2, y2 = [int(round(v)) for v in d.box]
        cv2.rectangle(bgr, (x1, y1), (x2, y2), col, 2)
        cv2.putText(bgr, f"{d.cls} {d.conf:.2f}", (x1 + 3, max(14, y1 - 5)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, col, 1, cv2.LINE_AA)
    s = result
    txt = (f"pos {s['especes']['posidonie']['couverture']*100:.0f}%  cym {s['especes']['cymodocee']['couverture']*100:.0f}%  "
           f"necrose {s['necrose']*100:.0f}% ({s['gravite'] or '-'})")
    cv2.rectangle(bgr, (0, 0), (bgr.shape[1], 24), (20, 24, 6), -1)
    cv2.putText(bgr, txt, (6, 17), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (230, 240, 240), 1, cv2.LINE_AA)
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
