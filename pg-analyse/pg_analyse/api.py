"""API d'analyse, appelée par la plateforme d'Amal, l'application de Chaima et les agents n8n.

    PG_MODEL=chemin/vers/best.pt uvicorn pg_analyse.api:app --host 0.0.0.0 --port 8100

Routes :
  POST /analyse                 image + lat + lon (+ zone_id, + detections JSON) → analyse complète
  GET  /zones                   zones mémorisées, avec leur dernier état
  POST /zones                   ajouter une ancienne zone d'herbier (mémoire historique)
  GET  /zones/{id}/historique   tous les passages d'une zone
  GET  /checkups/a-faire        zones sans passage depuis 30 jours (ou jamais visitées)
  GET  /alertes                 alertes (filtre ?statut=ouverte)
  POST /alertes/{id}/statut     ex. {"statut": "rideau_pose"} ou {"statut": "close"}
  POST /rejets                  rejet signalé par le satellite ou une bouée (lat, lon, source)
  GET  /images/{nom}            images originales et annotées
  GET  /sante
  GET  /demo                    page de test du Transformer de gravité
  + routes des agents IA (agents_api.py) : /ia/rediger, /notifier, /agents/journal, /missions, /bateaux,
    /satellite/turbidite, /bouee, /experiences
"""
from __future__ import annotations

import io
import json
import os
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from PIL import Image

from . import agents_api
from . import config as C
from .pipeline import process
from .store import Store, dist_m, now

def _charger_env(chemin=".env"):
    """Lit le fichier .env (CLE=valeur) sans dépendance externe ; les variables déjà définies gardent leur valeur."""
    p = Path(chemin)
    if p.exists():
        for ligne in p.read_text(encoding="utf-8").splitlines():
            ligne = ligne.strip()
            if ligne and not ligne.startswith("#") and "=" in ligne:
                k, v = ligne.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_charger_env()
app = FastAPI(title="PosidoniaGuard · analyse", version="1.1")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
STORE = Store(os.getenv("PG_DB", C.DB_PATH))
MODEL = os.getenv("PG_MODEL")
agents_api.init(STORE)
app.include_router(agents_api.router)
REJETS: list[dict] = []          # rejets signalés par le satellite ou les bouées
REJET_RAYON_M = 2000


@app.get("/demo", include_in_schema=False)
def demo():
    """Page de test du Transformer : déposer une image, tracer un cadre, voir le niveau d'infection."""
    return FileResponse(Path(__file__).parent / "static" / "demo.html")


@app.get("/sante")
def sante():
    cles = {k: bool(os.getenv(k)) for k in ("GROQ_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "TELEGRAM_BOT_TOKEN",
                                             "CDSE_CLIENT_ID", "PG_N8N_URL")}
    return {"ok": True, "modele": MODEL or "aucun (détections à fournir en JSON)", "zones": len(STORE.zones()), "configuration": cles}


@app.post("/analyse")
async def analyse(image: UploadFile = File(...), lat: float = Form(...), lon: float = Form(...),
                  zone_id: int | None = Form(None), zone_nom: str | None = Form(None),
                  detections: str | None = Form(None), temperature_eau: float | None = Form(None),
                  date: str | None = Form(None)):
    try:
        img = Image.open(io.BytesIO(await image.read()))
    except Exception:
        raise HTTPException(422, "image illisible")
    proche = any(dist_m(lat, lon, r["lat"], r["lon"]) <= REJET_RAYON_M for r in REJETS)
    try:
        res = process(img, lat, lon, STORE, zone_id, zone_nom, detections, MODEL, temperature_eau,
                      fetch_sst=temperature_eau is None, rejet_proche=proche, t=date)
    except RuntimeError as e:
        raise HTTPException(503, str(e))
    agents_api.declencher("pg-analyse", {k: v for k, v in res.items() if k not in ("image",)})
    return res


@app.get("/zones")
def zones():
    out = []
    for z in STORE.zones():
        last = STORE.last_passage(z["id"])
        out.append(dict(z, dernier_passage=None if not last else {
            "t": last["t"], "couverture": last["analyse"]["couverture_totale"], "necrose": last["analyse"]["necrose"],
            "gravite": last["analyse"]["gravite"], "indice_sante": last["analyse"]["indice_sante"],
            "evolution_pct": (last["comparaison"] or {}).get("evolution_pct"),
            "tendance": (last["comparaison"] or {}).get("tendance"), "image_annotee": last["image_annotee"],
            "image": last["image"], "sst": last["sst"], "n_passages": len(STORE.passages(z["id"])),
            "posidonie": last["analyse"]["especes"]["posidonie"]["couverture"],
            "cymodocee": last["analyse"]["especes"]["cymodocee"]["couverture"],
            "part_cymodocee": round(last["analyse"]["especes"]["cymodocee"]["couverture"] / max(1e-6, last["analyse"]["couverture_totale"]), 3),
            "infection_pire": (last["analyse"].get("infection") or {}).get("pire_niveau"),
            "infection_details": [d.get("affichage") for d in (last["analyse"].get("infection") or {}).get("details", [])],
            "recolonisation": bool((last["comparaison"] or {}).get("recolonisation_cymodocee"))}))
    return out


