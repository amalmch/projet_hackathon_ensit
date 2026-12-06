"""PosidoniaGuard · scénario de démonstration des agents, étape par étape (devant le jury).

    python scripts/scenario_demo.py            (les 3 services doivent tourner : API 8100, runner 8200, n8n 5678)
    python scripts/scenario_demo.py --auto     (sans pause, pour répéter)

Remplit d'abord la mémoire avec des passages simulés (images synthétiques), puis déclenche chaque agent.
Pour la vraie démo, les étapes 1 et 2 peuvent venir du téléphone de Chaima (POST /analyse).
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tests"))
from test_agents import API, N8N, analyse, journal, req, scene  # noqa: E402

AUTO = "--auto" in sys.argv


def etape(t):
    print(f"\n>>> {t}")
    if not AUTO:
        input("    Entrée pour lancer…")


def montrer_journal(depuis):
    for j in reversed(journal(n=40)):
        if j["id"] > depuis:
            print(f"    [{j['agent']}] {j['message'][:160]}")


def dernier_id():
    j = journal(n=1)
    return j[0]["id"] if j else 0


etape("0. Mémoire : anciennes zones de la carte de 1990 + premiers passages du drone")
req(API + "/zones", {"nom": "Zarrat (carte 1990)", "lat": 33.9330, "lon": 10.1350, "origine": "historique"})
req(API + "/zones", {"nom": "Teboulbou (carte 1990)", "lat": 33.9180, "lon": 10.1350, "origine": "historique"})
k = dernier_id()
analyse(scene(0.02, seed=1), 33.9330, 10.1140, "Ghannouch Nord")
analyse(scene(0.45, seed=2), 33.9227, 10.1185, "Chott Essalam", etat="infecte")
analyse(scene(0.97, seed=3), 33.9050, 10.1080, "Port de Gabès", etat="infecte")
time.sleep(6); montrer_journal(k)

etape("1. Agent Mission : tournée automatique (zones sous alerte, anciennes zones, check-ups)")
k = dernier_id(); req(N8N + "/pg-mission", {"type": "auto"}); time.sleep(4); montrer_journal(k)

etape("2. Agent Pollution : la bouée ESP32 mesure une eau acide et trouble")
k = dernier_id()
req(N8N + "/pg-pollution", {"source": "bouee", "bouee": "ESP32-1", "lat": 33.92, "lon": 10.106, "ph": 6.9, "turbidite_ntu": 48, "temperature": 21.5})
time.sleep(4); montrer_journal(k)

etape("3. Le drone confirme le rejet → usine, autorités, bateau à rideau devant l'herbier sain")
k = dernier_id(); req(API + "/rejets", {"lat": 33.9250, "lon": 10.1100, "source": "drone"}); time.sleep(5); montrer_journal(k)
for b in req(API + "/bateaux"):
    print(f"    {b['nom']} : {b['statut']}" + (f" → {b['cible']['zone']}" if b["cible"] else ""))

etape("4. Agent Mémoire : question en langage naturel")
r = req(N8N + "/pg-memoire", {"question": "Quelles zones sont menacées et que font les agents ?"})
print("    " + r["reponse"])

etape("5. Agent Check-up : rapport mensuel")
k = dernier_id(); req(N8N + "/pg-checkup", {"rapport": True}); time.sleep(4); montrer_journal(k)

etape("6. Agent Expériences (P6) : 2 configurations × 3 graines (simulation rapide)")
k = dernier_id()
req(N8N + "/pg-experiences", {"configs": ["yolo11n_baseline", "yolo11n_sans_augmentation"], "seeds": [0, 1, 2], "demo": True})
time.sleep(14); montrer_journal(k)
print("\nFin du scénario.")
