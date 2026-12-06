"""Comparaison entre deux passages (check-up 30 jours) et règles d'alerte.

Types d'alerte :
  rejet_detecte          panache de phosphogypse vu par le drone (ou signalé par satellite / bouée)
  zone_a_proteger        herbier sain ou peu atteint menacé par un rejet → bateaux à rideaux anti-turbidité
  zone_tres_infectee     nécrose « beaucoup » → expertise des biologistes (pas d'arrachage : espèce protégée)
  degradation            la zone se dégrade depuis le dernier passage
  stress_thermique       eau au-dessus du seuil de stress de la posidonie
  amelioration           la zone va mieux (ex. après pose d'un rideau) → l'alerte liée peut être close
"""
from __future__ import annotations

from . import config as C


def compare(prev: dict | None, cur: dict) -> dict | None:
    """Évolution entre le passage précédent et celui-ci, en points de pourcentage."""
    if not prev:
        return None
    p, c = prev, cur
    d_pos = c["especes"]["posidonie"]["couverture"] - p["especes"]["posidonie"]["couverture"]
    d_cym = c["especes"]["cymodocee"]["couverture"] - p["especes"]["cymodocee"]["couverture"]
    d_nec = c["necrose"] - p["necrose"]
    d_tot = c["couverture_totale"] - p["couverture_totale"]
    # Score d'évolution : plus de posidonie et moins de nécrose = mieux.
    # Une hausse de cymodocée sur fond nu (couverture totale en hausse) = début de recolonisation, pas une dégradation.
    score = d_pos - d_nec + 0.5 * max(0.0, d_cym if d_tot > 0 else 0.0)
    if score >= C.TREND_THRESHOLD:
        tendance = "amélioration"
    elif score <= -C.TREND_THRESHOLD:
        tendance = "dégradation"
    else:
        tendance = "stable"
    return {"delta_posidonie": round(d_pos, 4), "delta_cymodocee": round(d_cym, 4), "delta_necrose": round(d_nec, 4),
            "delta_couverture": round(d_tot, 4), "score_evolution": round(score, 4), "evolution_pct": round(score * 100, 1),
            "tendance": tendance,
            "recolonisation_cymodocee": d_cym > 0 and d_tot > 0}


def alerts_for(zone: dict, analysis: dict, comparison: dict | None, sst: float | None,
               rejet_proche: bool = False) -> list[dict]:
    """Règles d'alerte pour un passage. `rejet_proche` : un rejet est signalé près de la zone
    (par le satellite, la bouée ou un autre passage)."""
    lat, lon, zid = zone["lat"], zone["lon"], zone["id"]
    base = {"zone_id": zid, "lat": lat, "lon": lon}
    out = []
    grav = analysis.get("gravite")
    if analysis.get("panache_probable"):
        out.append(dict(base, type="rejet_detecte", gravite="haute",
                        message=f"Panache blanchâtre probable ({analysis['panache_ratio']*100:.0f} % de l'eau) près de la zone {zone['nom']}.",
                        action="Alerter l'usine et les autorités ; prélèvement d'eau pour analyse en laboratoire.",
                        details={"panache_ratio": analysis["panache_ratio"]}))
    pire = (analysis.get("infection") or {}).get("pire_niveau")
    if (analysis.get("panache_probable") or rejet_proche) and grav in (None, "très peu", "moyen") and pire != "infection critique" and analysis["couverture_totale"] > 0.05:
        out.append(dict(base, type="zone_a_proteger", gravite="haute",
                        message=f"Herbier {grav or 'sain'} menacé par un rejet : zone {zone['nom']}.",
                        action="Envoyer un bateau équipé d'un rideau anti-turbidité.",
                        details={"couverture": analysis["couverture_totale"], "necrose": analysis["necrose"]}))
    inf = analysis.get("infection") or {}
    if inf.get("pire_niveau") == "infection critique" or grav == "beaucoup":
        crit = comparison is not None and comparison["tendance"] == "dégradation"
        out.append(dict(base, type="zone_tres_infectee", gravite="critique" if crit else "haute",
                        message=(f"{inf['niveaux'].get('infection critique', 0)} herbe(s) en infection critique selon le Transformer" if inf.get("pire_niveau") == "infection critique"
                                 else f"Nécrose élevée ({analysis['necrose']*100:.0f} %)") + f" sur la zone {zone['nom']}" + (" et en aggravation." if crit else "."),
                        action="Expertise par des biologistes (INSTM). Si confirmé : transplantation de boutures saines. Ne pas arracher (espèce protégée).",
                        details={"necrose": analysis["necrose"], "infection": inf.get("niveaux")}))
    if comparison and comparison["tendance"] == "dégradation":
        out.append(dict(base, type="degradation", gravite="moyenne",
                        message=f"Zone {zone['nom']} : {comparison['evolution_pct']} % depuis le dernier passage.",
                        action="Rapprocher le prochain check-up ; rechercher une cause (rejet, chalutage, ancrage).",
                        details=comparison))
    if comparison and comparison["tendance"] == "amélioration":
        out.append(dict(base, type="amelioration", gravite="info",
                        message=f"Zone {zone['nom']} : +{comparison['evolution_pct']} % depuis le dernier passage.",
                        action="Les alertes de protection de cette zone peuvent être closes.", details=comparison))
    if sst is not None and sst >= C.SST_STRESS_C:
        out.append(dict(base, type="stress_thermique", gravite="moyenne",
                        message=f"Eau à {sst:.1f} °C sur la zone {zone['nom']} (seuil de stress {C.SST_STRESS_C:.0f} °C).",
                        action="Surveillance renforcée ; éviter toute intervention qui stresse l'herbier.", details={"sst": sst}))
    return out
