> **Plateforme complète (jumeau + API d'analyse + agents IA) : voir [LISEZMOI.md](LISEZMOI.md) pour l'installer et jouer la démo.**

# PosidoniaGuard · Jumeau 3D & Cartographie Géolocalisée (Golfe de Gabès)

Système temps réel pour la surveillance des herbiers de *Posidonia oceanica* dans le golfe de Gabès (`lon 10.05..10.25`, `lat 33.85..34.05`), la détection des zones touchées par la pollution industrielle (phosphogypse, efflorescences de *Karenia selliformis*, hydrocarbures, chalutage), l'enregistrement géolocalisé des plantes détectées et la validation humaine des missions d'épandage ciblées (avec barrière de sécurité sur les herbiers sains).

## Structure du projet

- `shared/geo_constants.json` — Constantes uniques partagées entre Python (`backend/geo.py`) et React/Babylon (`twin/src/constants/geo.js`) :
  - `x = (lon - 10.15) * 92439`
  - `z = (lat - 33.95) * 110922`
  - `y = alt_m`
- `backend/`
  - `main.py` — Serveur FastAPI avec WebSocket `/ws` (contrats exacts télémétrie & alertes du dossier) + API REST (`/api/posidonia`, `/api/alerts`, `/api/missions`, `/api/geolocate`).
  - `geolocation.py` — Module `pixel_to_gps` (Amal → Chaima) convertissant les détections caméra en coordonnées WGS84.
  - `storage.py` — Persistance SQLite (`posidoniaguard.db`) des sites Posidonia sauvegardés, alertes et missions de désinfection.
  - `simulate_telemetry.py` — Script de test publiant télémétrie (1 Hz), détections Posidonia et alertes dans la boîte de Gabès.
- `twin/` — Application React + Vite avec **deux écrans principaux** (+ vue double) :
  - **Écran 1 (`Twin3DView.jsx`)** : Jumeau numérique 3D Babylon.js (WebGL2, `CreateGroundFromHeightMap` `18488×22184`, `WaterMaterial` à `y=0`, `DefaultRenderingPipeline`, brouillard EXP2 `0.00006`, sans ombres, masque marin de Firas, drone GLB `×30` + trace `CreateLines` 600 points, marqueurs d'alertes + anneau `√(surf × 10000 / π)`, `SceneOptimizer` 60 FPS, maillages/matériaux statiques gelés).
  - **Écran 2 (`PosidoniaMapView.jsx`)** : Carte MapLibre GL dédiée à l'enregistrement et la consultation des coordonnées GPS de *Posidonia* détectées (saines, infectées, matte morte, désinfectées), marquage manuel ou capture sous le drone, export GeoJSON, et suivi des zones de désinfection.
- `scripts/`
  - `generate_assets.py` — Génère `heightmap.png`, `seabed_mask.png`, `waterbump.png` et `drone.glb`.
  - `convert_gebco.ps1` — Commande `gdal_translate` exacte pour convertir un GeoTIFF GEBCO réel en `heightmap.png` (1024×1024, 8-bit).

## Démarrage rapide

### 1. Lancer le serveur FastAPI (WebSocket `/ws` + API)
```powershell
python -m uvicorn backend.main:app --reload --port 8000
```

### 2. Lancer le simulateur de télémétrie & détections (dans un 2e terminal)
```powershell
python backend/simulate_telemetry.py
```

### 3. Lancer le frontend React + Vite (dans un 3e terminal)
```powershell
cd twin
npm run dev
```
Ouvrir ensuite `http://localhost:5173`.

## Tests
```powershell
python -m pytest backend/tests/test_geo.py -v
```

## Remplacement par les données réelles (GEBCO & Firas)
- **Relief GEBCO** : `.\scripts\convert_gebco.ps1 -InputTiff "C:\chemin\gebco_gabes.tif"` → remplace `twin/public/assets/heightmap.png`.
- **Masque de Firas** : déposer le PNG 1024×1024 (même boîte `lon 10.05..10.25, lat 33.85..34.05`) dans `twin/public/assets/seabed_mask.png`.
- **Modèle drone** : déposer un `.glb` (< 1 Mo) dans `twin/public/models/drone.glb`.
