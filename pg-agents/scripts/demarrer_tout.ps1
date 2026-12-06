# PosidoniaGuard · lance les 3 services dans 3 fenêtres (Windows).
#   powershell -ExecutionPolicy Bypass -File scripts\demarrer_tout.ps1
# Dossiers attendus côte à côte :  ...\PosidoniaGuard\pg-analyse  et  ...\PosidoniaGuard\pg-agents
$racine = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$analyse = Join-Path $racine "pg-analyse"

# 1. API d'analyse (port 8100). Lit pg-analyse\.env (clés LLM, Telegram, PG_N8N_URL…).
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$analyse'; python -m uvicorn pg_analyse.api:app --host 0.0.0.0 --port 8100"
# 2. Exécuteur d'expériences P6 (port 8200), sur la machine qui entraîne le YOLO.
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$analyse'; python -m uvicorn pg_experiences.runner:app --host 0.0.0.0 --port 8200"
# 3. n8n (port 5678). N8N_LISTEN_ADDRESS pour que le téléphone et l'ESP32 l'atteignent sur le Wi-Fi.
Start-Process powershell -ArgumentList "-NoExit", "-Command", "`$env:N8N_LISTEN_ADDRESS='0.0.0.0'; npx --yes n8n start"

Start-Sleep -Seconds 25
Write-Host "API      : http://localhost:8100/sante"
Write-Host "Démo     : http://localhost:8100/demo"
Write-Host "n8n      : http://localhost:5678"
Write-Host "Adresse du PC pour le téléphone et l'ESP32 :" -ForegroundColor Cyan
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.*" } | Select-Object -ExpandProperty IPAddress
