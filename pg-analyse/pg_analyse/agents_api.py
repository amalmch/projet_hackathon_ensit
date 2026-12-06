"""Routes utilisées par les agents IA (n8n), la plateforme d'Amal et le téléphone de Chaima.

Les clés (Groq, Gemini, OpenRouter, Telegram, Copernicus) restent dans le fichier .env de CETTE API :
les workflows n8n n'en contiennent aucune. Ils s'importent et s'activent sans configurer de credentials.

  POST /ia/rediger              texte rédigé par un LLM : Groq → Gemini → OpenRouter → modèle de secours (sans IA)
  POST /notifier                message Telegram vers un destinataire (equipe, usine, autorites, bateaux, instm, drone)
  GET  /agents/journal          décisions des agents (pour le panneau « Agents IA » de la plateforme)
  POST /agents/journal          un agent écrit une décision
  GET  /missions/active         mission en cours, lue par le téléphone-drone
  GET  /missions                toutes les missions
  POST /missions                l'agent Mission crée une mission (liste de points)
  POST /missions/{id}/statut    le téléphone signale : en_cours, terminee, annulee
  GET  /bateaux                 bateaux équipés de rideaux anti-turbidité
  POST /bateaux/{id}            l'agent Alertes envoie un bateau (statut, cible) ; l'équipage confirme
  GET  /satellite/turbidite     turbidité Sentinel-2 près de l'émissaire (Copernicus), ou mode démo
  POST /bouee                   mesure de la bouée ESP32 (pH, turbidité, température)
  GET  /experiences             résultats des expériences (P6)
  POST /experiences             l'agent Expériences enregistre un résultat
"""
from __future__ import annotations

import json
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException

from .store import Store, now

router = APIRouter()
STORE: Store | None = None       # branché par api.py

SCHEMA = """
CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY, t TEXT, agent TEXT, niveau TEXT, message TEXT, details TEXT);
CREATE TABLE IF NOT EXISTS missions(id INTEGER PRIMARY KEY, t TEXT, type TEXT, statut TEXT, raison TEXT, points TEXT, maj TEXT);
CREATE TABLE IF NOT EXISTS bateaux(id TEXT PRIMARY KEY, nom TEXT, lat REAL, lon REAL, rideau_m REAL, statut TEXT,
  cible TEXT, maj TEXT);
CREATE TABLE IF NOT EXISTS bouee(id INTEGER PRIMARY KEY, t TEXT, bouee TEXT, lat REAL, lon REAL, ph REAL,
  turbidite_ntu REAL, temperature REAL);
CREATE TABLE IF NOT EXISTS experiences(id INTEGER PRIMARY KEY, t TEXT, campagne TEXT, config TEXT, seed INTEGER,
  metriques TEXT, statut TEXT);
"""
PORT_GABES = (33.8970, 10.1150)
BATEAUX_DEFAUT = [("B-01", "Bateau B-01", 300), ("B-02", "Bateau B-02", 200)]


def init(store: Store):
    global STORE
    STORE = store
    store.db.executescript(SCHEMA)
    if not store.db.execute("SELECT 1 FROM bateaux").fetchone():
        for bid, nom, rideau in BATEAUX_DEFAUT:
            store.db.execute("INSERT INTO bateaux VALUES(?,?,?,?,?,?,?,?)",
                             (bid, nom, PORT_GABES[0], PORT_GABES[1], rideau, "au_port", None, now()))
    store.db.commit()


def _rows(q, args=()):
    return [dict(r) for r in STORE.db.execute(q, args)]


def _http_json(url, body=None, headers=None, timeout=25, form=False):
    data = None
    h = dict(headers or {})
    # Sans User-Agent, Groq (derrière Cloudflare) refuse Python-urllib : 403 « error code: 1010 »
    h.setdefault("User-Agent", "PosidoniaGuard/1.0 (+https://github.com/amalmch/projet_hackathon_ensit)")
    h.setdefault("Accept", "application/json")
    if body is not None:
        if form:
            data = urllib.parse.urlencode(body).encode()
            h.setdefault("Content-Type", "application/x-www-form-urlencoded")
        else:
            data = json.dumps(body).encode()
            h.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=h, method="POST" if data is not None else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


