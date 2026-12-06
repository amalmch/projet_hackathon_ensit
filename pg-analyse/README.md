# PosidoniaGuard · module d'analyse

Ce module prend **la sortie du YOLO** (entraîné sur mergeddata sur l'autre machine) et produit tout ce dont la plateforme et les agents ont besoin :

- **couverture** de la posidonie et de la cymodocée, **fond nu**, **indice de santé** (part de posidonie dans l'herbier) ;
- **nécrose** et **gravité** (très peu / moyen / beaucoup), sans second modèle à entraîner ;
- **panache** de rejet probable (eau blanchâtre et trouble) ;
- **rattachement à une zone** mémorisée et **comparaison avec le passage précédent** (check-up 30 jours, % d'évolution) ;
- **alertes** : rejet détecté, zone à protéger (bateaux à rideaux), zone en infection critique, dégradation, amélioration, stress thermique ;
- **température de l'eau** (Open-Meteo Marine, gratuit, sans clé) ;
- **image annotée** et **résumé en français**.

Tout est testé de bout en bout : `python tests/test_pipeline.py` (images synthétiques).

## Le Transformer de gravité de l'infection (`pg_severity`)

```
YOLO 1 (espèce : posidonie / cymodocée) ─┐
                                          ├─► herbes « infectées » seulement ─► SegFormer-B0 (Transformer)
YOLO 2 (état : sain / infecté) ──────────┘     masque : fond / tissu sain / tissu abîmé
                                                → ratio = tissu abîmé / tissu total
                                                → très peu / moyennement infecté / infection critique (seuils 10 % / 40 %)
```

**Pourquoi un Transformer de segmentation plutôt qu'un classifieur à 3 classes :** aucun jeu de données public « herbier infecté » n'existe pour ces espèces, donc pas d'étiquettes de gravité. La segmentation, elle, peut apprendre de **pseudo-masques** fabriqués automatiquement sur les découpes de mergeddata. La gravité découle ensuite d'une mesure physique (la part de tissu abîmé), selon la même définition qu'EeLISA. Le résultat est explicable : on voit le tissu abîmé en rouge sur l'image.

**Seuils de gravité (part de tissu abîmé sur la feuille) :**

| Tissu abîmé | Niveau |
|---|---|
| moins de 10 % | très peu infecté |
| de 10 % à 40 % | moyennement infecté |
| 40 % et plus | infection critique |

Ils reprennent les repères du **Wasting Index** (Burdick, Short & Wolf, 1993, *Mar. Ecol. Prog. Ser.* 94) : 0, 1, 10, 20, 40 et 80 % de surface nécrosée, et le seuil de 10 % courant dans les suivis récents. Comme dans ces protocoles, le **pourcentage exact** est toujours donné à côté du niveau (champ `affichage`, ex. « moyennement infecté · 23 % »). Ces échelles viennent de la zostère : à valider avec des biologistes pour la posidonie et la cymodocée.

**SegFormer-B0** (≈ 3,7 M paramètres en version complète) est assez léger pour le téléphone (export ONNX).

```bash
# 1. découpes + pseudo-masques depuis mergeddata (option --etats : sorties du YOLO 2)
python -m pg_severity.pseudo_labels --images mergeddata/train/images --labels mergeddata/train/labels --out data/severity
# 2. entraînement (GPU conseillé ; encodeur pré-entraîné nvidia/mit-b0 téléchargé automatiquement)
python -m pg_severity.train --data data/severity --out models/severity --epochs 30 --seed 0
# 3. évaluation sur 50 à 100 découpes CORRIGÉES À LA MAIN (+ niveaux.csv donnés par un humain)
python -m pg_severity.evaluate --model models/severity --data data/severity_valide --niveaux niveaux.csv
# 4. export pour le téléphone
python -m pg_severity.export --model models/severity --out models/severity.onnx
# 5. dans l'API
PG_MODEL=best.pt PG_MODEL_ETAT=best_etat.pt PG_SEVERITY_MODEL=models/severity uvicorn pg_analyse.api:app --port 8100
```

Si les détections arrivent en JSON (depuis le téléphone ou l'autre machine), il suffit d'y ajouter `"etat": "infecte"` ou `"etat": "sain"` : seules les herbes infectées passent par le Transformer. Sans modèle entraîné, le module retombe sur les pseudo-masques par couleur (même format de sortie, `"methode": "repli couleur"`).

**Ce que la réponse de `/analyse` contient en plus :**
```json
"infection": {"methode": "transformer", "n_saines": 1, "n_infectees": 1, "niveaux": {"infection critique": 1},
              "pire_niveau": "infection critique",
              "details": [{"classe": "posidonie", "ratio_tissu_abime": 0.90, "niveau": "infection critique", "latence_ms": 12.4}]}
```
Une herbe en « infection critique » déclenche l'alerte **zone_tres_infectee** (expertise par les biologistes, puis transplantation ; jamais d'arrachage).

**À dire honnêtement au jury :** le Transformer apprend de pseudo-masques. Son mIoU contre ces pseudo-masques ne prouve pas qu'il voit la maladie. La vraie mesure est l'évaluation sur les découpes corrigées à la main (étape 3). Le YOLO 2 « sain / infecté » demande lui aussi des étiquettes : s'il n'en existe pas, envoyez toutes les herbes avec `"etat": "infecte"`, et le Transformer dira lui-même « infection non confirmée » sous 2 % de tissu abîmé.

## Installation et lancement

```bash
pip install -r requirements.txt
# sans modèle : les détections sont envoyées en JSON
uvicorn pg_analyse.api:app --host 0.0.0.0 --port 8100
# avec le modèle de l'équipe (.pt, .onnx ou .tflite)
PG_MODEL=chemin/vers/best.pt uvicorn pg_analyse.api:app --host 0.0.0.0 --port 8100
```

Documentation interactive : http://localhost:8100/docs

## Les routes

| Route | Rôle | Qui l'appelle |
|---|---|---|
| `POST /analyse` | Image + `lat` + `lon` (+ `zone_id`, `zone_nom`, `detections`, `temperature_eau`, `date`) → analyse complète | Plateforme (dépôt d'image), téléphone de Chaima, agent n8n « Analyse » |
| `GET /zones` | Zones mémorisées avec leur dernier état (couverture, nécrose, tendance, image) | Plateforme (carte), agent « Mémoire » |
| `POST /zones` | Ajouter une ancienne zone d'herbier (`nom`, `lat`, `lon`, `origine: historique`) | Agent « Mémoire » |
| `GET /zones/{id}/historique` | Tous les passages d'une zone | Fiche de la plateforme |
| `GET /checkups/a-faire` | Zones jamais visitées ou sans passage depuis 30 jours | Agent « Check-up » (déclencheur toutes les 24 h) |
| `GET /alertes?statut=ouverte` | Alertes | Plateforme, agent « Alertes » (Telegram) |
| `POST /alertes/{id}/statut` | Ex. `{"statut": "rideau_pose"}` puis `{"statut": "close"}` | Plateforme, bateaux |
| `POST /rejets` | Rejet signalé par le satellite ou une bouée (`lat`, `lon`, `source`) → alertes « zone à protéger » pour les herbiers sains ou peu atteints à moins de 2 km | Agent « Pollution » |
| `GET /images/{nom}` | Images originales et annotées | Plateforme |

### Format des détections (si le YOLO tourne ailleurs)

Le champ `detections` de `POST /analyse` accepte trois formats :

```json
[{"classe": "posidonie", "conf": 0.91, "box": [30, 320, 300, 625]}]
[{"cls": 0, "conf": 0.91, "xywhn": [0.26, 0.74, 0.42, 0.48]}]
[{"category_id": 0, "score": 0.91, "bbox": [30, 320, 270, 305]}]
```

Classes : `0 = posidonie`, `1 = cymodocee` (à vérifier dans le `data.yaml` de mergeddata, et corriger `CLASSES` dans `config.py` si l'ordre diffère). Avec un modèle **-seg**, les masques sont utilisés automatiquement : la couverture devient beaucoup plus précise qu'avec les boîtes.

### Réponse de `POST /analyse` (extrait)

```json
{"zone": {"id": 1, "nom": "Herbier Ghannouch Nord", "lat": 33.931, "lon": 10.132},
 "temperature_eau": 24.5,
 "analyse": {"couverture_totale": 0.305, "fond_nu": 0.695, "indice_sante": 0.659, "necrose": 0.19, "gravite": "moyen",
             "especes": {"posidonie": {"couverture": 0.20, "necrose": 0.27, "gravite": "moyen"}, "cymodocee": {"...": "..."}},
             "panache_ratio": 0.02, "panache_probable": false},
 "comparaison": {"evolution_pct": 19.2, "tendance": "amélioration", "recolonisation_cymodocee": false},
 "alertes": [{"type": "amelioration", "gravite": "info", "message": "...", "action": "..."}],
 "image_annotee": "data/images/xxxx_annotee.jpg",
 "resume": "Zone Herbier Ghannouch Nord : posidonie 20 %, cymodocée 10 %, ..."}
```

## Branchement avec les autres

- **Firas (YOLO sur l'autre machine)** : soit copier `best.pt` ici et lancer avec `PG_MODEL`, soit envoyer les détections en JSON.
- **Chaima (téléphone)** : le mode démo envoie l'image, la position GPS du téléphone et les détections calculées sur le téléphone à `POST /analyse`. Le téléphone fait l'inférence ; ce module fait l'analyse.
- **Amal (plateforme)** : la carte lit `GET /zones` (couleur selon la tendance, clic → `GET /zones/{id}/historique` et `GET /images/...`) ; le dépôt d'image appelle `POST /analyse` ; le panneau Alertes lit `GET /alertes`.
- **Agents n8n** (nœuds HTTP Request) :
  - **Mémoire** : `POST /zones` pour les anciennes zones d'herbier ;
  - **Check-up** : déclencheur programmé → `GET /checkups/a-faire` → mission du drone vers chaque zone ;
  - **Analyse** : `POST /analyse` → le champ `resume` part dans un LLM (Groq ou Gemini) pour une analyse rédigée ;
  - **Pollution** : `POST /rejets` quand le satellite ou une bouée signale un panache ;
  - **Alertes** : `GET /alertes?statut=ouverte` → Telegram (usine, bateaux, autorités).

## Agents IA (n8n)

Les 7 agents sont dans le dossier voisin `pg-agents` (voir son README). Côté API :

- copier `.env.example` en `.env` : clés LLM (Groq, Gemini, OpenRouter), Telegram, Copernicus, et `PG_N8N_URL` pour
  que l'API prévienne l'agent Analyse après chaque `POST /analyse` et l'agent Alertes après chaque `POST /rejets` ;
- routes ajoutées pour les agents (`pg_analyse/agents_api.py`) : `/ia/rediger`, `/notifier`, `/agents/journal`,
  `/missions`, `/missions/active`, `/bateaux`, `/satellite/turbidite`, `/bouee`, `/experiences`, `/experiences/synthese` ;
- exécuteur d'entraînements P6 : `uvicorn pg_experiences.runner:app --port 8200` (configurations dans `pg_experiences/experiences.json`).

## Le livrable « indice de couverture » (P3)

```bash
# prédit, avec le modèle
python -m pg_analyse.batch --images test/images --model best.pt --out couverture_test.csv
# vérité terrain, à partir des étiquettes YOLO, pour mesurer l'erreur de l'indice prédit
python -m pg_analyse.batch --images test/images --labels test/labels --out couverture_verite.csv
```

## Calibration (À FAIRE sur de vraies images)

Les seuils de couleur (`config.py`) ont été réglés sur des images synthétiques. Avant la démo :
1. prendre 10 à 20 images de mergeddata avec des feuilles saines, brunies et noircies ;
2. lancer l'analyse et regarder l'image annotée (la nécrose apparaît en rouge) ;
3. ajuster `HSV_GREEN`, `HSV_BROWN`, `DARK_V_MAX`, puis `PLUME_S_MAX` et `PLUME_V_MIN` pour le panache.

La correction de couleur gray-world est **désactivée par défaut** : sur une image dominée par l'eau bleue, une correction complète fait virer le vert clair de la cymodocée au jaune-brun et invente de la nécrose. On l'a constaté pendant les tests.

## Limites, à dire honnêtement au jury

- La **nécrose** est un indicateur de couleur, pas un diagnostic de maladie : à valider avec des biologistes (INSTM). Aucun jeu de données public d'herbier infecté n'existe pour ces espèces.
- Avec des **boîtes** seulement, la couverture est surestimée (la boîte contient aussi de l'eau) ; avec un modèle **-seg**, elle est précise.
- Le **panache** vu par la caméra n'est qu'un indice : la preuve vient du prélèvement d'eau et du laboratoire.
- **Zone en infection critique** → expertise et transplantation de boutures saines, **jamais d'arrachage** (la posidonie est une espèce protégée).
