"""P6 / livrable · Courbe de Pareto précision – latence – énergie, produite automatiquement.

    python 8_pareto.py --quantif sorties/quantif_chaima_yolo11s/quantification.json \
                       [--sahi sorties/sahi_chaima_yolo11s_pt/comparaison.json] \
                       [--telephone mesures_telephone.json]

mesures_telephone.json (mesures du créneau embarqué, une entrée par format testé sur le téléphone) :
  {"tflite_int8": {"fps": 12.3, "p50_ms": 78, "p95_ms": 95, "puissance_w": 3.1, "ram_mo": 210, "temp_c": 41}, ...}
Si elles sont données, la latence et l'énergie du téléphone remplacent celles du processeur de développement.
Énergie par image (J) = puissance (W) × latence p50 (s). Sorties : sorties/pareto.png, sorties/pareto.json.
"""
import argparse
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ICI = Path(__file__).resolve().parent


def front(points):
    """Points non dominés : personne n'est à la fois plus rapide ET plus précis."""
    f = []
    for p in points:
        if not any(q["latence_ms"] <= p["latence_ms"] and q["map50_95"] >= p["map50_95"] and q is not p
                   and (q["latence_ms"] < p["latence_ms"] or q["map50_95"] > p["map50_95"]) for q in points):
            f.append(p)
    return sorted(f, key=lambda p: p["latence_ms"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quantif", required=True)
    ap.add_argument("--sahi")
    ap.add_argument("--telephone")
    ap.add_argument("--sortie", default=str(ICI / "sorties" / "pareto"))
    a = ap.parse_args()
    q = json.loads(Path(a.quantif).read_text())["formats"]
    tel = json.loads(Path(a.telephone).read_text()) if a.telephone else {}
    pts = []
    for nom, f in q.items():
        pts.append({"nom": nom, "map50_95": f["map50_95"], "taille_mo": f["taille_mo"], "latence_ms": f["latence_cpu_ici"]["p50_ms"],
                    "p95_ms": f["latence_cpu_ici"]["p95_ms"], "source_latence": "processeur de développement",
                    "puissance_w": None, "energie_j_image": None, "fps_par_w": None})
        t = tel.get(nom)
        if t:   # point séparé : on ne mélange pas les appareils sur le même front
            p = {"nom": nom, "map50_95": t.get("map50_95", f["map50_95"]), "taille_mo": f["taille_mo"], "latence_ms": t["p50_ms"],
                 "p95_ms": t["p95_ms"], "source_latence": "téléphone", "puissance_w": t.get("puissance_w")}
            p["energie_j_image"] = round(p["puissance_w"] * p["latence_ms"] / 1000, 3) if p["puissance_w"] else None
            p["fps_par_w"] = round((1000 / p["latence_ms"]) / p["puissance_w"], 2) if p["puissance_w"] else None
            pts.append(p)
    if a.sahi:
        for nom, r in json.loads(Path(a.sahi).read_text())["resultats"].items():
            if nom != "normal_640":
                pts.append({"nom": nom, "map50_95": r["map50_95"], "latence_ms": r["latence_ms_p50"], "p95_ms": r["latence_ms_p95"],
                            "source_latence": "processeur de développement", "puissance_w": None, "energie_j_image": None,
                            "taille_mo": None, "fps_par_w": None})
    fr = front([p for p in pts if p["source_latence"] != "téléphone"])
    fig, ax = plt.subplots(figsize=(8, 5), dpi=150)
    for i, p in enumerate(sorted(pts, key=lambda p: p["latence_ms"])):
        sur = p in fr
        taille = 60 + 60 * p["energie_j_image"] if p["energie_j_image"] else 70
        tel_pt = p["source_latence"] == "téléphone"
        ax.scatter(p["latence_ms"], p["map50_95"], s=taille * (2.2 if tel_pt else 1), color="#d9480f" if tel_pt else ("#1f9d63" if sur else "#9aa5a8"),
                   zorder=3, marker="*" if tel_pt else "o", edgecolor="#0b3d2c" if sur else "none")
        lab = p["nom"] + (" · téléphone" if p["source_latence"] == "téléphone" else "") + (f"\n{p['energie_j_image']} J/img · {round(1000 / p['latence_ms'] / p['puissance_w'], 2)} FPS/W" if p["energie_j_image"] else "")
        ax.annotate(lab, (p["latence_ms"], p["map50_95"]), textcoords="offset points", xytext={"sahi_320_seul": (-80, -4), "sahi_320_chev20": (8, 4)}.get(p["nom"], (-95 if p["latence_ms"] > 2000 else 6, 5 - 12 * (i % 3))), fontsize=7.5)
    ax.plot([p["latence_ms"] for p in fr], [p["map50_95"] for p in fr], "--", color="#1f9d63", lw=1.2, zorder=2, label="front de Pareto")
    ax.set_xscale("log")
    ax.set_xlabel("latence médiane par image (ms, échelle log)" + (" · ★ mesuré sur le téléphone, ● processeur de développement" if tel else " · processeur de développement"))
    ax.set_ylabel("mAP50-95 sur le test")
    ax.set_title("PosidoniaGuard · précision – latence – énergie (YOLO11s)")
    ax.grid(alpha=0.3, which="both")
    ax.legend(loc="lower left", fontsize=8)
    fig.text(0.01, 0.01, "★ : énergie par image = puissance mesurée sur le téléphone × latence p50 (2,40 J ; 2,44 J avec la latence moyenne).", fontsize=7, color="#555")
    out = Path(a.sortie)
    out.parent.mkdir(parents=True, exist_ok=True)
    fig.tight_layout()
    fig.savefig(out.with_suffix(".png"))
    out.with_suffix(".json").write_text(json.dumps({"points": pts, "front_de_pareto": [p["nom"] for p in fr]}, indent=1, ensure_ascii=False))
    print("front de Pareto :", [p["nom"] for p in fr], "→", out.with_suffix(".png"))


if __name__ == "__main__":
    main()
