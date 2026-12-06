"""Vérifie FAC_predictions.json contre le COCO officiel du test, puis calcule le mAP
comme le jury (pycocotools, bbox) et, en option, un IC 95 % bootstrap sur les images.

Usage :
  python verif_soumission.py --gt test/_annotations.coco.json --pred FAC_predictions.json
  python verif_soumission.py --gt ... --pred ... --boot 200     # + IC 95 % (~3-5 min)
"""
import argparse, json, random, copy, io, contextlib
from collections import Counter
from pycocotools.coco import COCO
from pycocotools.cocoeval import COCOeval


def evaluer(gt_dict, preds):
    with contextlib.redirect_stdout(io.StringIO()):
        gt = COCO(); gt.dataset = gt_dict; gt.createIndex()
        dt = gt.loadRes(preds) if preds else COCO()
        ev = COCOeval(gt, dt, "bbox"); ev.evaluate(); ev.accumulate(); ev.summarize()
    return ev.stats[0], ev.stats[1]          # mAP50-95, mAP50


ap = argparse.ArgumentParser()
ap.add_argument("--gt", required=True); ap.add_argument("--pred", required=True)
ap.add_argument("--boot", type=int, default=0)
a = ap.parse_args()
gt = json.load(open(a.gt)); preds = json.load(open(a.pred))
ok = True

print("Catégories du GT officiel :", [(c["id"], c["name"]) for c in gt["categories"]])
gt_cats_utiles = Counter(x["category_id"] for x in gt["annotations"])
print("  annotations par category_id :", dict(gt_cats_utiles))

if not isinstance(preds, list):
    print("ERREUR : le fichier doit être une LISTE de détections (pas un dict COCO complet)."); raise SystemExit(1)
manq = [k for k in ("image_id", "category_id", "bbox", "score") if k not in preds[0]]
if manq: print("ERREUR : clés manquantes :", manq); raise SystemExit(1)

pred_cats = Counter(p["category_id"] for p in preds)
print("Prédictions par category_id :", dict(pred_cats))
inconnues = set(pred_cats) - set(gt_cats_utiles)
if inconnues:
    ok = False; print(f"ERREUR : category_id {sorted(inconnues)} absents des annotations du GT -> décalage d'ids ?")

imgs = {im["id"]: im for im in gt["images"]}
pid = set(p["image_id"] for p in preds)
hors = pid - set(imgs)
if hors: ok = False; print(f"ERREUR : {len(hors)} image_id inconnus du GT (ex. {list(hors)[:5]})")
sans = set(imgs) - pid
print(f"Images du GT sans aucune prédiction : {len(sans)} / {len(imgs)}")

# bbox : COCO = [x, y, largeur, hauteur] en pixels de l'image du GT
neg = sum(1 for p in preds if p["bbox"][2] <= 0 or p["bbox"][3] <= 0)
deb = sum(1 for p in preds if p["image_id"] in imgs and
          (p["bbox"][0] + p["bbox"][2] > imgs[p["image_id"]]["width"] * 1.05 or
           p["bbox"][1] + p["bbox"][3] > imgs[p["image_id"]]["height"] * 1.05))
if neg: ok = False; print(f"ERREUR : {neg} boîtes de largeur/hauteur <= 0")
if deb > 0.05 * len(preds):
    ok = False; print(f"ATTENTION : {deb} boîtes dépassent l'image -> format xyxy au lieu de xywh, ou mauvaise taille ?")
sc = [p["score"] for p in preds]
print(f"{len(preds)} détections, score min {min(sc):.3f} (idéal pour le mAP : ~0.001, pas 0.25)")

m, m50 = evaluer(gt, preds)
print(f"\nmAP50-95 = {m:.4f}   mAP50 = {m50:.4f}   ->  {'FORMAT OK' if ok else 'A CORRIGER'}")

if a.boot:
    random.seed(0)
    par_img = {}
    for p in preds: par_img.setdefault(p["image_id"], []).append(p)
    ann_img = {}
    for x in gt["annotations"]: ann_img.setdefault(x["image_id"], []).append(x)
    ids = list(imgs); res = []
    for b in range(a.boot):
        g = {"images": [], "annotations": [], "categories": gt["categories"]}; pr = []; aid = 1
        for nid, oid in enumerate(random.choices(ids, k=len(ids)), 1):
            im = dict(imgs[oid]); im["id"] = nid; g["images"].append(im)
            for x in ann_img.get(oid, []):
                y = copy.copy(x); y["id"] = aid; y["image_id"] = nid; aid += 1; g["annotations"].append(y)
            for p in par_img.get(oid, []):
                q = dict(p); q["image_id"] = nid; q.pop("id", None); pr.append(q)
        res.append(evaluer(g, pr))
        if (b + 1) % 50 == 0: print(f"  bootstrap {b + 1}/{a.boot}")
    for k, nom in ((0, "mAP50-95"), (1, "mAP50")):
        v = sorted(r[k] for r in res)
        print(f"{nom} : IC 95 % bootstrap [{v[int(.025 * len(v))]:.3f} ; {v[int(.975 * len(v)) - 1]:.3f}]")
