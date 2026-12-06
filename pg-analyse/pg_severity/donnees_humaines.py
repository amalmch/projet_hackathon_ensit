"""Jeu d'entraînement du Transformer de gravité : pseudo-masques CORRIGÉS par les étiquettes humaines.

Pourquoi : la règle couleur seule (pixels bruns ou très sombres = tissu abîmé) suit surtout la source de l'image
(cymodocée olive sur sable → « abîmée », posidonie en eau bleue → « saine »). Nous corrigeons donc chaque
pseudo-masque avec le jugement humain porté sur la découpe (640 découpes de mergeddata, 2 annotateurs) :
  - découpe jugée SAINE    : aucun pixel « abîmé » n'est conservé ; brun → tissu sain, très sombre → fond (ombre)
  - découpe jugée INFECTÉE : le pseudo-masque couleur est conservé (brun / noirci = tissu abîmé)
  - « incertain »          : exclue
Le Transformer doit alors apprendre, par le contexte de toute la découpe (attention globale), à distinguer une
teinte brune naturelle d'une vraie nécrose : ce que la règle couleur ne sait pas faire.

    python -m pg_severity.donnees_humaines --echantillon ../yolo/yolo2/echantillon_total.json \
        --etiquettes ../yolo/yolo2/etiquettes_total.json --images-racine <dossier dataset_boites> --out donnees_gravite
Écrit donnees_gravite/{train,test}/{images,masks}/ et index.csv (étiquette humaine, split, ratio couleur brut).
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from pg_analyse import config as C


def masque_corrige(crop: np.ndarray, etiquette: str) -> np.ndarray:
    hsv = cv2.cvtColor(crop, cv2.COLOR_RGB2HSV)
    vert = cv2.inRange(hsv, np.array(C.HSV_GREEN[0]), np.array(C.HSV_GREEN[1])) > 0
    brun = (cv2.inRange(hsv, np.array(C.HSV_BROWN[0]), np.array(C.HSV_BROWN[1])) > 0) & ~vert
    sombre = (hsv[..., 2] <= C.DARK_V_MAX) & ~vert & ~brun
    k = np.ones((3, 3), np.uint8)
    nettoie = lambda m: cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_OPEN, k) > 0
    vert, brun, sombre = nettoie(vert), nettoie(brun), nettoie(sombre)
    m = np.zeros(crop.shape[:2], np.uint8)
    m[vert] = 1
    if etiquette == "infecte":
        m[brun | sombre] = 2
    else:                                   # saine : la teinte brune est naturelle, le très sombre est de l'ombre
        m[brun] = 1
    return m


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--echantillon", required=True)
    ap.add_argument("--etiquettes", required=True)
    ap.add_argument("--images-racine", required=True, help="dossier dataset_boites (train/val/test/images)")
    ap.add_argument("--out", default="donnees_gravite")
    ap.add_argument("--size", type=int, default=160)
    a = ap.parse_args(argv)
    ech = json.loads(Path(a.echantillon).read_text())
    et = json.loads(Path(a.etiquettes).read_text())
    racine, out = Path(a.images_racine), Path(a.out)
    rows = []
    for d in ech:
        e = et.get(d["id"], "sain")
        if e == "incertain":
            continue
        split = "test" if d["split"] == "test" else "train"
        p = Path(d["img"])
        p = p if p.is_absolute() and p.exists() else racine / d["img"]
        rgb = np.asarray(Image.open(p).convert("RGB"))
        x1, y1, x2, y2 = d["box"]
        crop = cv2.resize(rgb[y1:y2, x1:x2], (a.size, a.size), interpolation=cv2.INTER_AREA)
        m = masque_corrige(crop, e)
        for sub in ("images", "masks"):
            (out / split / sub).mkdir(parents=True, exist_ok=True)
        Image.fromarray(crop).save(out / split / "images" / f"{d['id']}.jpg", quality=92)
        Image.fromarray(m).save(out / split / "masks" / f"{d['id']}.png")
        rows.append({"id": d["id"], "split": split, "etiquette": e, "espece": "cymodocee" if d["c"] == 0 else "posidonie",
                     "ratio_couleur_brut": round(d["ratio"], 4)})
    with open(out / "index.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    print({s: {e: sum(r["split"] == s and r["etiquette"] == e for r in rows) for e in ("sain", "infecte")} for s in ("train", "test")})


if __name__ == "__main__":
    main()
