"""Réglages du module d'analyse. Les seuils marqués « À CALIBRER » doivent être ajustés
sur quelques images réelles de mergeddata (voir README, section Calibration)."""

# Classes du modèle YOLO (ordre de data.yaml de mergeddata)
CLASSES = {0: "posidonie", 1: "cymodocee"}
COLORS = {"posidonie": (47, 174, 108), "cymodocee": (79, 209, 232)}  # RGB pour les images annotées

# Nécrose (couleurs en HSV OpenCV : H 0-179, S 0-255, V 0-255)  ·  À CALIBRER
HSV_GREEN = ((28, 40, 35), (95, 255, 255))      # feuille vivante (vert à vert-olive)
HSV_BROWN = ((5, 60, 35), (27, 255, 220))       # feuille brunie / nécrosée
DARK_V_MAX = 40                                  # tissu noirci (V très faible)
WHITE_BALANCE = False   # correction gray-world bornée ; désactivée par défaut : sur une image dominée par l'eau,
                        # une correction complète fait virer les feuilles vert clair au jaune-brun (fausse nécrose)

# Gravité de la nécrose = tissu abîmé / tissu total (même définition que EeLISA)
SEVERITY = [(0.10, "très peu"), (0.40, "moyen"), (1.01, "beaucoup")]   # mêmes seuils que le Transformer

# Panache de rejet (phosphogypse) vu par le drone : eau blanchâtre et trouble  ·  À CALIBRER
PLUME_S_MAX = 45
PLUME_V_MIN = 165
PLUME_TEXTURE_MAX = 6.0     # le sable clair est texturé (laplacien > 10), un panache est lisse (< 3)
PLUME_RATIO_ALERT = 0.25

# Comparaison entre deux passages (check-up 30 jours)
TREND_THRESHOLD = 0.05          # 5 points de variation = changement significatif
CHECKUP_DAYS = 30

# Température (stress thermique de la posidonie)  ·  seuil à valider avec des biologistes
SST_STRESS_C = 28.0

# Zones
ZONE_RADIUS_M = 60              # une image prise à moins de 60 m d'une zone connue lui est rattachée
DB_PATH = "data/posidoniaguard.sqlite"
IMAGES_DIR = "data/images"