# ------------------------------------------------------------------ journal
def log(agent: str, message: str, niveau: str = "info", details: dict | None = None) -> dict:
    cur = STORE.db.execute("INSERT INTO journal(t,agent,niveau,message,details) VALUES(?,?,?,?,?)",
                           (now(), agent, niveau, message, json.dumps(details or {}, ensure_ascii=False)))
    STORE.db.commit()
    return {"id": cur.lastrowid, "agent": agent, "message": message}


@router.get("/agents/journal")
def journal(limite: int = 50, agent: str | None = None):
    q, a = "SELECT * FROM journal", ()
    if agent:
        q, a = q + " WHERE agent=?", (agent,)
    rows = _rows(q + " ORDER BY id DESC LIMIT ?", a + (limite,))
    return [dict(r, details=json.loads(r["details"] or "{}")) for r in rows]


@router.post("/agents/journal")
def journal_add(body: dict):
    if not body.get("agent") or not body.get("message"):
        raise HTTPException(422, "agent et message obligatoires")
    return log(body["agent"], body["message"], body.get("niveau", "info"), body.get("details"))


# ------------------------------------------------------------------ LLM
def _openai_compat(base, key, model, system, prompt, max_tokens):
    r = _http_json(base + "/chat/completions",
                   {"model": model, "temperature": 0.3, "max_tokens": max_tokens,
                    "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}]},
                   {"Authorization": f"Bearer {key}"})
    return r["choices"][0]["message"]["content"].strip()


def _gemini(key, model, system, prompt, max_tokens):
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
    r = _http_json(url, {"system_instruction": {"parts": [{"text": system}]},
                         "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                         "generationConfig": {"temperature": 0.3, "maxOutputTokens": max_tokens}})
    return "".join(p.get("text", "") for p in r["candidates"][0]["content"]["parts"]).strip()


SYSTEME = ("Tu es un agent de PosidoniaGuard, système de surveillance des herbiers de posidonie et de cymodocée "
           "du golfe de Gabès. Réponds en français, de façon brève et factuelle, sans inventer de chiffres : "
           "utilise seulement les données fournies. La posidonie est protégée : ne propose jamais de l'arracher ; "
           "pour une zone critique, propose une expertise (INSTM) puis une transplantation de boutures.")


def rediger(prompt: str, secours: str, max_tokens: int = 350) -> dict:
    """Essaie Groq, puis Gemini, puis OpenRouter ; sinon renvoie le texte de secours (modèle fixe)."""
    essais = []
    fournisseurs = [
        ("groq", os.getenv("GROQ_API_KEY"), lambda k: _openai_compat("https://api.groq.com/openai/v1", k,
                                                                      os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile"), SYSTEME, prompt, max_tokens)),
        ("gemini", os.getenv("GEMINI_API_KEY"), lambda k: _gemini(k, os.getenv("GEMINI_MODEL", "gemini-flash-latest"), SYSTEME, prompt, max_tokens)),
        ("openrouter", os.getenv("OPENROUTER_API_KEY"), lambda k: _openai_compat("https://openrouter.ai/api/v1", k,
                                                                                  os.getenv("OPENROUTER_MODEL", "meta-llama/llama-3.3-70b-instruct:free"), SYSTEME, prompt, max_tokens)),
    ]
    for nom, key, call in fournisseurs:
        if not key:
            continue
        try:
            txt = call(key)
            if txt:
                return {"texte": txt, "source": nom, "essais": essais}
        except urllib.error.HTTPError as e:  # clé refusée (401), modèle retiré (400/404), quota (429)…
            try:
                detail = e.read().decode("utf-8", "replace")[:160]
            except Exception:
                detail = ""
            essais.append(f"{nom}: HTTP {e.code} {detail}")
        except Exception as e:  # réseau…
            essais.append(f"{nom}: {type(e).__name__} {str(e)[:120]}")
    return {"texte": secours, "source": "modele_de_secours", "essais": essais}


@router.post("/ia/rediger")
def ia_rediger(body: dict):
    if not body.get("prompt"):
        raise HTTPException(422, "prompt obligatoire")
    r = rediger(body["prompt"], body.get("secours") or "Analyse automatique indisponible : voir les données brutes.",
                int(body.get("max_tokens", 350)))
    if body.get("agent"):
        log(body["agent"], r["texte"], "ia", {"source": r["source"]})
    return r


# ------------------------------------------------------------------ Telegram
DESTINATAIRES = ["equipe", "usine", "autorites", "bateaux", "instm", "drone"]


def notifier(destinataire: str, texte: str, agent: str = "Alertes") -> dict:
    token = os.getenv("TELEGRAM_BOT_TOKEN")
    chat = os.getenv(f"TG_{destinataire.upper()}") or os.getenv("TG_EQUIPE")
    entete = {"usine": "🏭 Usine GCT", "autorites": "🏛️ Autorités", "bateaux": "🚤 Bateaux", "instm": "🔬 INSTM",
              "drone": "🤖 Drone", "equipe": "👥 Équipe"}.get(destinataire, destinataire)
    if not token or not chat:
        log(agent, f"[Telegram simulé → {entete}] {texte}", "notification", {"destinataire": destinataire, "envoye": False})
        return {"envoye": False, "raison": "TELEGRAM_BOT_TOKEN ou chat_id absent : message seulement journalisé"}
    try:
        _http_json(f"https://api.telegram.org/bot{token}/sendMessage",
                   {"chat_id": chat, "text": f"PosidoniaGuard · {entete}\n\n{texte}", "disable_web_page_preview": True})
        log(agent, f"[Telegram → {entete}] {texte}", "notification", {"destinataire": destinataire, "envoye": True})
        return {"envoye": True}
    except Exception as e:
        log(agent, f"[Telegram en échec → {entete}] {texte}", "erreur", {"erreur": str(e)})
        return {"envoye": False, "raison": str(e)}


@router.post("/notifier")
def notifier_route(body: dict):
    d = body.get("destinataire", "equipe")
    if d not in DESTINATAIRES:
        raise HTTPException(422, f"destinataire inconnu, choisir parmi {DESTINATAIRES}")
    if not body.get("texte"):
        raise HTTPException(422, "texte obligatoire")
    return notifier(d, body["texte"], body.get("agent", "Alertes"))


# ------------------------------------------------------------------ missions
@router.get("/missions")
def missions(limite: int = 20):
    return [dict(r, points=json.loads(r["points"])) for r in _rows("SELECT * FROM missions ORDER BY id DESC LIMIT ?", (limite,))]


@router.get("/missions/active")
def mission_active():
    r = _rows("SELECT * FROM missions WHERE statut IN ('planifiee','en_cours') ORDER BY id LIMIT 1")
    return dict(r[0], points=json.loads(r[0]["points"])) if r else None


@router.post("/missions")
def mission_add(body: dict):
    pts = body.get("points") or []
    if not pts:
        raise HTTPException(422, "points obligatoires : [{lat, lon, zone_id?, nom?, action?}]")
    t = now()
    cur = STORE.db.execute("INSERT INTO missions(t,type,statut,raison,points,maj) VALUES(?,?,?,?,?,?)",
                           (t, body.get("type", "exploration"), "planifiee", body.get("raison", ""), json.dumps(pts, ensure_ascii=False), t))
    STORE.db.commit()
    log("Mission", f"Mission {cur.lastrowid} ({body.get('type', 'exploration')}) : {len(pts)} point(s). {body.get('raison', '')}".strip(),
        "decision", {"mission_id": cur.lastrowid})
    return dict(_rows("SELECT * FROM missions WHERE id=?", (cur.lastrowid,))[0], points=pts)


@router.post("/missions/{mid}/statut")
def mission_statut(mid: int, body: dict):
    STORE.db.execute("UPDATE missions SET statut=?, maj=? WHERE id=?", (body.get("statut", "terminee"), now(), mid))
    STORE.db.commit()
    r = _rows("SELECT * FROM missions WHERE id=?", (mid,))
    if not r:
        raise HTTPException(404, "mission inconnue")
    log("Mission", f"Mission {mid} : {body.get('statut', 'terminee')}.")
    return dict(r[0], points=json.loads(r[0]["points"]))


# ------------------------------------------------------------------ bateaux
@router.get("/bateaux")
def bateaux():
    return [dict(b, cible=json.loads(b["cible"]) if b["cible"] else None) for b in _rows("SELECT * FROM bateaux ORDER BY id")]


@router.post("/bateaux/{bid}")
def bateau_maj(bid: str, body: dict):
    if not _rows("SELECT 1 FROM bateaux WHERE id=?", (bid,)):
        raise HTTPException(404, "bateau inconnu")
    cible = body.get("cible")
    STORE.db.execute("UPDATE bateaux SET statut=?, cible=COALESCE(?,cible), lat=COALESCE(?,lat), lon=COALESCE(?,lon), maj=? WHERE id=?",
                     (body.get("statut", "en_route"), json.dumps(cible, ensure_ascii=False) if cible else None,
                      body.get("lat"), body.get("lon"), now(), bid))
    if body.get("statut") == "au_port":
        STORE.db.execute("UPDATE bateaux SET cible=NULL WHERE id=?", (bid,))
    STORE.db.commit()
    return next(b for b in bateaux() if b["id"] == bid)


# ------------------------------------------------------------------ satellite (niveau 1)
EVALSCRIPT = """//VERSION=3
function setup(){return{input:[{bands:["B04","SCL","dataMask"]}],output:[{id:"red",bands:1,sampleType:"FLOAT32"},{id:"dataMask",bands:1}]}}
function evaluatePixel(s){var eau=(s.SCL==6)?1:0;return{red:[s.B04],dataMask:[s.dataMask*eau]}}"""


def _bbox(lat, lon, demi_m):
    import math
    dlat = demi_m / 111320.0
    dlon = demi_m / (111320.0 * math.cos(math.radians(lat)))
    return [lon - dlon, lat - dlat, lon + dlon, lat + dlat]


def _cdse_red(token, bbox, jours):
    fin = datetime.now(timezone.utc)
    debut = fin - timedelta(days=jours)
    body = {"input": {"bounds": {"bbox": bbox, "properties": {"crs": "http://www.opengis.net/def/crs/OGC/1.3/CRS84"}},
                      "data": [{"type": "sentinel-2-l2a", "dataFilter": {"maxCloudCoverage": 40}}]},
            "aggregation": {"timeRange": {"from": debut.isoformat(timespec="seconds").replace("+00:00", "Z"),
                                          "to": fin.isoformat(timespec="seconds").replace("+00:00", "Z")},
                            "aggregationInterval": {"of": f"P{jours}D"}, "evalscript": EVALSCRIPT,
                            "resx": 20, "resy": 20},
            "calculations": {"default": {}}}
    r = _http_json("https://sh.dataspace.copernicus.eu/api/v1/statistics", body, {"Authorization": f"Bearer {token}"}, timeout=40)
    vals = [d["outputs"]["red"]["bands"]["B0"]["stats"]["mean"] for d in r.get("data", [])
            if d["outputs"]["red"]["bands"]["B0"]["stats"].get("sampleCount", 0) > d["outputs"]["red"]["bands"]["B0"]["stats"].get("noDataCount", 0)]
    return vals[-1] if vals else None


@router.get("/satellite/turbidite")
def satellite(lat: float = 33.9300, lon: float = 10.1120, jours: int = 10):
    """Reflectance rouge (B04, proxy de turbidité) près de l'émissaire, comparée à une zone de référence au large.
    rapport > 1,5 : eau anormalement chargée → suspicion de panache. Mode démo si PG_SAT_DEMO=1 ou sans identifiants."""
    seuil = float(os.getenv("PG_SAT_SEUIL", "1.5"))
    if os.getenv("PG_SAT_DEMO") == "1" or not (os.getenv("CDSE_CLIENT_ID") and os.getenv("CDSE_CLIENT_SECRET")):
        rapport = float(os.getenv("PG_SAT_DEMO_RAPPORT", "2.1"))
        return {"disponible": True, "mode": "demo", "lat": lat, "lon": lon, "rapport": rapport, "seuil": seuil,
                "suspicion": rapport > seuil, "source": "simulation (identifiants Copernicus absents ou PG_SAT_DEMO=1)"}
    try:
        tok = _http_json("https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token",
                         {"grant_type": "client_credentials", "client_id": os.getenv("CDSE_CLIENT_ID"),
                          "client_secret": os.getenv("CDSE_CLIENT_SECRET")}, form=True)["access_token"]
        pres = _cdse_red(tok, _bbox(lat, lon, 600), jours)
        ref = _cdse_red(tok, _bbox(lat + 0.02, lon + 0.08, 600), jours)   # eau du large, loin de l'émissaire
    except Exception as e:
        return {"disponible": False, "erreur": f"{type(e).__name__}: {e}"}
    if pres is None or ref is None or ref <= 0:
        return {"disponible": False, "erreur": "pas d'image claire sur la période (nuages)"}
    rapport = pres / ref
    return {"disponible": True, "mode": "sentinel-2", "lat": lat, "lon": lon, "rouge_emissaire": pres, "rouge_reference": ref,
            "rapport": round(rapport, 2), "seuil": seuil, "suspicion": rapport > seuil}


# ------------------------------------------------------------------ bouée ESP32 (niveau 3)
@router.post("/bouee")
def bouee(body: dict):
    for k in ("lat", "lon"):
        if k not in body:
            raise HTTPException(422, f"champ manquant : {k}")
    ph, ntu = body.get("ph"), body.get("turbidite_ntu")
    STORE.db.execute("INSERT INTO bouee(t,bouee,lat,lon,ph,turbidite_ntu,temperature) VALUES(?,?,?,?,?,?,?)",
                     (now(), body.get("bouee", "ESP32-1"), body["lat"], body["lon"], ph, ntu, body.get("temperature")))
    STORE.db.commit()
    # Le phosphogypse est acide (pH 2–3) et chargé en particules : pH bas ou eau très trouble = suspicion.
    suspicion = (ph is not None and ph < float(os.getenv("PG_BOUEE_PH_MIN", "7.6"))) or \
                (ntu is not None and ntu > float(os.getenv("PG_BOUEE_NTU_MAX", "25")))
    return {"suspicion": suspicion, "ph": ph, "turbidite_ntu": ntu}


# ------------------------------------------------------------------ expériences (P6)
@router.get("/experiences")
def experiences(campagne: str | None = None):
    q, a = "SELECT * FROM experiences", ()
    if campagne:
        q, a = q + " WHERE campagne=?", (campagne,)
    return [dict(r, metriques=json.loads(r["metriques"] or "{}")) for r in _rows(q + " ORDER BY id", a)]


@router.post("/experiences")
def experience_add(body: dict):
    cur = STORE.db.execute("INSERT INTO experiences(t,campagne,config,seed,metriques,statut) VALUES(?,?,?,?,?,?)",
                           (now(), body.get("campagne", "defaut"), body.get("config", "?"), body.get("seed"),
                            json.dumps(body.get("metriques", {})), body.get("statut", "ok")))
    STORE.db.commit()
    return {"id": cur.lastrowid}


# ------------------------------------------------------------------ appel des agents n8n
def declencher(webhook: str, payload: dict):
    """Envoie un évènement à un workflow n8n (PG_N8N_URL=http://localhost:5678/webhook), sans bloquer l'API."""
    base = os.getenv("PG_N8N_URL")
    if not base:
        return

    def run():
        try:
            _http_json(f"{base.rstrip('/')}/{webhook}", payload, timeout=10)
        except Exception as e:
            try:
                log("API", f"n8n injoignable ({webhook}) : {type(e).__name__}", "erreur")
            except Exception:
                pass
    threading.Thread(target=run, daemon=True).start()


@router.get("/experiences/synthese")
def experiences_synthese(campagne: str | None = None):
    """Moyenne ± écart-type par configuration (3 à 5 graines), pour le tableau du rapport."""
    import statistics as st
    par = {}
    for e in experiences(campagne):
        if e["statut"] == "ok":
            par.setdefault(e["config"], []).append(e)
    out = []
    for cfg, runs in par.items():
        ligne = {"config": cfg, "n_graines": len(runs), "graines": sorted(r["seed"] for r in runs)}
        for m in ("precision", "rappel", "map50", "map50_95"):
            v = [r["metriques"][m] for r in runs if m in r["metriques"]]
            if v:
                ligne[m] = round(st.mean(v), 4)
                ligne[m + "_ecart_type"] = round(st.stdev(v), 4) if len(v) > 1 else 0.0
        out.append(ligne)
    return sorted(out, key=lambda l: -l.get("map50_95", 0))


# ------------------------------------------------------------------ images satellite (Sentinel-2, Copernicus)
EVAL_RGB = """//VERSION=3
function setup(){return{input:["B02","B03","B04"],output:{bands:3}}}
function evaluatePixel(s){return [2.8*s.B04,2.8*s.B03,2.8*s.B02]}"""
# Turbidité : réflectance rouge (B04) sur l'eau seulement, en fausses couleurs (bleu = eau claire, jaune/blanc = eau chargée)
EVAL_TURB = """//VERSION=3
function setup(){return{input:["B02","B03","B04","SCL"],output:{bands:3}}}
function evaluatePixel(s){
  if(s.SCL!=6){return [0.35*2.5*s.B04,0.35*2.5*s.B03,0.35*2.5*s.B02]}
  var t=Math.min(1,Math.max(0,(s.B04-0.01)/0.07));
  return t<0.5?[0,0.25+t,0.6+0.4*t]:[1.6*(t-0.5)+0.2,1,1-1.6*(t-0.5)]}"""


def _cdse_token():
    return _http_json("https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token",
                      {"grant_type": "client_credentials", "client_id": os.getenv("CDSE_CLIENT_ID"),
                       "client_secret": os.getenv("CDSE_CLIENT_SECRET")}, form=True)["access_token"]


@router.get("/satellite/info")
def satellite_info():
    reel = bool(os.getenv("CDSE_CLIENT_ID") and os.getenv("CDSE_CLIENT_SECRET")) and os.getenv("PG_SAT_DEMO") != "1"
    return {"mode": "sentinel-2" if reel else "demo",
            "explication": "Images Sentinel-2 L2A récentes (Copernicus)" if reel else
            "Pas d'identifiants Copernicus (ou PG_SAT_DEMO=1) : la plateforme montre l'image satellite de fond (Esri) et un panache simulé."}


@router.get("/satellite/image")
def satellite_image(couche: str = "rgb", lat: float = 33.93, lon: float = 10.112, km: float = 6.0, jours: int = 20):
    """PNG Sentinel-2 (couleurs vraies ou turbidité) autour d'un point. 404 en mode démo (la plateforme se replie sur Esri)."""
    from fastapi.responses import Response
    if not satellite_info()["mode"] == "sentinel-2":
        raise HTTPException(404, "mode démo : pas d'identifiants Copernicus")
    fin = datetime.now(timezone.utc)
    debut = fin - timedelta(days=jours)
    corps = {"input": {"bounds": {"bbox": _bbox(lat, lon, km * 500), "properties": {"crs": "http://www.opengis.net/def/crs/OGC/1.3/CRS84"}},
                       "data": [{"type": "sentinel-2-l2a", "dataFilter": {"timeRange": {
                           "from": debut.isoformat(timespec="seconds").replace("+00:00", "Z"),
                           "to": fin.isoformat(timespec="seconds").replace("+00:00", "Z")},
                           "mosaickingOrder": "leastCC", "maxCloudCoverage": 50}}]},
             "output": {"width": 640, "height": 640, "responses": [{"identifier": "default", "format": {"type": "image/png"}}]},
             "evalscript": EVAL_TURB if couche == "turbidite" else EVAL_RGB}
    try:
        req = urllib.request.Request("https://sh.dataspace.copernicus.eu/api/v1/process", data=json.dumps(corps).encode(),
                                     headers={"Authorization": f"Bearer {_cdse_token()}", "Content-Type": "application/json",
                                              "Accept": "image/png"}, method="POST")
        with urllib.request.urlopen(req, timeout=60) as r:
            return Response(r.read(), media_type="image/png")
    except Exception as e:
        raise HTTPException(502, f"Copernicus injoignable : {type(e).__name__}: {e}")
