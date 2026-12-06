"""Étape 1 · Entraîne le YOLO posidonie / cymodocée sur mergeddata et l'évalue sur le split TEST.

    python 1_entrainer.py --data "mergeddata.v8i.yolov11/data.yaml"                  (GPU : yolo11s, 80 époques)
    python 1_entrainer.py --data ... --model yolo11n.pt --epochs 30 --seed 1          (autre graine, cahier : 3 à 5)
    python 1_entrainer.py --data ... --rapide                                         (test du code : 3 époques, 20 % des images)

Sorties : sorties/<nom>/weights/best.pt, best.onnx, metriques_test.json, predictions_test_coco.json
"""
from __future__ import annotations

import argparse
import json
import shutil
import time
from pathlib import Path

from commun import SORTIES, appareil, coco_map, coco_verite, graine, images_du_split, noms, preparer_dataset

# Augmentations choisies pour des photos sous-marines d'herbiers :
#  - couleur modérée (l'eau change déjà la teinte ; trop de teinte confondrait posidonie et cymodocée, toutes deux vertes) ;
#  - retournements haut/bas ET gauche/droite (vues plongeantes, pas de « haut » naturel) ;
#  - mosaïque + un peu de mixup (scènes denses), mosaïque coupée les 10 dernières époques.
AUGMENT = dict(hsv_h=0.01, hsv_s=0.5, hsv_v=0.35, degrees=10.0, translate=0.1, scale=0.5, shear=0.0,
               flipud=0.5, fliplr=0.5, mosaic=1.0, mixup=0.1, close_mosaic=10)


def main(a=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True, help="chemin du data.yaml de Roboflow")
    ap.add_argument("--model", default=None, help="yolo11n.pt (léger, téléphone) ou yolo11s.pt (plus précis). Défaut : s sur GPU, n sur CPU")
    ap.add_argument("--epochs", type=int, default=80)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--batch", type=int, default=-1, help="-1 = automatique selon la mémoire du GPU")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--patience", type=int, default=20)
    ap.add_argument("--fraction", type=float, default=1.0, help="part des images d'entraînement utilisée")
    ap.add_argument("--nom", default=None)
    ap.add_argument("--rapide", action="store_true", help="vérifier que tout marche : 3 époques sur 20 %% des images")
    ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args(a)

    from ultralytics import YOLO
    dev = appareil()
    modele = a.model or ("yolo11s.pt" if dev != "cpu" else "yolo11n.pt")
    if a.rapide:
        a.epochs, a.fraction, a.patience = 3, min(a.fraction, 0.2), 3
    batch = a.batch if (a.batch != -1 or dev != "cpu") else 8
    nom = a.nom or f"{Path(modele).stem}_s{a.seed}"
    graine(a.seed)
    data, controle = preparer_dataset(a.data)
    for sp, st in controle.items():
        print(f"[contrôle {sp}] {st['images']} images · {st['fichiers_melanges']} fichiers mélangeant polygones et boîtes "
              f"(Ultralytics les aurait ignorés) · {st['fichiers_polygones']} polygones convertis · objets {st['objets']}")
    print(f"Appareil : {'GPU' if dev != 'cpu' else 'CPU'} · modèle {modele} · {a.epochs} époques · graine {a.seed} · données {data}")

    t0 = time.time()
    m = YOLO(modele)
    m.train(data=str(data), epochs=a.epochs, imgsz=a.imgsz, batch=batch, device=dev, seed=a.seed, deterministic=True,
            patience=a.patience, cos_lr=True, optimizer="auto", fraction=a.fraction, workers=a.workers,
            project=str(SORTIES), name=nom, exist_ok=True, plots=True, verbose=False, **AUGMENT)
    duree = time.time() - t0
    dossier = SORTIES / nom
    best = dossier / "weights" / "best.pt"

    metr = evaluer(best, data, a.imgsz, dev, dossier, nom, {"modele": modele, "graine": a.seed, "epoques_demandees": a.epochs,
                                                         "fraction": a.fraction, "duree_entrainement_min": round(duree / 60, 1),
                                                         "controle_dataset": controle})
    mb = YOLO(str(best))
    # ---- export ONNX (livrable) : 640×640, lot 1, opset 17
    onnx = mb.export(format="onnx", imgsz=a.imgsz, opset=17, simplify=True, dynamic=False)
    print(json.dumps(metr, indent=1, ensure_ascii=False))
    print(f"\nPoids : {best}\nONNX  : {onnx}")
    return dossier


def evaluer(best, data, imgsz, dev, dossier, nom, meta):
    """Évalue un best.pt sur le split TEST : métriques Ultralytics, prédictions COCO JSON, mAP pycocotools."""
    from ultralytics import YOLO
    dossier = Path(dossier); dossier.mkdir(parents=True, exist_ok=True)
    mb = YOLO(str(best))
    r = mb.val(data=str(data), split="test", imgsz=imgsz, device=dev, conf=0.001, iou=0.6, plots=True,
               project=str(SORTIES), name=f"{nom}_test", exist_ok=True, verbose=False)
    par_classe = {noms(data)[int(c)]: {"precision": round(float(r.box.p[i]), 4), "rappel": round(float(r.box.r[i]), 4),
                                       "map50": round(float(r.box.ap50[i]), 4), "map50_95": round(float(r.box.ap[i]), 4)}
                  for i, c in enumerate(r.box.ap_class_index)}
    gt = coco_verite(data, "test")
    preds = []
    ids = {im["file_name"]: im["id"] for im in gt["images"]}
    for p in images_du_split(data, "test"):
        res = mb.predict(str(p), imgsz=imgsz, conf=0.001, iou=0.6, device=dev, verbose=False, max_det=300)[0]
        for (x1, y1, x2, y2), c, s in zip(res.boxes.xyxy.tolist(), res.boxes.cls.tolist(), res.boxes.conf.tolist()):
            preds.append({"image_id": ids[p.name], "category_id": int(c), "bbox": [round(x1, 2), round(y1, 2), round(x2 - x1, 2), round(y2 - y1, 2)],
                          "score": round(float(s), 5)})
    (dossier / "predictions_test_coco.json").write_text(json.dumps(preds))
    (dossier / "verite_test_coco.json").write_text(json.dumps(gt))
    from ultralytics.utils.torch_utils import get_flops, get_num_params
    metr = dict(meta, appareil=dev, parametres_M=round(get_num_params(mb.model) / 1e6, 2), gflops_640=round(get_flops(mb.model, imgsz), 1),
                test_ultralytics={"precision": round(float(r.box.mp), 4), "rappel": round(float(r.box.mr), 4),
                                  "map50": round(float(r.box.map50), 4), "map50_95": round(float(r.box.map), 4), "par_classe": par_classe},
                test_coco=coco_map(gt, preds), n_images_test=len(gt["images"]), n_objets_test=len(gt["annotations"]))
    (dossier / "metriques_test.json").write_text(json.dumps(metr, indent=1, ensure_ascii=False))
    return metr


if __name__ == "__main__":
    main()
