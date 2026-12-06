"""Lance tout d'un coup : contrôle et correction du dataset → entraînement → test → SAHI → quantification → rapport HTML.

    python tout_lancer.py --data "C:/chemin/mergeddata.v8i.yolov11/data.yaml"                       (GPU : yolo11s, 80 époques)
    python tout_lancer.py --data ... --model yolo11n.pt --epochs 60                                   (version téléphone)
    python tout_lancer.py --data ... --rapide                                                         (vérifier que tout marche, ~10 min)
    python tout_lancer.py --data ... --seeds 0 1 2                                                    (cahier : 3 à 5 graines)
"""
import argparse
import importlib
import json
import statistics as st

def main():
    etape = {n: importlib.import_module(m) for n, m in
             (("entrainer", "1_entrainer"), ("sahi", "2_evaluer_sahi"), ("quantif", "3_quantifier"), ("rapport", "4_rapport"))}

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True)
    ap.add_argument("--model", default=None)
    ap.add_argument("--epochs", type=int, default=80)
    ap.add_argument("--seeds", type=int, nargs="*", default=[42])
    ap.add_argument("--rapide", action="store_true")
    ap.add_argument("--sans-sahi", action="store_true")
    ap.add_argument("--sans-quantif", action="store_true")
    ap.add_argument("--sahi-max-images", type=int, default=300)
    a = ap.parse_args()

    dossiers = []
    for s in a.seeds:
        args = ["--data", a.data, "--epochs", str(a.epochs), "--seed", str(s)] + (["--model", a.model] if a.model else []) + (["--rapide"] if a.rapide else [])
        dossiers.append(etape["entrainer"].main(args))
    premier = dossiers[0]
    best = str(premier / "weights" / "best.pt")
    if not a.sans_sahi:
        etape["sahi"].main(["--data", a.data, "--modele", best, "--max-images", str(30 if a.rapide else a.sahi_max_images)])
    if not a.sans_quantif:
        etape["quantif"].main(["--data", a.data, "--modele", best] + (["--calib", "50", "--n-latence", "20"] if a.rapide else []))
    for d in dossiers:
        etape["rapport"].main(["--nom", d.name])
    if len(dossiers) > 1:
        v = [json.loads((d / "metriques_test.json").read_text())["test_ultralytics"] for d in dossiers]
        for k in ("map50", "map50_95"):
            x = [r[k] for r in v]
            print(f"{k} sur {len(x)} graines : {st.mean(x):.4f} ± {st.stdev(x):.4f}")
    print("\nTerminé. Rapport :", premier.parent / f"rapport_{premier.name}.html")


if __name__ == "__main__":
    main()
