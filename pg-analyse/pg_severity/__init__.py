"""Transformer de gravité de l'infection (SegFormer).

Chaîne :  YOLO 1 (espèce : posidonie / cymodocée)  +  YOLO 2 (état : sain / infecté)
          → pour chaque herbe INFECTÉE : découpe → SegFormer → masque {fond, tissu sain, tissu abîmé}
          → ratio = tissu abîmé / tissu total → niveau : très peu / moyennement infecté / infection critique
          (seuils 10 % et 40 %, calés sur le Wasting Index de Burdick et al., 1993).
"""
LABELS = {0: "fond", 1: "tissu_sain", 2: "tissu_abime"}
LEVELS = ["très peu infecté", "moyennement infecté", "infection critique"]

# Seuils du ratio tissu abîmé / tissu total :
#   < 10 % → très peu infecté · 10 à 40 % → moyennement infecté · ≥ 40 % → infection critique
# Calés sur les repères du Wasting Index (Burdick, Short & Wolf, 1993, MEPS 94) : 0, 1, 10, 20, 40, 80 %
# de surface de feuille nécrosée, et sur le seuil de 10 % courant dans les suivis récents.
# Ces échelles viennent de la zostère : à valider avec des biologistes pour la posidonie et la cymodocée.
# On garde TOUJOURS le pourcentage exact à côté du niveau, comme le font les protocoles de suivi.
THRESHOLDS = {"posidonie": (0.10, 0.40), "cymodocee": (0.10, 0.40)}
MIN_INFECTED_RATIO = 0.02     # en dessous : le Transformer ne confirme pas l'infection


def level(ratio: float, species: str) -> str:
    lo, hi = THRESHOLDS.get(species, THRESHOLDS["posidonie"])
    return LEVELS[0] if ratio < lo else LEVELS[1] if ratio < hi else LEVELS[2]


def label(ratio: float, species: str) -> str:
    """Niveau + pourcentage exact, ex. « moyennement infecté · 23 % »."""
    return f"{level(ratio, species)} · {ratio * 100:.0f} %"
