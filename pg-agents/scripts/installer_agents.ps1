# PosidoniaGuard · importe et active les 7 agents dans n8n (Windows PowerShell).
#   1. Arrêter n8n s'il tourne (Ctrl+C dans sa fenêtre).
#   2. Dans le dossier pg-agents :   powershell -ExecutionPolicy Bypass -File scripts\installer_agents.ps1
#   3. Relancer n8n :                npx n8n start   (ou scripts\demarrer_tout.ps1)
$ErrorActionPreference = "Continue"
$wf = Resolve-Path (Join-Path $PSScriptRoot "..\n8n\workflows")
Write-Host "Import des workflows depuis $wf" -ForegroundColor Cyan
npx --yes n8n import:workflow --separate --input="$wf"
Write-Host "Activation des workflows" -ForegroundColor Cyan
npx --yes n8n update:workflow --all --active=true
if ($LASTEXITCODE -ne 0) {
  Write-Host "Activation automatique impossible avec cette version de n8n." -ForegroundColor Yellow
  Write-Host "Ouvrir http://localhost:5678, ouvrir chaque workflow « PG · Agent … » et cliquer sur Publish / Active." -ForegroundColor Yellow
}
Write-Host "Terminé. Relancer n8n : npx n8n start" -ForegroundColor Green
