# Convert a real GEBCO GeoTIFF covering the Gulf of Gabès (lon 10.05..10.25, lat 33.85..34.05)
# into a 1024x1024 8-bit PNG heightmap calibrated for Babylon.js CreateGroundFromHeightMap:
#   minHeight = -800, maxHeight = 400 (x10 vertical exaggeration, sea level at y = 0 => pixel 170)
# Usage: .\scripts\convert_gebco.ps1 -InputTiff "C:\path\to\gebco_gabes.tif"

param(
    [Parameter(Mandatory=$true)]
    [string]$InputTiff,
    [string]$OutputPng = "twin/public/assets/heightmap.png"
)

# Real elevation range [-80m, +40m] maps linearly to [0, 255] -> x10 in Babylon [-800, +400]
gdal_translate `
    -of PNG `
    -ot Byte `
    -projwin 10.05 34.05 10.25 33.85 `
    -outsize 1024 1024 `
    -scale -80 40 0 255 `
    $InputTiff `
    $OutputPng

Write-Host "Generated $OutputPng from $InputTiff"
