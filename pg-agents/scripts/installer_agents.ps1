# PosidoniaGuard · importe ET publie les 7 agents dans n8n (n8n 1.x et 2.x).
#   1. Arrêter n8n (Ctrl+C dans sa fenêtre).
#   2. powershell -ExecutionPolicy Bypass -File scripts\installer_agents.ps1
#   3. Relancer n8n (ou, à la racine du projet : python DEMARRER.py, qui fait tout).
$py = $null
foreach ($c in @("$env:USERPROFILE\anaconda3\python.exe", "$env:USERPROFILE\miniconda3\python.exe",
                 "$env:ProgramData\anaconda3\python.exe", "$env:LOCALAPPDATA\anaconda3\python.exe")) {
  if (Test-Path $c) { $py = $c; break }
}
if (-not $py) { $py = (Get-Command python -ErrorAction SilentlyContinue).Source }
if (-not $py) { Write-Host "Python introuvable." -ForegroundColor Red; exit 1 }
& $py (Join-Path $PSScriptRoot "installer_agents.py")
