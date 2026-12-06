# PosidoniaGuard · plateforme complète

```
projet_hackathon_ensit/
  backend/, twin/, shared/   travail d'Amal, branché sur tout le reste : jumeau 3D Babylon, carte MapLibre, serveur temps réel
                (port 8000) + interface refaite (11 sections, 4 scénarios pilotés par les agents, fiche de zone) → twin/src
  pg-analyse/   API d'analyse (Firas, port 8100) : YOLO → Transformer de gravité, mémoire des zones, alertes, routes des agents
  pg-agents/    les 7 agents n8n (port 5678), tests, intégration téléphone / bouée ESP32
  yolo/         entraînement, SAHI, quantification (GreenAI_YOLO)
  DEMARRER.py   lance les 5 services d'un coup (une seule fenêtre, journaux dans logs/)
  livrables/    rapport PDF, modèles, prédictions COCO, indice de couverture, Pareto, schéma des agents
```

## Première installation (une fois, ~15 min)

```powershell
cd pg-analyse ;  pip install -r requirements.txt ;  copy .env.example .env      # clés facultatives (Groq, Telegram…)
cd .. ;  pip install -r backend\requirements.txt
cd twin ;  npm install
cd ..\pg-agents ;  npx n8n        # créer le compte local sur http://localhost:5678, puis Ctrl+C
powershell -ExecutionPolicy Bypass -File scripts\installer_agents.ps1             # importe et active les 7 agents
```

## Démarrer (chaque fois)

```powershell
python DEMARRER.py            (première fois ou agents modifiés : python DEMARRER.py --agents)
```

Cinq fenêtres s'ouvrent, puis le navigateur sur http://localhost:5173.

## Démonstration devant le jury (5 minutes)

1. **Accueil → « Préparer la démo »** : charge la mémoire (5 zones suivies, photos d'il y a 31 jours, 2 anciennes zones de 1990).
   Les photos sont de vraies images du test de mergeddata, avec les détections du YOLO11s de Chaima.
2. **Scénario 1 · Exploration** : l'agent Mission envoie le drone sur les zones de 1990 ; l'une a disparu (zone à restaurer), l'autre est retrouvée.
3. **Scénario 2 · Analyse de santé** : Port de Gabès → Transformer « infection critique · 67 % » → l'agent Alertes rédige la demande d'expertise à l'INSTM.
4. **Scénario 3 · Phosphogypse** : satellite → mission de confirmation → rejet confirmé → usine + autorités → bateau B-01 pose le rideau devant
   Ghannouch Sud (herbier très peu infecté, à moins de 2 km) → J+7 : zone revenue à un état non critique.
5. **Scénario 4 · Check-up 30 jours** : l'agent Check-up demande la tournée ; chaque zone est comparée à sa dernière photo (+77 %, −13,5 %…).
6. Cliquer une zone sur la carte : photo annotée, coordonnées, couverture par espèce, niveau du Transformer avec le %, évolution, historique.
7. **Agents IA** : poser une question à l'agent Mémoire ; montrer le journal et, dans n8n, les exécutions.

Si n8n est arrêté, les scénarios continuent (missions créées localement) et le disent dans le journal.

## Qui a fait quoi

- **Amal** : jumeau 3D (relief, eau, drone, herbiers par espèce), carte géolocalisée, serveur temps réel, géolocalisation pixel → GPS, épandage validé.
- **Firas** : YOLO, Transformer de gravité, API d'analyse, agents n8n, scénarios et branchement de la plateforme.
- **Chaima** : YOLO11s (détecteur utilisé dans la démo), téléphone-drone, bouée ESP32.
