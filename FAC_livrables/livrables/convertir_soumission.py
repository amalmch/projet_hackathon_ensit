"""Réaligne FAC_predictions.json sur le COCO OFFICIEL du test (ids d'images et de catégories).

Nos image_id viennent de notre propre index du test ; le COCO officiel (Roboflow) a ses propres ids,
et souvent une catégorie 0 « parente » qui décale cymodocée / posidonie (1, 2 au lieu de 0, 1).
On réaligne par NOM DE FICHIER et par NOM D'ESPÈCE.

    python convertir_soumission.py --gt test/_annotations.coco.json --pred FAC_predictions.json \
        --ids FAC_ids_images_test.json --out FAC_predictions_officiel.json
puis : python verif_soumission.py --gt test/_annotations.coco.json --pred FAC_predictions_officiel.json
"""
import argparse, json, os


def espece(nom):
    n = nom.lower()
    return "cymodocee" if "cymodoc" in n else "posidonie" if "posidon" in n else None


ap = argparse.ArgumentParser()
ap.add_argument("--gt", required=True); ap.add_argument("--pred", required=True)
ap.add_argument("--ids", required=True); ap.add_argument("--out", default="FAC_predictions_officiel.json")
a = ap.parse_args()
gt, preds, nous = json.load(open(a.gt)), json.load(open(a.pred)), json.load(open(a.ids))
base = lambda f: os.path.basename(f)
# Roboflow ajoute « .rf.<empreinte> » qui change d'un export à l'autre : on compare aussi sans elle
court = lambda f: base(f).split(".rf.")[0]
off_img = {base(im["file_name"]): im["id"] for im in gt["images"]}
off_court = {}
for im in gt["images"]:
    off_court.setdefault(court(im["file_name"]), []).append(im["id"])
notre_img = {im["id"]: base(im["file_name"]) for im in nous["images"]}
utiles = {x["category_id"] for x in gt["annotations"]}
off_cat = {}
for c in gt["categories"]:
    e = espece(c["name"])
    if e and (e not in off_cat or c["id"] in utiles):
        off_cat[e] = c["id"]
notre_cat = {c["id"]: espece(c["name"]) for c in nous["categories"]}
print("catégories officielles retenues :", off_cat)
out, perdues = [], 0
for p in preds:
    f = notre_img.get(p["image_id"]); e = notre_cat.get(p["category_id"])
    iid = off_img.get(f)
    if iid is None and f is not None and len(off_court.get(court(f), [])) == 1:
        iid = off_court[court(f)][0]
    if iid is None or e not in off_cat:
        perdues += 1; continue
    q = dict(p); q["image_id"] = iid; q["category_id"] = off_cat[e]; out.append(q)
json.dump(out, open(a.out, "w"))
print(f"{len(out)} détections réalignées, {perdues} sans correspondance -> {a.out}")