@app.post("/zones")
def add_zone(body: dict):
    for k in ("nom", "lat", "lon"):
        if k not in body:
            raise HTTPException(422, f"champ manquant : {k}")
    zid = STORE.add_zone(body["nom"], body["lat"], body["lon"], body.get("rayon_m", C.ZONE_RADIUS_M),
                         body.get("origine", "historique"), body.get("note", ""))
    return STORE.zone(zid)


@app.get("/zones/{zid}/historique")
def historique(zid: int):
    if not STORE.zone(zid):
        raise HTTPException(404, "zone inconnue")
    return {"zone": STORE.zone(zid), "passages": STORE.passages(zid)}


@app.get("/checkups/a-faire")
def checkups():
    return STORE.due_checkups()


@app.get("/alertes")
def alertes(statut: str | None = None):
    return STORE.alerts(statut)


@app.post("/alertes/{aid}/statut")
def statut(aid: int, body: dict):
    r = STORE.set_alert_status(aid, body.get("statut", "close"), body.get("note", ""))
    if not r:
        raise HTTPException(404, "alerte inconnue")
    return r


@app.post("/rejets")
def rejet(body: dict):
    """Un rejet vu par le satellite (niveau 1) ou une bouée (niveau 3). Les zones saines ou peu
    atteintes à moins de 2 km reçoivent une alerte « zone à protéger »."""
    r = {"lat": float(body["lat"]), "lon": float(body["lon"]), "source": body.get("source", "satellite"), "t": now()}
    REJETS.append(r)
    nouv = [STORE.add_alert({"type": "rejet_detecte", "gravite": "haute", "lat": r["lat"], "lon": r["lon"],
                     "message": f"Rejet signalé par {r['source']}.", "action": "Alerter l'usine et les autorités ; envoyer le drone confirmer.",
                     "details": r})]
    touched = []
    for z in STORE.zones():
        last = STORE.last_passage(z["id"])
        if dist_m(r["lat"], r["lon"], z["lat"], z["lon"]) <= REJET_RAYON_M and last and last["analyse"]["gravite"] in (None, "très peu", "moyen"):
            aid = STORE.add_alert({"type": "zone_a_proteger", "gravite": "haute", "zone_id": z["id"], "lat": z["lat"], "lon": z["lon"],
                                   "message": f"Rejet à {dist_m(r['lat'], r['lon'], z['lat'], z['lon']):.0f} m de la zone {z['nom']}.",
                                   "action": "Envoyer un bateau équipé d'un rideau anti-turbidité.", "details": {"rejet": r}})
            touched.append({"zone": z["nom"], "alerte_id": aid})
            nouv.append(aid)
    agents_api.declencher("pg-alertes", {"origine": "rejet", "alertes": [a for a in STORE.alerts() if a["id"] in nouv]})
    return {"rejet": r, "zones_a_proteger": touched}


@app.post("/rejets/clore")
def clore_rejets(body: dict | None = None):
    """Le rejet est terminé (check-up de contrôle) : on oublie sa position pour ne plus déclencher « zone à protéger »."""
    n = len(REJETS)
    REJETS.clear()
    for a in STORE.alerts():
        if a["type"] in ("rejet_detecte", "zone_a_proteger") and not str(a["statut"]).startswith("clos"):
            STORE.set_alert_status(a["id"], "close", (body or {}).get("note", "rejet terminé, zone revenue à un état non critique"))
    agents_api.log("Pollution", f"Rejet clos ({n} signalement(s)) : les herbiers voisins ne sont plus menacés.")
    return {"rejets_clos": n}


@app.post("/demo/reinitialiser")
def reinitialiser():
    """Vide la mémoire (zones, passages, alertes, journal, missions) pour rejouer la démonstration."""
    for t in ("passages", "alertes", "zones", "journal", "missions", "bouee"):
        STORE.db.execute(f"DELETE FROM {t}")
    STORE.db.execute("DELETE FROM bateaux")
    STORE.db.commit()
    REJETS.clear()
    agents_api.init(STORE)
    agents_api.log("API", "Mémoire réinitialisée pour la démonstration.")
    return {"ok": True}


@app.get("/images/{nom}")
def image(nom: str):
    p = Path(C.IMAGES_DIR) / Path(nom).name
    if not p.exists():
        raise HTTPException(404, "image inconnue")
    return FileResponse(p)
