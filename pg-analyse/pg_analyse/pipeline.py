"""La chaîne complète pour un passage du drone :
image (+ GPS) → détections YOLO → analyse → rattachement à une zone → comparaison avec le
passage précédent → alertes → enregistrement. Utilisée par l'API, la ligne de commande et n8n."""
from __future__ import annotations

import os
import uuid
from pathlib import Path

import numpy as np
from PIL import Image

from . import config as C
from .detections import Detection, YoloRunner, from_json, merge_states
from .env import sea_surface_temperature
from .rules import alerts_for, compare
from .store import Store, now
from .vision import analyse_image, annotate

_runner: YoloRunner | None = None
_runner_etat: YoloRunner | None = None
_severity = None


def get_severity():
    """Transformer de gravité (PG_SEVERITY_MODEL=models/severity), sinon repli par couleur."""
    global _severity
    if _severity is None:
        from pg_severity.infer import SeverityTransformer
        _severity = SeverityTransformer(os.getenv("PG_SEVERITY_MODEL") or None)
    return _severity


def get_runner(model_path: str | None) -> YoloRunner | None:
    global _runner
    if model_path and _runner is None:
        _runner = YoloRunner(model_path)
    return _runner


def detect(rgb: np.ndarray, detections_json=None, model_path: str | None = None) -> list[Detection]:
    if detections_json is not None:
        return from_json(detections_json, rgb.shape[1], rgb.shape[0])
    runner = get_runner(model_path)
    if runner is None:
        raise RuntimeError("Aucune détection fournie et aucun modèle configuré (PG_MODEL=chemin/vers/best.pt).")
    dets = runner(rgb)
    global _runner_etat
    if os.getenv("PG_MODEL_ETAT"):               # YOLO 2 : sain / infecté
        _runner_etat = _runner_etat or YoloRunner(os.getenv("PG_MODEL_ETAT"))
        dets = merge_states(dets, _runner_etat(rgb))
    return dets


def infection(rgb: np.ndarray, dets: list[Detection]) -> tuple[dict | None, list]:
    """Passe les herbes infectées (selon le YOLO 2) dans le Transformer de gravité."""
    if not any(d.etat for d in dets):
        return None, []
    res = get_severity()(rgb, [dict(classe=d.cls, etat=d.etat, conf=d.conf, box=list(d.box)) for d in dets])
    niveaux = {}
    for r in res:
        niveaux[r["niveau"]] = niveaux.get(r["niveau"], 0) + 1
    ordre = ["infection critique", "moyennement infecté", "très peu infecté", "infection non confirmée"]
    pire = next((n for n in ordre if n in niveaux), None)
    return {"methode": get_severity().mode, "n_saines": sum(1 for d in dets if d.etat == "sain"),
            "n_infectees": len(res), "niveaux": niveaux, "pire_niveau": pire,
            "details": [{k: v for k, v in r.items() if k != "_mask"} for r in res]}, res


def summary_fr(zone: dict, a: dict, comp: dict | None, sst: float | None) -> str:
    """Texte court et factuel ; l'agent n8n peut l'enrichir avec un LLM."""
    e = a["especes"]
    s = (f"Zone {zone['nom']} : posidonie {e['posidonie']['couverture']*100:.0f} %, cymodocée {e['cymodocee']['couverture']*100:.0f} %, "
         f"fond nu {a['fond_nu']*100:.0f} %. Nécrose {a['necrose']*100:.0f} % ({a['gravite'] or 'non mesurable'}).")
    if a["indice_sante"] is not None:
        s += f" Part de posidonie dans l'herbier : {a['indice_sante']*100:.0f} %."
    if comp:
        s += f" Évolution depuis le dernier passage : {comp['evolution_pct']:+.1f} % ({comp['tendance']})."
        if comp["recolonisation_cymodocee"]:
            s += " La cymodocée progresse sur le fond nu : début possible de recolonisation."
    if sst is not None:
        s += f" Eau à {sst:.1f} °C."
    if a.get("infection"):
        inf = a["infection"]
        s += (f" {inf['n_infectees']} herbe(s) infectée(s) analysée(s) par le Transformer : "
              + ", ".join(f"{v} {k}" for k, v in inf["niveaux"].items()) + "."
              + (" Détail : " + " ; ".join(d["affichage"] for d in inf.get("details", []) if d.get("affichage")) + "." if inf.get("details") else ""))
    if a["panache_probable"]:
        s += " Panache blanchâtre probable : rejet à confirmer."
    return s


def process(image: Image.Image, lat: float, lon: float, store: Store, zone_id: int | None = None,
            zone_name: str | None = None, detections_json=None, model_path: str | None = None,
            sst: float | None = None, fetch_sst: bool = True, rejet_proche: bool = False, t: str | None = None) -> dict:
    rgb = np.asarray(image.convert("RGB"))
    dets = detect(rgb, detections_json, model_path)
    a = analyse_image(rgb, dets)
    a["infection"], sev_raw = infection(rgb, dets)

    zone = store.zone(zone_id) if zone_id else store.nearest_zone(lat, lon)
    if zone is None:
        zid = store.add_zone(zone_name or f"Zone {lat:.4f}, {lon:.4f}", lat, lon)
        zone = store.zone(zid)
    prev = store.last_passage(zone["id"])
    comp = compare(prev["analyse"] if prev else None, a)
    if sst is None and fetch_sst:
        sst = sea_surface_temperature(lat, lon)

    Path(C.IMAGES_DIR).mkdir(parents=True, exist_ok=True)
    stem = uuid.uuid4().hex[:12]
    img_path, ann_path = f"{C.IMAGES_DIR}/{stem}.jpg", f"{C.IMAGES_DIR}/{stem}_annotee.jpg"
    Image.fromarray(rgb).save(img_path, quality=90)
    ann = annotate(rgb, dets, a)
    if sev_raw:
        from pg_severity.infer import overlay
        ann = overlay(ann, sev_raw)
    Image.fromarray(ann).save(ann_path, quality=90)

    pid = store.add_passage(zone["id"], lat, lon, img_path, ann_path, sst, a, comp, t=t)
    alerts = alerts_for(zone, a, comp, sst, rejet_proche)
    for al in alerts:
        al["t"] = t or now()
        al["id"] = store.add_alert(al)
    return {"passage_id": pid, "zone": zone, "lat": lat, "lon": lon, "temperature_eau": sst,
            "analyse": a, "comparaison": comp, "alertes": alerts,
            "image": img_path, "image_annotee": ann_path, "resume": summary_fr(zone, a, comp, sst)}
