"""Étape 4 · Rassemble les résultats dans une page HTML autonome (images incluses) : sorties/rapport_<nom>.html

    python 4_rapport.py --nom yolo11s_s42
"""
from __future__ import annotations

import argparse
import base64
import html
import json
from pathlib import Path

from commun import SORTIES


def img64(p: Path, largeur="100%"):
    if not p.exists():
        return f"<p class=n>(image absente : {p.name})</p>"
    t = "jpeg" if p.suffix.lower() in (".jpg", ".jpeg") else "png"
    return f'<img style="width:{largeur}" src="data:image/{t};base64,{base64.b64encode(p.read_bytes()).decode()}">'


def table(lignes, entetes):
    h = "".join(f"<th>{html.escape(str(e))}</th>" for e in entetes)
    b = "".join("<tr>" + "".join(f"<td>{html.escape(str(c))}</td>" for c in l) + "</tr>" for l in lignes)
    return f"<table><tr>{h}</tr>{b}</table>"


def main(a=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--nom", required=True, help="nom du dossier d'entraînement dans sorties/, ex. yolo11s_s42")
    a = ap.parse_args(a)
    d = SORTIES / a.nom
    m = json.loads((d / "metriques_test.json").read_text(encoding="utf-8"))
    parts = [f"<h1>GreenAI · YOLO posidonie / cymodocée · {html.escape(a.nom)}</h1>",
             f"<p class=n>Modèle {m['modele']} · graine {m['graine']} · {m['parametres_M']} M paramètres · {m['gflops_640']} GFLOPs à 640 · "
             f"entraînement {m['duree_entrainement_min']} min sur {m.get('appareil_entrainement') or ('GPU' if m['appareil'] != 'cpu' else 'CPU')} · "
             f"test : {m['n_images_test']} images, {m['n_objets_test']} objets</p>"]
    c = m.get("controle_dataset", {})
    if c:
        parts.append("<h2>Contrôle du dataset</h2>" + table(
            [[s, v["images"], v["fichiers_melanges"], v["fichiers_polygones"], v["fichiers_boites"], v["fichiers_vides_ou_absents"], v["lignes_invalides"],
              ", ".join(f"{k} {n}" for k, n in v["objets"].items())] for s, v in c.items()],
            ["split", "images", "fichiers mélangés (ignorés par Ultralytics sans correction)", "polygones → boîtes", "boîtes", "vides", "lignes invalides", "objets"]))
    t = m["test_ultralytics"]
    parts.append("<h2>Résultats sur le split TEST</h2>" + table(
        [["toutes classes", t["precision"], t["rappel"], t["map50"], t["map50_95"]]] +
        [[k, v["precision"], v["rappel"], v["map50"], v["map50_95"]] for k, v in t["par_classe"].items()],
        ["classe", "précision", "rappel", "mAP50", "mAP50-95"]))
    parts.append(f"<p class=n>Contrôle pycocotools sur les prédictions COCO JSON : mAP50-95 {m['test_coco']['map50_95']}, mAP50 {m['test_coco']['map50']}.</p>")
    parts.append("<div class=g>" + img64(d / "results.png") + img64(SORTIES / f"{a.nom}_test" / "confusion_matrix_normalized.png") + "</div>")

    for s in sorted(SORTIES.glob("sahi_*/comparaison.json")):
        r = json.loads(s.read_text(encoding="utf-8"))
        if Path(r["modele"]).resolve().parent.parent.name != a.nom and a.nom not in r["modele"]:
            continue
        parts.append(f"<h2>SAHI (inférence découpée) · {html.escape(Path(r['modele']).name)}</h2>" + table(
            [[k, v["map50_95"], v["map50"], v.get("gain_map50_95_vs_normal", ""), v["latence_ms_p50"], v["latence_ms_p95"], v.get("cout_latence_x", "")]
             for k, v in r["resultats"].items()],
            ["configuration", "mAP50-95", "mAP50", "gain vs normal", "latence p50 (ms)", "p95 (ms)", "coût en temps (×)"]))
        parts.append("<p>Colonnes : vérité terrain · inférence normale · SAHI tuiles 320.</p>" + img64(s.parent / "exemples.jpg"))

    q = SORTIES / f"quantif_{a.nom}" / "quantification.json"
    if q.exists():
        r = json.loads(q.read_text(encoding="utf-8"))
        parts.append("<h2>Quantification</h2>" + table(
            [[k, v["map50_95"], f"{v['perte_map50_95_pts']:+.2f}", v["map50"], v["taille_mo"], v.get("compression_x", ""),
              v["latence_cpu_ici"]["p50_ms"], v["latence_cpu_ici"]["p95_ms"], v["latence_cpu_ici"]["fps"]] for k, v in r["formats"].items()],
            ["format", "mAP50-95", "perte (points)", "mAP50", "taille (Mo)", "compression (×)", "p50 (ms)", "p95 (ms)", "FPS"]))
        parts.append(f"<p class=n>{html.escape(r['remarque'])}. Calibration INT8 : {r['n_calibration']} images d'entraînement.</p>")
    page = ("<!DOCTYPE html><html lang=fr><meta charset=utf-8><title>GreenAI · résultats</title><style>"
            "body{font:15px/1.5 system-ui,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#14262c}"
            "h1{font-size:24px}h2{font-size:19px;margin-top:28px;border-bottom:2px solid #2fae6c;padding-bottom:4px}"
            "table{border-collapse:collapse;margin:8px 0;font-variant-numeric:tabular-nums}td,th{border:1px solid #c9d9d2;padding:5px 9px;text-align:left}"
            "th{background:#e4eee8}.n{color:#4b6a72}.g{display:grid;grid-template-columns:1fr 1fr;gap:10px}img{border-radius:6px}</style>"
            + "".join(parts) + "</html>")
    sortie = SORTIES / f"rapport_{a.nom}.html"
    sortie.write_text(page, encoding="utf-8")
    print(sortie)
    return sortie


if __name__ == "__main__":
    main()
