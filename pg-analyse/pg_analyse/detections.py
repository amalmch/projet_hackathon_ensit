"""Détections YOLO, quelle que soit leur provenance :
- directement depuis un modèle Ultralytics (best.pt / best.onnx / .tflite) si disponible ;
- depuis un JSON (sortie du téléphone, de l'autre machine, ou format COCO).

Le reste du module ne dépend que de la classe `Detection`.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field

import numpy as np

from .config import CLASSES


@dataclass
class Detection:
    cls: str                      # "posidonie" ou "cymodocee"
    conf: float
    box: tuple[float, float, float, float]   # x1, y1, x2, y2 en pixels
    mask: np.ndarray | None = field(default=None, repr=False)   # bool [H, W] si modèle -seg
    etat: str | None = None       # "sain" / "infecte", donné par le YOLO 2

    def to_dict(self) -> dict:
        return {"classe": self.cls, "conf": round(self.conf, 3), "box": [round(v, 1) for v in self.box],
                "etat": self.etat, "has_mask": self.mask is not None}


def _cls_name(c) -> str:
    if isinstance(c, str):
        return c
    return CLASSES.get(int(c), str(c))


def from_json(data, img_w: int, img_h: int) -> list[Detection]:
    """Accepte :
    - notre format : [{"classe" ou "class": 0|"posidonie", "conf": .9, "box": [x1,y1,x2,y2]}]
    - le format normalisé YOLO : {"cls":0, "conf":.9, "xywhn":[cx,cy,w,h]}
    - le format COCO : {"category_id":0, "score":.9, "bbox":[x,y,w,h]}
    """
    if isinstance(data, str):
        data = json.loads(data)
    out = []
    for d in data:
        c = d.get("classe", d.get("class", d.get("cls", d.get("category_id", 0))))
        conf = float(d.get("conf", d.get("score", 1.0)))
        if "box" in d:
            box = tuple(map(float, d["box"]))
        elif "xywhn" in d:
            cx, cy, w, h = d["xywhn"]
            box = ((cx - w / 2) * img_w, (cy - h / 2) * img_h, (cx + w / 2) * img_w, (cy + h / 2) * img_h)
        elif "bbox" in d:
            x, y, w, h = d["bbox"]
            box = (x, y, x + w, y + h)
        else:
            continue
        out.append(Detection(_cls_name(c), conf, box, etat=d.get("etat", d.get("state"))))
    return out


def iou(a, b) -> float:
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def merge_states(species: list["Detection"], states: list["Detection"], min_iou: float = 0.3) -> list["Detection"]:
    """Associe à chaque herbe du YOLO 1 l'état (sain / infecté) de la boîte du YOLO 2 qui la recouvre le mieux."""
    for d in species:
        best, bi = None, min_iou
        for s in states:
            v = iou(d.box, s.box)
            if v >= bi:
                best, bi = s, v
        if best is not None:
            name = best.cls.lower()
            d.etat = "infecte" if ("infect" in name or "malad" in name or "dis" in name) else "sain"
    return species


class YoloRunner:
    """Charge le modèle de l'équipe (n'importe quel format accepté par Ultralytics)."""

    def __init__(self, model_path: str, conf: float = 0.25, imgsz: int = 640):
        from ultralytics import YOLO          # import tardif : le module marche sans Ultralytics
        self.model = YOLO(model_path)
        self.conf, self.imgsz = conf, imgsz

    def __call__(self, image_rgb: np.ndarray) -> list[Detection]:
        r = self.model.predict(image_rgb[..., ::-1], conf=self.conf, imgsz=self.imgsz, verbose=False)[0]
        names = r.names
        dets = []
        masks = r.masks.data.cpu().numpy() if getattr(r, "masks", None) is not None else None
        for i, b in enumerate(r.boxes):
            c = int(b.cls.item())
            m = None
            if masks is not None:
                import cv2
                m = cv2.resize(masks[i], (image_rgb.shape[1], image_rgb.shape[0])) > 0.5
            raw = (names.get(c, "") if isinstance(names, dict) else "").lower()
            name = "posidonie" if "posi" in raw else "cymodocee" if "cymo" in raw else CLASSES.get(c, raw or str(c))
            dets.append(Detection(name, float(b.conf.item()), tuple(b.xyxy[0].tolist()), m))
        return dets
