"""Outils communs : dataset YOLO (format Roboflow), conversion COCO, graines, appareil."""
from __future__ import annotations

import json
import os
import random
from pathlib import Path

import yaml

IMG_EXT = (".jpg", ".jpeg", ".png", ".bmp", ".webp")
RACINE = Path(__file__).resolve().parent
SORTIES = RACINE / "sorties"


def graine(s: int = 42):
    os.environ["PYTHONHASHSEED"] = str(s)
    random.seed(s)
    import numpy as np
    import torch
    np.random.seed(s)
    torch.manual_seed(s)


def appareil() -> str:
    import torch
    return "0" if torch.cuda.is_available() else "cpu"


def data_resolu(data_yaml: str | Path) -> Path:
    """Roboflow écrit des chemins relatifs du type ../train/images : on les réécrit en absolu
    dans sorties/data_resolu.yaml pour que l'entraînement marche d'où qu'on lance le script."""
    data_yaml = Path(data_yaml).resolve()
    d = yaml.safe_load(data_yaml.read_text(encoding="utf-8"))
    base = data_yaml.parent
    out = {"names": d["names"], "nc": d.get("nc", len(d["names"]))}
    for split in ("train", "val", "test"):
        v = d.get(split) or (d.get("valid") if split == "val" else None)
        candidats = []
        if v:
            candidats += [base / v, base / str(v).replace("../", ""), base / str(v).lstrip("./")]
        candidats += [base / ("valid" if split == "val" else split) / "images"]
        for c in candidats:
            if c.exists():
                out[split] = str(c.resolve())
                break
    if "train" not in out or "val" not in out:
        raise FileNotFoundError(f"train/valid introuvables à partir de {data_yaml}")
    SORTIES.mkdir(parents=True, exist_ok=True)
    p = SORTIES / "data_resolu.yaml"
    p.write_text(yaml.safe_dump(out, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return p


def noms(data_yaml) -> dict[int, str]:
    n = yaml.safe_load(Path(data_yaml).read_text(encoding="utf-8"))["names"]
    return {i: s for i, s in enumerate(n)} if isinstance(n, list) else {int(k): v for k, v in n.items()}


def images_du_split(data_yaml, split="test") -> list[Path]:
    d = yaml.safe_load(Path(data_yaml).read_text(encoding="utf-8"))
    dossier = Path(d.get(split) or d.get("val"))
    return sorted(p for p in dossier.iterdir() if p.suffix.lower() in IMG_EXT)


def label_de(img: Path) -> Path:
    return Path(str(img.parent).replace(f"{os.sep}images", f"{os.sep}labels").replace("/images", "/labels")) / (img.stem + ".txt")


def coco_verite(data_yaml, split="test") -> dict:
    """Vérité terrain du split au format COCO (pour pycocotools et le livrable COCO JSON)."""
    from PIL import Image
    imgs, anns, k = [], [], 1
    for i, p in enumerate(images_du_split(data_yaml, split)):
        w, h = Image.open(p).size
        imgs.append({"id": i, "file_name": p.name, "width": w, "height": h})
        lp = label_de(p)
        if lp.exists():
            for ligne in lp.read_text().split("\n"):
                v = ligne.split()
                if len(v) < 5:
                    continue
                c, xc, yc, bw, bh = int(v[0]), *map(float, v[1:5])
                if len(v) > 5:   # polygone (segmentation Roboflow) → boîte englobante
                    xs, ys = list(map(float, v[1::2])), list(map(float, v[2::2]))
                    xc, yc, bw, bh = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, max(xs) - min(xs), max(ys) - min(ys)
                anns.append({"id": k, "image_id": i, "category_id": c, "bbox": [(xc - bw / 2) * w, (yc - bh / 2) * h, bw * w, bh * h],
                             "area": bw * w * bh * h, "iscrowd": 0})
                k += 1
    cats = [{"id": i, "name": n} for i, n in noms(data_yaml).items()]
    return {"images": imgs, "annotations": anns, "categories": cats}


def coco_map(gt: dict, preds: list[dict]) -> dict:
    """mAP50-95, mAP50, mAP par classe, avec pycocotools (méthode officielle COCO)."""
    import contextlib
    import io
    from pycocotools.coco import COCO
    from pycocotools.cocoeval import COCOeval
    if not preds:
        return {"map50_95": 0.0, "map50": 0.0, "par_classe": {}}
    with contextlib.redirect_stdout(io.StringIO()):
        G = COCO(); G.dataset = json.loads(json.dumps(gt)); G.createIndex()
        D = G.loadRes(preds)
        E = COCOeval(G, D, "bbox"); E.evaluate(); E.accumulate(); E.summarize()
    out = {"map50_95": round(float(E.stats[0]), 4), "map50": round(float(E.stats[1]), 4),
           "map_petits": round(float(E.stats[3]), 4), "rappel_100": round(float(E.stats[8]), 4), "par_classe": {}}
    import numpy as np
    for ci, c in enumerate(E.params.catIds):
        pr = E.eval["precision"][:, :, ci, 0, -1]
        v = pr[pr > -1]
        pr50 = E.eval["precision"][0, :, ci, 0, -1]
        v50 = pr50[pr50 > -1]
        nom = next(x["name"] for x in gt["categories"] if x["id"] == c)
        out["par_classe"][nom] = {"map50_95": round(float(np.mean(v)) if v.size else 0.0, 4),
                                  "map50": round(float(np.mean(v50)) if v50.size else 0.0, 4)}
    return out


def preparer_dataset(data_yaml: str | Path) -> tuple[Path, dict]:
    """Copie de travail du dataset où TOUTES les étiquettes sont des boîtes (x, y, l, h).

    Pourquoi : mergeddata mélange des polygones (segmentation Roboflow) et des boîtes. Ultralytics IGNORE
    en silence toute image dont le fichier mélange les deux (« labels mix segment and detection rows »),
    et, si le dataset contient les deux formats, il jette les polygones. On convertit donc tout en boîtes
    englobantes et on compte ce qui a été corrigé. Les images sont liées (lien symbolique), pas copiées."""
    import shutil
    src = data_resolu(data_yaml)
    d = yaml.safe_load(src.read_text(encoding="utf-8"))
    dest_root = SORTIES / "dataset_boites"
    stats = {}
    def propre(n):   # « My First Project cymodocee only - v1 … » → « cymodocee »
        n = str(n).lower()
        return "cymodocee" if "cymodoc" in n else "posidonie" if "posidon" in n else str(n)
    nl = d["names"] if isinstance(d["names"], list) else [d["names"][k] for k in sorted(d["names"])]
    d["names"] = [propre(n) for n in nl]
    out = {"names": d["names"], "nc": d.get("nc", len(d["names"]))}
    for split in ("train", "val", "test"):
        if split not in d:
            continue
        img_dir = Path(d[split])
        di, dl = dest_root / split / "images", dest_root / split / "labels"
        if dest_root.exists() and (dest_root / split).exists():
            shutil.rmtree(dest_root / split)
        di.mkdir(parents=True); dl.mkdir(parents=True)
        s = {"images": 0, "fichiers_polygones": 0, "fichiers_boites": 0, "fichiers_melanges": 0, "fichiers_vides_ou_absents": 0,
             "lignes_invalides": 0, "objets": {n: 0 for n in (d["names"] if isinstance(d["names"], list) else d["names"].values())}}
        noms_l = d["names"] if isinstance(d["names"], list) else [d["names"][k] for k in sorted(d["names"])]
        for p in sorted(img_dir.iterdir()):
            if p.suffix.lower() not in IMG_EXT:
                continue
            s["images"] += 1
            cible = di / p.name
            try:
                os.symlink(p.resolve(), cible)
            except OSError:          # Windows sans droits de lien symbolique : copie
                shutil.copy2(p, cible)
            lp = label_de(p)
            lignes, poly, boite = [], 0, 0
            if lp.exists():
                for l in lp.read_text().splitlines():
                    v = l.split()
                    if not v:
                        continue
                    try:
                        c = int(float(v[0])); vals = list(map(float, v[1:]))
                    except ValueError:
                        s["lignes_invalides"] += 1; continue
                    if c < 0 or c >= len(noms_l):
                        s["lignes_invalides"] += 1; continue
                    if len(vals) == 4:
                        xc, yc, w, h = vals; boite += 1
                    elif len(vals) >= 6 and len(vals) % 2 == 0:
                        xs, ys = vals[0::2], vals[1::2]
                        x1, x2, y1, y2 = max(0, min(xs)), min(1, max(xs)), max(0, min(ys)), min(1, max(ys))
                        xc, yc, w, h = (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1; poly += 1
                    else:
                        s["lignes_invalides"] += 1; continue
                    if w <= 0.002 or h <= 0.002:
                        s["lignes_invalides"] += 1; continue
                    lignes.append(f"{c} {xc:.6f} {yc:.6f} {w:.6f} {h:.6f}")
                    s["objets"][noms_l[c]] += 1
            if not lignes:
                s["fichiers_vides_ou_absents"] += 1
            elif poly and boite:
                s["fichiers_melanges"] += 1
            elif poly:
                s["fichiers_polygones"] += 1
            else:
                s["fichiers_boites"] += 1
            (dl / (p.stem + ".txt")).write_text("\n".join(lignes))
        out[split] = str(di.resolve())
        stats[split] = s
    p = SORTIES / "data_boites.yaml"
    p.write_text(yaml.safe_dump(out, allow_unicode=True, sort_keys=False), encoding="utf-8")
    (SORTIES / "controle_dataset.json").write_text(json.dumps(stats, indent=1, ensure_ascii=False))
    return p, stats
