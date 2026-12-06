# PosidoniaGuard · prépare le projet Flutter Android (à lancer UNE fois dans ce dossier).
#   powershell -ExecutionPolicy Bypass -File installer.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
flutter --version

if (-not (Test-Path "android")) {
  Write-Host "Création des fichiers Android (flutter create)..." -ForegroundColor Cyan
  flutter create --org tn.ensit --project-name posidonia_drone --platforms android .
}
if (Test-Path "test\widget_test.dart") { Remove-Item "test\widget_test.dart" }

# 1. Capteurs de mesure (batterie, température, mémoire)
$kt = "android\app\src\main\kotlin\tn\ensit\posidonia_drone"
New-Item -ItemType Directory -Force -Path $kt | Out-Null
Copy-Item "android_patch\MainActivity.kt" "$kt\MainActivity.kt" -Force

# 2. Autorisations : caméra, internet, localisation ; HTTP en clair vers le PC (réseau local)
$m = "android\app\src\main\AndroidManifest.xml"
$x = Get-Content $m -Raw
if ($x -notmatch "android.permission.CAMERA") {
  $perms = @"
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <application
"@
  $x = $x -replace "(?s)\s*<application", "`n$perms"
}
if ($x -notmatch "usesCleartextTraffic") { $x = $x -replace "<application", "<application`n        android:usesCleartextTraffic=`"true`"" }
$x = $x -replace 'android:label="posidonia_drone"', 'android:label="PosidoniaGuard"'
Set-Content $m $x -Encoding UTF8

# 3. minSdk 24 (exigé par LiteRT / ultralytics_yolo)
foreach ($g in @("android\app\build.gradle.kts", "android\app\build.gradle")) {
  if (Test-Path $g) {
    $y = Get-Content $g -Raw
    $y = $y -replace "minSdk\s*=\s*flutter\.minSdkVersion", "minSdk = 24"
    $y = $y -replace "minSdkVersion\s+flutter\.minSdkVersion", "minSdkVersion 24"
    Set-Content $g $y -Encoding UTF8
  }
}

flutter pub get
Write-Host "`nPrêt. Branchez le téléphone (débogage USB activé) puis : flutter run --release" -ForegroundColor Green
