"""Exécuteur d'expériences (P6 du cahier des charges), appelé par l'agent n8n « Expériences ».

    uvicorn pg_experiences.runner:app --port 8200          (sur la machine qui entraîne le YOLO)

  GET  /configs                       configurations autorisées (pg_experiences/experiences.json)
  POST /lancer {config, seed}         lance UN entraînement, attend la fin, renvoie les métriques
  POST /lancer {config, seed, demo:true}   même chose en simulation (quelques secondes) pour tester le workflow

Sécurité : n8n n'envoie qu'un NOM de configuration et une graine entière ; la commande vient du fichier.
"""
from __future__ import annotations

import csv
import hashlib
import json
import os
import shlex
import subprocess
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException

CONF = Path(os.getenv("PG_EXPERIENCES", Path(__file__).with_name("experiences.json")))
app = FastAPI(title="PosidoniaGuard · expériences (P6)")


def conf() -> dict:
    return json.loads(CONF.read_text(encoding="utf-8"))


def lire_resultats(path: Path) -> dict:
    """Meilleure époque d'un results.csv Ultralytics (selon mAP50-95)."""
    with open(path, newline="") as f:
        rows = [{k.strip(): v.strip() for k, v in r.items()} for r in csv.DictReader(f)]
    if not rows:
        raise ValueError("results.csv vide")
    key = "metrics/mAP50-95(B)"
    best = max(rows, key=lambda r: float(r.get(key, 0) or 0))
    out = {"epoque": int(float(best.get("epoch", len(rows)))), "epoques_total": len(rows)}
    for nom, col in [("precision", "metrics/precision(B)"), ("rappel", "metrics/recall(B)"),
                     ("map50", "metrics/mAP50(B)"), ("map50_95", "metrics/mAP50-95(B)")]:
        if col in best:
            out[nom] = round(float(best[col]), 4)
    return out


def simuler(config: str, seed: int) -> dict:
    """Métriques plausibles et reproductibles (même config + même graine = mêmes valeurs)."""
    h = int(hashlib.sha256(f"{config}:{seed}".encode()).hexdigest(), 16)
    base = {"yolo11n_baseline": 0.62, "yolo11s_baseline": 0.66, "rtdetr_l_baseline": 0.64,
            "yolo11n_sans_augmentation": 0.58}.get(config, 0.6)
    bruit = ((h % 1000) / 1000 - 0.5) * 0.03
    m = base + bruit
    return {"precision": round(m + 0.12, 4), "rappel": round(m + 0.05, 4), "map50": round(m + 0.1, 4),
            "map50_95": round(m - 0.18, 4), "epoque": 42 + h % 8, "epoques_total": 50, "simulation": True}


@app.get("/configs")
def configs():
    c = conf()
    return {k: v.get("description", "") for k, v in c["configs"].items()}


@app.post("/lancer")
def lancer(body: dict):
    c = conf()
    nom = body.get("config")
    if nom not in c["configs"]:
        raise HTTPException(422, f"configuration inconnue : {nom}. Choix : {list(c['configs'])}")
    try:
        seed = int(body.get("seed", 0))
    except (TypeError, ValueError):
        raise HTTPException(422, "seed doit être un entier")
    t0 = time.time()
    if body.get("demo") or os.getenv("PG_EXPERIENCES_DEMO") == "1":
        time.sleep(float(os.getenv("PG_EXPERIENCES_DEMO_S", "1")))
        return {"config": nom, "seed": seed, "statut": "ok", "duree_s": round(time.time() - t0, 1), "metriques": simuler(nom, seed)}
    v = dict(c.get("parametres", {}), seed=seed, nom=nom)
    cmd = c["configs"][nom]["commande"].format(**v)
    res = Path(c["configs"][nom]["resultats"].format(**v))
    p = subprocess.run(shlex.split(cmd, posix=os.name != "nt"), capture_output=True, text=True,
                       timeout=int(os.getenv("PG_EXPERIENCES_TIMEOUT_S", "14400")))
    if p.returncode != 0 or not res.exists():
        return {"config": nom, "seed": seed, "statut": "echec", "duree_s": round(time.time() - t0, 1),
                "erreur": (p.stderr or p.stdout)[-1500:]}
    return {"config": nom, "seed": seed, "statut": "ok", "duree_s": round(time.time() - t0, 1),
            "metriques": lire_resultats(res), "dossier": str(res.parent)}
