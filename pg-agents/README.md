# PosidoniaGuard · agents IA (n8n)

Sept agents n8n, prêts à importer. Ils ne contiennent **aucune clé** : les clés (Groq, Gemini, OpenRouter, Telegram,
Copernicus) sont dans le fichier `.env` de l'API d'analyse (`pg-analyse/.env`). On importe, on active, ça marche.
Sans aucune clé, tout fonctionne aussi : les textes viennent d'un modèle de secours et les messages Telegram sont seulement
écrits dans le journal des agents (visible sur la plateforme).

Testé de bout en bout avec n8n 1.123 (avec et sans « task runners ») : `tests/test_agents.py`, 7 agents, 0 erreur.

## Les 7 agents

| # | Agent | Déclencheur | Ce qu'il fait |
|---|---|---|---|
| 1 | **Mémoire** | webhook `pg-memoire` | Répond en langage naturel aux questions de l'équipe à partir des zones, passages, alertes et missions. |
| 2 | **Mission** | webhook `pg-mission`, chaque jour 6 h | Choisit où envoyer le drone : rejet à confirmer (priorité 100), zones sous alerte (80), anciennes zones de 1990 jamais revues (60), check-ups de 30 jours (40). Ordonne la tournée (plus proche voisin depuis la base), crée la mission que le téléphone lit, envoie un brief au pilote. |
| 3 | **Analyse** | l'API après chaque `POST /analyse` | Résume YOLO espèce + YOLO état + Transformer de gravité + température + évolution depuis la dernière photo. Informe l'équipe. Passe les alertes à l'agent Alertes. |
| 4 | **Pollution** | toutes les 6 h (satellite), webhook `pg-pollution` (bouée ESP32) | Niveau 1 : Sentinel-2. Niveau 3 : bouée (pH, turbidité). Une **suspicion** envoie le drone confirmer (niveau 2) : l'usine n'est jamais accusée sans preuve image. |
| 5 | **Alertes** | webhook `pg-alertes` | Rejet confirmé → usine GCT + autorités. Herbier sain ou très peu infecté menacé → bateau libre le plus proche avec rideau anti-turbidité. Herbier déjà moyennement infecté → pas de rideau, check-up rapproché. Infection critique → demande d'expertise rédigée par le LLM, envoyée à l'INSTM (transplantation, jamais d'arrachage). |
| 6 | **Check-up** | chaque jour 7 h, webhook `pg-checkup` | Zones sans passage depuis 30 jours → demande une tournée à l'agent Mission. Le 1er du mois (ou sur demande) : rapport mensuel rédigé par le LLM. |
| 7 | **Expériences (P6)** | à la main, webhook `pg-experiences` | Lance chaque configuration × chaque graine (3 à 5) sur le runner d'entraînement, enregistre les métriques, calcule moyenne ± écart-type, fait commenter l'ablation par le LLM. C'est l'automatisation d'expériences demandée par le cahier des charges. |

Les agents s'appellent entre eux : Pollution → Mission ; Analyse → Alertes ; Check-up → Mission.

```
            ┌──────────── Satellite (6 h) ───┐
 Bouée ESP32 ──► Pollution ──suspicion──► Mission ──mission──► téléphone-drone ──POST /analyse──► API ──► Analyse
                                            ▲                                                         │
                     Check-up (7 h) ────────┘                                                         ▼
                                                     usine, autorités, bateaux, INSTM ◄── Alertes ◄───┘
 Plateforme ──question──► Mémoire                     (Telegram)
 Firas ──campagne──► Expériences ──► runner YOLO (P6)
```

## Installation (Windows, 15 minutes)

Dossiers côte à côte : `PosidoniaGuard\pg-analyse` et `PosidoniaGuard\pg-agents`.

1. **API d'analyse** (déjà installée pour le Transformer) : dans `pg-analyse`, copier `.env.example` en `.env`,
   remplir ce que vous avez (au minimum rien ; idéalement `GROQ_API_KEY` et `TELEGRAM_BOT_TOKEN` + `TG_EQUIPE`).
2. **n8n** : Node.js 20 ou plus, puis `npx n8n` une première fois pour créer le compte local sur http://localhost:5678.
   Arrêter n8n (Ctrl+C).
3. **Importer et activer les agents** : dans `pg-agents`,
   `powershell -ExecutionPolicy Bypass -File scripts\installer_agents.ps1`
   (ou dans n8n : *Create workflow → ⋯ → Import from File*, un fichier à la fois, puis activer chaque workflow).
4. **Tout lancer** : `powershell -ExecutionPolicy Bypass -File scripts\demarrer_tout.ps1`
   (3 fenêtres : API 8100, runner 8200, n8n 5678 ; affiche l'adresse IP à donner au téléphone et à l'ESP32).
5. **Vérifier** : `python tests\test_agents.py` sur une base vide → « TOUS LES AGENTS FONCTIONNENT ».
   (Base vide : arrêter l'API, supprimer `pg-analyse\data\posidoniaguard.sqlite`, relancer.)
6. **Démo devant le jury** : `python scripts\scenario_demo.py` (pause entre chaque étape).

Clés gratuites :

| Service | Lien | Variable |
|---|---|---|
| Groq (LLM principal, rapide) | https://console.groq.com/keys | `GROQ_API_KEY` |
| Gemini (secours) | https://aistudio.google.com/apikey | `GEMINI_API_KEY` |
| OpenRouter (2e secours) | https://openrouter.ai/keys | `OPENROUTER_API_KEY` |
| Telegram | @BotFather → `/newbot` ; ajouter le bot dans un groupe ; chat_id via `https://api.telegram.org/bot<TOKEN>/getUpdates` | `TELEGRAM_BOT_TOKEN`, `TG_EQUIPE`… |
| Copernicus Sentinel-2 | https://dataspace.copernicus.eu → compte → Sentinel Hub → OAuth client | `CDSE_CLIENT_ID`, `CDSE_CLIENT_SECRET`, `PG_SAT_DEMO=0` |
| Open-Meteo Marine | sans clé | — |

## Fichiers

```
pg-agents/
  n8n/workflows/01…07_agent_*.json   les 7 workflows à importer
  build_workflows.py                 générateur des workflows (modifier ici puis relancer, plutôt qu'à la main)
  scripts/installer_agents.ps1|.sh   import + activation
  scripts/demarrer_tout.ps1          lance API, runner, n8n
  scripts/scenario_demo.py           démonstration pas à pas
  tests/test_agents.py               test de bout en bout des 7 agents
  integration/CONTRAT_API.md         qui appelle quoi (téléphone, ESP32, plateforme)
  integration/plateforme.js          branchement de la plateforme d'Amal
  integration/bouee_esp32/           croquis Arduino de la bouée (Chaima)
pg-analyse/ (ajouts)
  pg_analyse/agents_api.py           routes des agents : /ia/rediger, /notifier, /agents/journal, /missions, /bateaux,
                                     /satellite/turbidite, /bouee, /experiences
  pg_experiences/runner.py           exécuteur d'entraînements P6 (port 8200) + experiences.json
  .env.example                       toutes les variables
```

## Points à connaître

- **Adresses** : chaque workflow a un nœud « Config » (API `localhost:8100`, n8n `localhost:5678`, runner `localhost:8200`).
  Si n8n tourne sur un autre PC que l'API, changer ces adresses dans `build_workflows.py`, relancer `python build_workflows.py`, réimporter.
- **n8n 2.x** : si `update:workflow` n'active pas les workflows, les activer à la main (bouton *Publish* / *Active* en haut à droite de chaque workflow).
- **Satellite** : le mode démo (`PG_SAT_DEMO=1`) simule un panache pour la scène. Le vrai calcul (rapport de réflectance rouge
  Sentinel-2 entre l'émissaire et le large, pixels d'eau seulement) est codé mais n'a pas pu être testé ici (pas d'accès réseau à Copernicus) :
  à essayer avec `PG_SAT_DEMO=0` avant de l'annoncer au jury.
- **LLM** : la chaîne Groq → Gemini → OpenRouter → secours a été testée seulement sur le secours (pas d'accès réseau ici).
  Vérifier une fois avec la vraie clé : `GET http://localhost:8100/sante` puis un `POST /webhook/pg-memoire`.
- **Expériences réelles** : sur la machine d'entraînement, mettre le chemin de `data.yaml` dans `pg_experiences/experiences.json`
  et envoyer `{"demo": false}`. Les entraînements passent un par un (une seule carte graphique).
