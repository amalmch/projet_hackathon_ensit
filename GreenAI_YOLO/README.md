# GreenAI · YOLO posidonie / cymodocée : entraînement, SAHI, quantification

Code testé de bout en bout sur le vrai mergeddata (4 488 / 494 / 413 images) et sur le modèle YOLO11s de Chaima.
À poser à côté du dossier `mergeddata.v8i.yolov11` (ou donner son chemin avec `--data`).

```
pip install -r requirements.txt
python tout_lancer.py --data "mergeddata.v8i.yolov11/data.yaml" --rapide          # vérifie que tout marche (~10 min)
python tout_lancer.py --data "mergeddata.v8i.yolov11/data.yaml"                   # GPU : yolo11s, 80 époques
python tout_lancer.py --data "..." --model yolo11n.pt --epochs 100 --seeds 0 1 2  # modèle téléphone, 3 graines (cahier)
```

| Script | Rôle |
|---|---|
| `1_entrainer.py` | Contrôle et corrige les étiquettes (polygones → boîtes, classes renommées `cymodocee` / `posidonie`), entraîne, évalue sur **test**, écrit les prédictions **COCO JSON** et exporte l'**ONNX**. |
| `2_evaluer_sahi.py` | Compare l'inférence normale et SAHI (tuiles 320 et 416) + une variante **SAHI hybride** adaptée aux herbiers. mAP COCO, latence p50/p95, planche d'exemples. |
| `3_quantifier.py` | ONNX FP32 / INT8 (ONNX Runtime) et TFLite (LiteRT) FP32 / INT8 pour le téléphone : mAP sur test, perte en points, taille, latence p50/p95. |
| `4_rapport.py` | Page HTML autonome avec tous les tableaux et images. |
| `tout_lancer.py` | Les quatre à la suite. |

## Ce qu'il faut savoir

- **SAHI n'est pas une quantification.** SAHI (Slicing Aided Hyper Inference) découpe l'image en tuiles pour mieux
  voir les **petits** objets. La quantification (INT8) compresse le modèle pour qu'il tourne vite sur le téléphone.
  Les deux sont mesurés ici, séparément.
- **Dans mergeddata, les objets sont grands** : boîte médiane = 10 % de l'image, 36 % des boîtes couvrent plus d'un quart
  de l'image, 9 % seulement font moins de 1 %. SAHI classique découpe ces grandes zones d'herbier en morceaux et le
  modèle prédit « une tuile entière = un herbier » : le mAP s'effondre. La variante hybride garde la prédiction normale
  et n'ajoute que les petites boîtes trouvées dans les tuiles.
- Les étiquettes de mergeddata sont des **polygones** : on pourrait entraîner un YOLO de **segmentation** (`yolo11n-seg.pt`)
  et calculer l'indice de couverture (P3) sur les masques plutôt que sur les boîtes.
- Les latences mesurées ici viennent d'un processeur de serveur (2 cœurs), pas du téléphone : refaire la mesure
  sur le téléphone pour le créneau embarqué.
