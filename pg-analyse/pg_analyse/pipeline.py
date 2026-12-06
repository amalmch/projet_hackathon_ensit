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
        chemin = os.getenv("PG_SEVERITY_MODEL")
        if not chemin:                                      # modèle livré avec le dépôt : utilisé par défaut
            defaut = Path(__file__).resolve().parent.parent / "models" / "gravite"
            chemin = str(defaut) if (defaut / "config.json").exists() else None
        if chemin and chemin.lower() in ("couleur", "aucun", "0"):
            chemin = None
        _severity = SeverityTransformer(chemin)
    return _severity


def get_runner(model_path: str | None) -> YoloRunner | None:
    global _runner
    if model_path and _runner is None:
        _runner = YoloRunner(model_path)
    return _runner


def detect(rgb: np.ndarray, detections_json=None, model_path: str | None = None) -> list[Detection]:
    if detections_json is not None:
        dets = from_json(detections_json, rgb.shape[1], rgb.shape[0])
    else:
        runner = get_runner(model_path)
        if runner is None:
            raise RuntimeError("Aucune détection fournie et aucun modèle configuré (PG_MODEL=chemin/vers/best.pt).")
        dets = runner(rgb)
    # YOLO 2 : sain / infecté, seulement pour les herbes dont l'état n'est pas déjà donné (ex. par le téléphone)
    if os.getenv("PG_MODEL_ETAT") and any(d.etat is None for d in dets):
        sans = [d for d in dets if d.etat is None]
        etats_yolo2(rgb, sans)
    return dets


_yolo2 = None


def etats_yolo2(rgb: np.ndarray, dets: list[Detection]) -> list[Detection]:
    """YOLO 2. Classifieur (yolo11n-cls / yolo26n-cls) : classe chaque découpe du YOLO 1 en sain / infecté.
    Détecteur (ancien format) : associe l'état de la boîte qui recouvre le mieux."""
    global _yolo2, _runner_etat
    from ultralytics import YOLO
    _yolo2 = _yolo2 or YOLO(os.getenv("PG_MODEL_ETAT"))
    if getattr(_yolo2, "task", "") != "classify":
        _runner_etat = _runner_etat or YoloRunner(os.getenv("PG_MODEL_ETAT"))
        return merge_states(dets, _runner_etat(rgb))
    h, w = rgb.shape[:2]
    for d in dets:
        x1, y1, x2, y2 = (int(round(v)) for v in d.box)
        x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
        if x2 - x1 < 8 or y2 - y1 < 8:
            continue
        r = _yolo2.predict(rgb[y1:y2, x1:x2][..., ::-1], imgsz=128, verbose=False)[0]
        d.etat = "infecte" if "infect" in r.names[int(r.probs.top1)] else "sain"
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
         f"fond nu {a['fond_nu']*100:.0f} %. Brunissement (indice couleur) {a['necrose']*100:.0f} %.")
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
