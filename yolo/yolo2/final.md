| Modèle | Param. (M) | GFLOPs | Exactitude | Précision infecté | Rappel infecté | F1 infecté | Latence p50 CPU (ms) |
|---|---|---|---|---|---|---|---|
| yolo26n-cls | 2.81 | 0.296 | 0.760 ± 0.020 | 0.438 ± 0.035 | 0.500 ± 0.000 | 0.466 ± 0.020 | 6.1 |
| yolo11n-cls | 2.81 | 0.296 | 0.767 ± 0.034 | 0.457 ± 0.123 | 0.315 ± 0.052 | 0.363 ± 0.043 | 6.2 |

Répartition des découpes : {'train': {'sain': 244, 'infecte': 202}, 'val': {'sain': 61, 'infecte': 25}, 'test': {'sain': 68, 'infecte': 18}}
