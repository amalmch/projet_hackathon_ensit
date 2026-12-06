"""Test de bout en bout sur images synthétiques (fond bleu, rubans verts, taches brunes, panache blanc).
Les chiffres n'ont pas de valeur scientifique : on vérifie que la chaîne fonctionne et que les règles réagissent.

    python tests/test_pipeline.py
"""
import io
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.chdir(ROOT)
shutil.rmtree("data_test", ignore_errors=True)
os.environ["PG_DB"] = "data_test/pg.sqlite"

import numpy as np
from PIL import Image, ImageDraw

from pg_analyse import config as C
C.IMAGES_DIR = "data_test/images"


def scene(necrose=0.15, plume=False, seed=0, cym=True):
    rng = np.random.default_rng(seed)
    im = Image.new("RGB", (640, 640), (38, 92, 128))          # eau
    d = ImageDraw.Draw(im)
    if plume:
        d.ellipse((230, 0, 640, 330), fill=(205, 210, 206))    # panache blanchâtre
    for i in range(26):                                         # posidonie : rubans larges
        x = 40 + i * 9
        col = (120, 80, 40) if rng.random() < necrose else (52, 140, 60)
        d.line([(x, 620), (x + rng.integers(-20, 20), 330)], fill=col, width=7)
    if cym:
        for i in range(30):                                     # cymodocée : feuilles fines
            x = 380 + i * 7
            d.line([(x, 620), (x + rng.integers(-15, 15), 450)], fill=(90, 170, 70), width=2)
    return im


DETS = [{"classe": "posidonie", "conf": .91, "box": [30, 320, 300, 625]},
        {"classe": "cymodocee", "conf": .84, "box": [370, 440, 600, 625]}]

ok = lambda m: print("  ✓", m)

from fastapi.testclient import TestClient
from pg_analyse.api import app
cl = TestClient(app)


def post(img, lat, lon, dets=DETS, t=None, nom=None):
    b = io.BytesIO(); img.save(b, "JPEG", quality=92)
    data = {"lat": lat, "lon": lon, "detections": json.dumps(dets), "temperature_eau": 24.5}
    if t: data["date"] = t
    if nom: data["zone_nom"] = nom
    r = cl.post("/analyse", files={"image": ("x.jpg", b.getvalue(), "image/jpeg")}, data=data)
    assert r.status_code == 200, r.text
    return r.json()


print("1. Analyse d'une image")
r1 = post(scene(necrose=0.45, seed=1), 33.9310, 10.1320, t="2026-11-05T09:00:00+00:00", nom="Herbier Ghannouch Nord")
a = r1["analyse"]
ok(f"posidonie {a['especes']['posidonie']['couverture']:.2f} · cymodocée {a['especes']['cymodocee']['couverture']:.2f} · "
   f"nécrose {a['necrose']:.2f} ({a['gravite']}) · indice de santé {a['indice_sante']}")
assert a["especes"]["posidonie"]["couverture"] > 0.1 and 0.1 < a["necrose"] < 0.6
ok(r1["resume"])

print("2. Check-up 30 jours plus tard : la zone va mieux")
r2 = post(scene(necrose=0.02, seed=2), 33.93103, 10.13202, t="2026-12-05T09:00:00+00:00")
assert r2["zone"]["id"] == r1["zone"]["id"], "le passage doit être rattaché à la même zone"
ok(f"évolution {r2['comparaison']['evolution_pct']:+.1f} % → {r2['comparaison']['tendance']}")
assert r2["comparaison"]["tendance"] == "amélioration"

print("3. Zone en infection critique")
r3 = post(scene(necrose=0.97, seed=3), 33.9200, 10.1500, nom="Herbier Chott Essalam")
types = [x["type"] for x in r3["alertes"]]
ok(f"gravité {r3['analyse']['gravite']} → alertes {types}")
assert "zone_tres_infectee" in types

print("4. Panache vu par le drone")
r4 = post(scene(necrose=0.05, plume=True, seed=4), 33.9400, 10.1100, nom="Herbier Gabès Port")
types = [x["type"] for x in r4["alertes"]]
ok(f"panache {r4['analyse']['panache_ratio']:.2f} → alertes {types}")
assert "rejet_detecte" in types and "zone_a_proteger" in types

print("5. Rejet signalé par le satellite près d'une zone saine")
j = cl.post("/rejets", json={"lat": 33.9315, "lon": 10.1330, "source": "Sentinel-2"}).json()
ok(f"zones à protéger : {j['zones_a_proteger']}")
assert j["zones_a_proteger"]

print("6. Rideau posé, statut de l'alerte, mémoire et check-ups")
al = cl.get("/alertes", params={"statut": "ouverte"}).json()
z = [x for x in al if x["type"] == "zone_a_proteger"][0]
s = cl.post(f"/alertes/{z['id']}/statut", json={"statut": "rideau_pose", "note": "bateau B-02"}).json()
ok(f"alerte {s['id']} → {s['statut']}")
zs = cl.get("/zones").json()
ok(f"{len(zs)} zones mémorisées ; dernière tendance zone 1 : {zs[0]['dernier_passage']['tendance']}")
cl.post("/zones", json={"nom": "Ancien herbier Zarrat (historique)", "lat": 33.70, "lon": 10.37, "origine": "historique"})
due = cl.get("/checkups/a-faire").json()
ok(f"check-ups à faire : {[d['nom'] for d in due]}")
assert any("Zarrat" in d["nom"] for d in due)
h = cl.get(f"/zones/{r1['zone']['id']}/historique").json()
ok(f"historique zone 1 : {len(h['passages'])} passages")
img = cl.get("/images/" + Path(r2["image_annotee"]).name)
assert img.status_code == 200
Path("data_test/exemple_annotee.jpg").write_bytes(img.content)
ok("image annotée servie par l'API")

print("7. Livrable P3 : CSV de couverture depuis des étiquettes YOLO")
os.makedirs("data_test/ds/images", exist_ok=True); os.makedirs("data_test/ds/labels", exist_ok=True)
scene(seed=5).save("data_test/ds/images/a.jpg")
Path("data_test/ds/labels/a.txt").write_text("0 0.258 0.737 0.422 0.477\n1 0.758 0.830 0.359 0.289\n")
from pg_analyse import batch
rows = batch.main(["--images", "data_test/ds/images", "--labels", "data_test/ds/labels", "--out", "data_test/couverture.csv"])
assert rows and rows[0]["couv_totale"] > 0.2
print("\nTOUT FONCTIONNE.")
