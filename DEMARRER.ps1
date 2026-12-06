# PosidoniaGuard · lance toute la plateforme (Windows PowerShell), chaque service dans sa fenêtre.
#   powershell -ExecutionPolicy Bypass -File DEMARRER.ps1
# Première fois : voir LISEZMOI.md (pip install, npm install, import des agents n8n).
$racine = $PSScriptRoot
function Fenetre($titre, $dossier, $commande) {
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "`$host.UI.RawUI.WindowTitle='$titre'; cd '$dossier'; $commande"
}
# 1. API d'analyse (Firas) : YOLO + Transformer, mémoire des zones, alertes, routes des agents. Lit pg-analyse\.env
Fenetre "API analyse 8100" "$racine\pg-analyse" "python -m uvicorn pg_analyse.api:app --host 0.0.0.0 --port 8100"
# 2. Exécuteur d'expériences P6 (sur la machine qui entraîne le YOLO)
Fenetre "Runner P6 8200" "$racine\pg-analyse" "python -m uvicorn pg_experiences.runner:app --host 0.0.0.0 --port 8200"
# 3. Serveur du jumeau (Amal) : télémétrie /ws, géolocalisation, épandage validé
Fenetre "Jumeau 8000" "$racine" "python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000"
# 4. Agents IA n8n
Fenetre "n8n 5678" "$racine" "`$env:N8N_LISTEN_ADDRESS='0.0.0.0'; npx --yes n8n start"
# 5. Plateforme (React + Babylon + MapLibre)
Fenetre "Plateforme 5173" "$racine\twin" "npm run dev"
Start-Sleep -Seconds 30
Start-Process "http://localhost:5173"
Write-Host "Plateforme : http://localhost:5173   ·   n8n : http://localhost:5678   ·   API : http://localhost:8100/sante" -ForegroundColor Green
