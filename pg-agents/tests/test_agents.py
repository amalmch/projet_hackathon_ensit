"""Test de bout en bout des 7 agents n8n, avec les vrais services qui tournent :

    API d'analyse   http://localhost:8100   (PG_N8N_URL=http://localhost:5678/webhook)
    runner P6       http://localhost:8200
    n8n             http://localhost:5678   (les 7 workflows importés et activés)

    python tests/test_agents.py

Sans clé LLM ni Telegram, les textes viennent du modèle de secours et les messages sont seulement journalisés :
le test vérifie la logique des agents, pas la qualité des textes.
"""
import io
import json
import time
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image, ImageDraw

API, N8N = "http://localhost:8100", "http://localhost:5678/webhook"
ok = lambda m: print("  ✓", m)


def req(url, body=None, method=None, files=None):
    if files is not None:
        bnd = "----pg" + str(time.time_ns())
        parts = []
        for k, v in body.items():
            parts.append(f'--{bnd}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        for k, (fn, data, ct) in files.items():
            parts.append(f'--{bnd}\r\nContent-Disposition: form-data; name="{k}"; filename="{fn}"\r\nContent-Type: {ct}\r\n\r\n'.encode() + data + b"\r\n")
        parts.append(f"--{bnd}--\r\n".encode())
        r = urllib.request.Request(url, data=b"".join(parts), headers={"Content-Type": f"multipart/form-data; boundary={bnd}"})
    elif body is not None:
        r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}, method=method or "POST")
    else:
        r = urllib.request.Request(url, method=method or "GET")
    with urllib.request.urlopen(r, timeout=120) as f:
        t = f.read()
        return json.loads(t) if t else None


def scene(necrose=0.1, plume=False, seed=0):
    rng = np.random.default_rng(seed)
    im = Image.new("RGB", (640, 640), (38, 92, 128))
    d = ImageDraw.Draw(im)
    if plume:
        d.ellipse((230, 0, 640, 330), fill=(205, 210, 206))
    for i in range(26):
        x = 40 + i * 9
        d.line([(x, 620), (x + rng.integers(-20, 20), 330)], fill=(120, 80, 40) if rng.random() < necrose else (52, 140, 60), width=7)
    for i in range(30):
        x = 380 + i * 7
        d.line([(x, 620), (x + rng.integers(-15, 15), 450)], fill=(90, 170, 70), width=2)
    b = io.BytesIO(); im.save(b, "JPEG", quality=92)
    return b.getvalue()


def analyse(img, lat, lon, nom, etat=None):
    dets = [{"classe": "posidonie", "conf": .91, "box": [30, 320, 300, 625]},
            {"classe": "cymodocee", "conf": .84, "box": [370, 440, 600, 625]}]
    if etat:
        dets[0]["etat"] = etat
    return req(API + "/analyse", {"lat": lat, "lon": lon, "zone_nom": nom, "detections": json.dumps(dets), "temperature_eau": 21.5},
               files={"image": ("x.jpg", img, "image/jpeg")})


def journal(agent=None, n=60):
    return req(API + "/agents/journal?limite=%d" % n + (f"&agent={urllib.parse.quote(agent)}" if agent else ""))


def attendre(pred, s=20):
    for _ in range(s * 4):
        if pred():
            return True
        time.sleep(0.25)
    return False


