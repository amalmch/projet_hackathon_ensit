"""Taux de confusion posidonie ↔ cymodocée sur le split TEST (critères P3 « baisse des confusions » et P4).

    python 5_confusion.py --data "mergeddata.v8i.yolov11/data.yaml" --modele chemin/best.pt --nom baseline
    python 5_confusion.py --data ... --modele runs/.../best.pt --nom contribution --reference sorties/confusion_baseline.json

Définition (écrite dans le rapport) : parmi les herbes détectées ET appariées à une vérité terrain (IoU ≥ 0,45,
conf ≥ 0,25, matrice de confusion d'Ultralytics), part de celles dont l'espèce prédite est la mauvaise.
Avec --reference, calcule la baisse relative des confusions par rapport à la baseline (barème : ≥ 30 % → 6 pts).
"""
import argparse
import json
from pathlib import Path

from commun import SORTIES, appareil, noms, preparer_dataset


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--modele", required=True)
    ap.add_argument("--nom", default="modele")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--reference", default=None, help="json de confusion de la baseline")
    a = ap.parse_args()

    from ultralytics import YOLO
    data, _ = preparer_dataset(a.data)
    n = noms(data)
    ip, ic = [k for k, v in n.items() if v == "posidonie"][0], [k for k, v in n.items() if v == "cymodocee"][0]
    r = YOLO(a.modele).val(data=str(data), split="test", imgsz=a.imgsz, device=appareil(), plots=True, verbose=False,
                           project=str(SORTIES), name=f"confusion_{a.nom}", exist_ok=True)
    m = r.confusion_matrix.matrix            # m[prédit, vrai], dernière ligne/colonne = fond
    pp, cc, pc, cp = m[ip, ip], m[ic, ic], m[ip, ic], m[ic, ip]   # pc : cymodocée vraie prédite posidonie
    apparies = pp + cc + pc + cp
    res = {
        "modele": a.modele, "n_apparies": int(apparies),
        "taux_confusion": round(float((pc + cp) / apparies), 4) if apparies else None,
        "cymodocee_vue_comme_posidonie": round(float(pc / (cc + pc)), 4) if cc + pc else None,
        "posidonie_vue_comme_cymodocee": round(float(cp / (pp + cp)), 4) if pp + cp else None,
        "cymodocee_manquee_fond": round(float(m[-1, ic] / m[:, ic].sum()), 4),
        "posidonie_manquee_fond": round(float(m[-1, ip] / m[:, ip].sum()), 4),
        "map50_95_test": round(float(r.box.map), 4), "map50_test": round(float(r.box.map50), 4),
    }
    if a.reference:
        ref = json.loads(Path(a.reference).read_text())
        if ref.get("taux_confusion"):
            res["baisse_vs_reference_pct"] = round(100 * (1 - res["taux_confusion"] / ref["taux_confusion"]), 1)
    out = SORTIES / f"confusion_{a.nom}.json"
    out.write_text(json.dumps(res, indent=1, ensure_ascii=False))
    print(json.dumps(res, indent=1, ensure_ascii=False))
    print("→", out)


if __name__ == "__main__":
    main()
