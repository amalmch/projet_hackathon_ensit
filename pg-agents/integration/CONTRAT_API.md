# Contrat entre les briques de PosidoniaGuard

Qui appelle quoi. Adresses par défaut : API d'analyse `http://<PC>:8100`, n8n `http://<PC>:5678`.
Remplacer `<PC>` par l'adresse IP du PC sur le Wi-Fi (`ipconfig` sous Windows) quand le téléphone ou l'ESP32 appelle.

```
 Téléphone-drone (Chaima) ──POST /analyse──► API d'analyse (Firas) ──évènement──► n8n : 7 agents
        ▲  GET /missions/active                │  SQLite : zones, passages,       │  Mémoire, Mission, Analyse,
        └──────────────────────────────────────┤  alertes, missions, bateaux,     │  Pollution, Alertes,
 Bouée ESP32 (Chaima) ──POST webhook/pg-pollution───────────────────────────────►  │  Check-up, Expériences
 Plateforme (Amal) ◄──GET /zones /alertes /agents/journal /bateaux /missions──────┘  ──► Telegram (usine,
                   ──POST webhook/pg-mission, pg-memoire ─────────────────────────►      autorités, bateaux, INSTM)
```

## 1. Téléphone-drone (Chaima)

| Quand | Appel | Corps | Réponse utile |
|---|---|---|---|
| Au démarrage puis toutes les 30 s | `GET /missions/active` | — | `{id, type, points:[{nom, lat, lon, zone_id, action}]}` ou `null` |
| Départ de la mission | `POST /missions/{id}/statut` | `{"statut":"en_cours"}` | |
| À chaque point (après remontée en surface pour le GPS) | `POST /analyse` (multipart) | `image` (jpg), `lat`, `lon`, `zone_id` (si connu), `detections` (JSON des 2 YOLO, voir ci-dessous) | `{zone, analyse, comparaison, alertes, resume}` |
| Fin de mission | `POST /missions/{id}/statut` | `{"statut":"terminee"}` | |

Format `detections` (les deux YOLO tournent sur le téléphone) :

```json
[{"classe": "posidonie", "conf": 0.91, "box": [x1, y1, x2, y2], "etat": "infecte"},
 {"classe": "cymodocee", "conf": 0.84, "box": [x1, y1, x2, y2], "etat": "sain"}]
```

`box` en pixels de l'image envoyée ; `etat` = sortie du YOLO 2 (`sain` ou `infecte`). Le Transformer de gravité
tourne côté API sur les herbes `infecte` seulement. Sans `detections`, l'API utilise `PG_MODEL` si un modèle est configuré.

## 2. Bouée ESP32 (Chaima)

`POST http://<PC>:5678/webhook/pg-pollution`

```json
{"source":"bouee","bouee":"ESP32-1","lat":33.92,"lon":10.106,"ph":7.1,"turbidite_ntu":40,"temperature":21.5}
```

Croquis prêt : `integration/bouee_esp32/bouee_esp32.ino` (mode SIMULATION pour tester sans capteurs).

## 3. Plateforme (Amal)

Script prêt : `integration/plateforme.js` (fonctions `PG.zones()`, `PG.alertes()`, `PG.journal()`, `PG.planifierMission()`…).

| Besoin dans la page | Appel |
|---|---|
| Zones sur la carte et le jumeau 3D | `GET /zones` → `lat`, `lon`, `dernier_passage.{couverture, necrose, gravite, evolution_pct, tendance}` |
| Fiche de zone : historique, photos | `GET /zones/{id}/historique`, image : `GET /images/{nom de fichier}` |
| Panneau Alertes | `GET /alertes` ; clore : `POST /alertes/{id}/statut {"statut":"close"}` |
| Panneau Agents IA | `GET /agents/journal?limite=40` |
| Position et trajet du drone | `GET /missions/active` |
| Bateaux et rideaux | `GET /bateaux` (`statut` : au_port, en_route, rideau_pose ; `cible` : zone, lat, lon) |
| Bouton « Lancer » scénario exploration / check-up | `POST n8n /webhook/pg-mission {"type":"exploration"}` ou `{"type":"checkup"}` |
| Bouton « Envoyer le drone » sur une zone | `POST n8n /webhook/pg-mission {"type":"zone","zone_ids":[3]}` |
| Boîte « Demander aux agents » | `POST n8n /webhook/pg-memoire {"question":"…"}` → `{reponse, source}` |
| Bouton « Vérifier le satellite » | `POST n8n /webhook/pg-pollution {"source":"satellite"}` |

Niveaux : la plateforme affiche `sain`, `très peu infecté (< 10 %)`, `moyennement infecté (10–40 %)`, `infection critique (≥ 40 %)`.
`PG.niveauPlateforme(zone)` fait la correspondance avec les couleurs de la page.

## 4. Agents n8n (webhooks)

| Webhook | Agent | Déclenché par |
|---|---|---|
| `pg-memoire` | Mémoire | plateforme (question) |
| `pg-mission` | Mission | plateforme, Pollution, Check-up, tous les jours à 6 h |
| `pg-analyse` | Analyse | l'API après chaque `POST /analyse` (variable `PG_N8N_URL`) |
| `pg-pollution` | Pollution | bouée ESP32, plateforme, toutes les 6 h (satellite) |
| `pg-alertes` | Alertes | agent Analyse, l'API après `POST /rejets` |
| `pg-checkup` | Check-up | tous les jours à 7 h, plateforme (`{"rapport":true}`) |
| `pg-experiences` | Expériences (P6) | Firas, à la main ou par webhook |

## 5. Statuts

- Alertes : `ouverte` → `notifiee` / `bateau_envoye` / `expertise_demandee` → `close`
- Missions : `planifiee` → `en_cours` → `terminee` (ou `annulee`)
- Bateaux : `au_port` → `en_route` → `rideau_pose` → `au_port`
