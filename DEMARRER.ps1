# PosidoniaGuard · lance toute la plateforme (Windows).   powershell -ExecutionPolicy Bypass -File DEMARRER.ps1
# Cherche le python d'Anaconda (là où les paquets sont installés) puis lance DEMARRER.py :
# une seule fenêtre, journaux dans logs\, erreurs affichées en clair. Arguments transmis (--agents, --verifier…).
$py = $null
foreach ($c in @("$env:USERPROFILE\anaconda3\python.exe", "$env:USERPROFILE\miniconda3\python.exe",
                 "$env:ProgramData\anaconda3\python.exe", "$env:LOCALAPPDATA\anaconda3\python.exe")) {
  if (Test-Path $c) { $py = $c; break }
}
if (-not $py) {
  $cmd = Get-Command python -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -notlike "*WindowsApps*") { $py = $cmd.Source }
}
if (-not $py) {
  Write-Host "Python introuvable (la commande 'python' ouvre le Microsoft Store)." -ForegroundColor Red
  Write-Host "Ouvrir « Anaconda Prompt » et taper :  python DEMARRER.py" -ForegroundColor Yellow
  exit 1
}
Write-Host "Python : $py" -ForegroundColor Cyan
& $py (Join-Path $PSScriptRoot "DEMARRER.py") @args