def main():
    print("0. Mémoire initiale : 2 anciennes zones de la carte de 1990")
    req(API + "/zones", {"nom": "Zarrat (carte 1990)", "lat": 33.9330, "lon": 10.1350, "origine": "historique"})
    req(API + "/zones", {"nom": "Teboulbou (carte 1990)", "lat": 33.9180, "lon": 10.1350, "origine": "historique"})
    ok("zones historiques ajoutées")

    print("1. Agent Analyse : herbier sain à Ghannouch Nord")
    r = analyse(scene(0.02, seed=1), 33.9330, 10.1140, "Ghannouch Nord")
    assert attendre(lambda: any(j["agent"] == "Analyse" for j in journal())), "l'agent Analyse n'a rien écrit"
    ok("l'API a déclenché n8n, l'agent Analyse a rédigé et informé l'équipe")

    print("2. Agent Analyse → Alertes : herbe en infection critique au port")
    r = analyse(scene(0.97, seed=3), 33.9050, 10.1080, "Port de Gabès", etat="infecte")
    types = [a["type"] for a in r["alertes"]]
    ok(f"alertes créées par l'API : {types}")
    assert "zone_tres_infectee" in types
    assert attendre(lambda: any(a["statut"] == "expertise_demandee" for a in req(API + "/alertes"))), "pas d'expertise demandée"
    ok("demande d'expertise rédigée et envoyée à l'INSTM, alerte → expertise_demandee")

    print("3. Agent Pollution : satellite (mode démo) → suspicion → drone en confirmation")
    req(N8N + "/pg-pollution", {"source": "satellite"})
    assert attendre(lambda: any(m["type"] == "confirmation" for m in req(API + "/missions"))), "pas de mission de confirmation"
    m = [m for m in req(API + "/missions") if m["type"] == "confirmation"][0]
    ok(f"mission #{m['id']} de confirmation : {m['points'][0]['nom']}")
    assert not any(a["type"] == "rejet_detecte" and a["statut"] != "ouverte" for a in req(API + "/alertes")), "l'usine ne doit pas être alertée sur simple suspicion"
    ok("l'usine n'est PAS alertée sur une simple suspicion")
    req(API + f"/missions/{m['id']}/statut", {"statut": "terminee"})

    print("4. Drone confirme (panache sur l'image) → rejet → usine + autorités + bateau devant l'herbier sain")
    r = req(API + "/rejets", {"lat": 33.9250, "lon": 10.1100, "source": "drone"})
    ok(f"zones à protéger : {[z['zone'] for z in r['zones_a_proteger']]}")
    assert attendre(lambda: any(b["statut"] == "en_route" for b in req(API + "/bateaux"))), "aucun bateau envoyé"
    b = [b for b in req(API + "/bateaux") if b["statut"] == "en_route"][0]
    ok(f"{b['nom']} en route vers {b['cible']['zone']}")
    assert attendre(lambda: any(a["type"] == "rejet_detecte" and a["statut"] == "notifiee" for a in req(API + "/alertes")))
    notifs = [j["message"] for j in journal("Alertes") if j["niveau"] == "notification"]
    assert any("Usine" in n for n in notifs) and any("Autorités" in n for n in notifs) and any("Bateaux" in n for n in notifs)
    ok("usine GCT, autorités et équipage prévenus")

    print("5. Agent Mission : tournée automatique")
    req(N8N + "/pg-mission", {"type": "auto"})
    assert attendre(lambda: any(m["type"] == "auto" for m in req(API + "/missions")))
    m = [m for m in req(API + "/missions") if m["type"] == "auto"][0]
    ok(f"mission #{m['id']} : " + " → ".join(p["nom"] for p in m["points"]))
    assert any("1990" in p["nom"] for p in m["points"]), "les anciennes zones devraient être dans la tournée"

    print("6. Agent Mémoire : question en langage naturel")
    r = req(N8N + "/pg-memoire", {"question": "Quelles zones faut-il visiter en priorité ?"})
    ok(f"réponse ({r['source']}) : {r['reponse'][:120]}…")

    print("7. Agent Check-up : rapport mensuel à la demande")
    req(N8N + "/pg-checkup", {"rapport": True})
    assert attendre(lambda: any("Rapport mensuel" in j["message"] for j in journal("Check-up")))
    ok("rapport mensuel envoyé à l'équipe")

    print("8. Agent Expériences (P6) : 2 configurations × 3 graines (runner en démo)")
    camp = "test-" + str(int(time.time()))
    req(N8N + "/pg-experiences", {"campagne": camp, "configs": ["yolo11n_baseline", "yolo11n_sans_augmentation"], "seeds": [0, 1, 2], "demo": True})
    assert attendre(lambda: len(req(API + f"/experiences?campagne={camp}")) == 6, 60), "les 6 entraînements ne sont pas enregistrés"
    assert attendre(lambda: any("Campagne " + camp in j["message"] for j in journal("Expériences")), 30)
    for l in req(API + f"/experiences/synthese?campagne={camp}"):
        ok(f"{l['config']} : mAP50-95 {l['map50_95']} ± {l['map50_95_ecart_type']} ({l['n_graines']} graines)")

    print("\nJournal des agents (extrait) :")
    for j in reversed(journal(n=14)):
        print(f"  [{j['agent']}] {j['message'][:130]}")
    print("\nTOUS LES AGENTS FONCTIONNENT.")


if __name__ == "__main__":
    main()
