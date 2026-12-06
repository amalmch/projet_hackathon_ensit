# YOLO 2 · herbe saine / infectée

Classifieur appliqué à chaque herbe trouvée par le YOLO 1 (découpe de la boîte). Seules les herbes « infectées »
passent ensuite par le Transformer de gravité, qui mesure le % de tissu abîmé.
Dans l'API : `PG_MODEL_ETAT=chemin/yolo2_etat_yolo26n.pt` (déjà pris en charge par `pg_analyse/pipeline.py`).

## Données

Aucun jeu public « herbier infecté » n'existe pour la posidonie et la cymodocée. Nous avons étiqueté à la main
640 découpes de mergeddata (page `etiquetage_yolo2.html`), en deux lots, par deux personnes différentes :

| | sain | infecté | incertain (exclu) |
|---|---|---|---|
| entraînement + validation | 305 | 126 | 69 |
| test (images jamais vues) | 68 | 18 | 54 |

Lot 1 : tirage stratifié (espèce × indice de couleur). Lot 2 : 200 découpes choisies par apprentissage actif
(les plus « probablement infectées » selon un premier modèle), 60 au hasard, 60 du test, 20 répétitions du lot 1.

**Pourquoi pas d'étiquettes automatiques par la couleur :** sur les 14 455 herbes de mergeddata, la part de pixels
bruns suit surtout la SOURCE de l'image (eau bleue → « saine », cymodocée olive sur sable → « infectée ») et non la maladie.

## Résultats (test, 3 graines, seuil choisi sur la validation)

| Modèle | Param. (M) | GFLOPs @192 | Exactitude | Précision infecté | Rappel infecté | F1 infecté | Latence p50 CPU (ms) |
|---|---|---|---|---|---|---|---|
| YOLO26n-cls (famille 2) | 2.81 | 0.30 | 0.760 ± 0.020 | 0.438 ± 0.035 | 0.500 ± 0.000 | **0.466 ± 0.020** | 6.1 |
| YOLO11n-cls (famille 1) | 2.81 | 0.30 | 0.767 ± 0.034 | 0.457 ± 0.123 | 0.315 ± 0.052 | 0.363 ± 0.043 | 6.2 |

Autres essais (même test) : backbones YOLO11 n/s/m et YOLO26 n/s figés + régression logistique, avec ou sans
indices de couleur : F1 entre 0,4 et 0,6 ; résolution 224 + sur-échantillonnage : 0,53–0,55.

## Limite principale : l'accord entre annotateurs

Sur les 20 découpes étiquetées deux fois (une personne différente à chaque lot) : 13 paires sans « incertain »,
**8/13 d'accord (62 %), kappa de Cohen ≈ 0,03**, et 7 découpes passées d'une étiquette nette à « incertain ».
Deux humains ne s'accordent donc presque pas sur « infecté » à partir de ces photos : le modèle (exactitude 0,76)
ne peut pas dépasser la qualité de ses étiquettes. Tous les modèles essayés plafonnent au même niveau (F1 ≈ 0,5),
ce qui confirme que la limite vient des étiquettes et non de l'architecture.

**Conclusion / suite :** faire étiqueter un lot par des biologistes (INSTM), avec une définition écrite de
« infecté » (nécrose, lésions, feuilles noircies), à plus forte résolution. En attendant, la gravité mesurée par le
Transformer (% de tissu abîmé, seuils 10 % / 40 %) reste l'indicateur principal ; le YOLO 2 sert de pré-tri.

Reproduire : `python entrainer_yolo2.py --etiquettes etiquettes_total.json --echantillon echantillon_total.json --epoques 30 --imgsz 192 --sur 2 --graines 0 1 2 --modeles yolo26n-cls.pt yolo11n-cls.pt --sortie final`
