# PosidoniaGuard · application du drone (Android, Flutter)

Le téléphone est le cerveau du drone : caméra, YOLO posidonie / cymodocée en local (LiteRT), GPS, liaison avec la plateforme.

| Onglet | Ce qu'il fait |
|---|---|
| **Caméra** | Détection en direct (boîtes sur l'image), espèce affichée = vote des 10 dernières images, FPS et temps d'inférence. |
| **Mission** | Lit la mission décidée par l'agent Mission (`GET /missions/active`), photo à chaque point (caméra ou galerie), YOLO sur le téléphone, envoi de la photo + position + boîtes à l'API (`POST /analyse`). Affiche le résultat : Transformer, évolution, alertes. Déplace le drone dans le jumeau 3D. |
| **Mesures** | Banc du jury : 640 × 640, lot 1, 30 images de test jamais vues, latence p50 / p95, FPS, RAM, puissance et énergie par image, température, taille du modèle ; export CSV et envoi des chiffres à la plateforme. |
| **Réglages** | Adresse IP du PC, choix du modèle (w8a32, int8, fp32), GPU, seuil, position GPS réelle ou point de mission. |

Modèles fournis (YOLO11s de Chaima, exportés en LiteRT avec Ultralytics 8.4, mesurés sur les 413 images de test) :

| Modèle | Taille | mAP50-95 test |
|---|---|---|
| w8a32 (défaut) : poids INT8, activations FP32, compatible GPU | 9,9 Mo | 0,4565 |
| int8 : INT8 complet, calibré | 10,2 Mo | 0,4526 |
| fp32 : référence | 38 Mo | 0,4589 |

## Installer (une fois)

1. Flutter 3.47 ou plus récent (`flutter upgrade`), `flutter doctor` sans erreur pour Android (Android Studio ou au moins le SDK Android).
2. Téléphone Android 7.0 ou plus récent, **options pour les développeurs → débogage USB** activé, branché au PC.
3. Dans ce dossier :
   ```powershell
   powershell -ExecutionPolicy Bypass -File installer.ps1
   flutter run --release
   ```
   Le premier `flutter run` télécharge Gradle et les dépendances : 5 à 15 minutes. **Toujours en `--release`** (le mode debug fausse les FPS).
4. Pour installer sans câble ensuite : `flutter build apk --release`, puis copier `build\app\outputs\flutter-apk\app-release.apk` sur le téléphone.

## Utiliser avec la plateforme

1. Sur le PC : `DEMARRER.ps1` (plateforme). Le PC et le téléphone sur le **même Wi-Fi**.
2. Sur le PC : `ipconfig` → adresse IPv4 du Wi-Fi (ex. 192.168.1.23). Autoriser Python dans le pare-feu Windows (réseau privé) au premier lancement.
3. Téléphone → **Réglages** → adresse du PC → « Enregistrer et tester » → « API joignable ».
4. Sur la plateforme, lancer un scénario (ou « Envoyer le drone » sur une zone) → téléphone → **Mission** → la mission apparaît.
   À chaque point : photo (ou photo de la galerie : copier quelques images du split test de mergeddata sur le téléphone), état, « Envoyer à l'analyse ».

## Mesures pour le jury (créneau 9 h – 12 h)

Chargeur débranché, écran allumé. Onglet **Mesures** → 100 images → « Lancer la mesure », pour chaque modèle (w8a32, int8, fp32) et avec / sans GPU.
« Partager le CSV » envoie le fichier (WhatsApp, Drive, e-mail). Le tableau de comparaison de la session reste affiché.

## Limites à connaître

- Le YOLO « sain / infecté » n'existe pas encore : l'état se choisit à la main avant l'envoi.
- La puissance vient de la batterie (BatteryManager) : précision variable selon les téléphones, à confirmer avec un wattmètre USB si le jury le demande.
- Code écrit sans SDK Flutter sous la main pour compiler : s'il y a une erreur de compilation, envoyer la sortie de `flutter run`.
