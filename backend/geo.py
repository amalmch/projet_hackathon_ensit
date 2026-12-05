"""Shared GPS <-> 3D scene coordinate projection reading shared/geo_constants.json."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

_CONSTANTS_PATH = Path(__file__).resolve().parent.parent / "shared" / "geo_constants.json"

with _CONSTANTS_PATH.open("r", encoding="utf-8") as f:
    GEO_CONSTANTS: dict[str, Any] = json.load(f)

LON_MIN: float = float(GEO_CONSTANTS["bbox"]["lonMin"])
LON_MAX: float = float(GEO_CONSTANTS["bbox"]["lonMax"])
LAT_MIN: float = float(GEO_CONSTANTS["bbox"]["latMin"])
LAT_MAX: float = float(GEO_CONSTANTS["bbox"]["latMax"])

ORIGIN_LON: float = float(GEO_CONSTANTS["origin"]["lon"])
ORIGIN_LAT: float = float(GEO_CONSTANTS["origin"]["lat"])

SCALE_X: float = float(GEO_CONSTANTS["projection"]["scaleX"])
SCALE_Z: float = float(GEO_CONSTANTS["projection"]["scaleZ"])


def gps_to_scene(lat: float, lon: float, alt_m: float = 0.0) -> tuple[float, float, float]:
    """Convert WGS84 (lat, lon, alt_m) to Babylon scene (x, y, z)."""
    x = (lon - ORIGIN_LON) * SCALE_X
    z = (lat - ORIGIN_LAT) * SCALE_Z
    y = float(alt_m)
    return (x, y, z)


def scene_to_gps(x: float, y: float, z: float) -> tuple[float, float, float]:
    """Convert Babylon scene (x, y, z) back to WGS84 (lat, lon, alt_m)."""
    lon = x / SCALE_X + ORIGIN_LON
    lat = z / SCALE_Z + ORIGIN_LAT
    alt_m = float(y)
    return (lat, lon, alt_m)


def in_bbox(lat: float, lon: float) -> bool:
    """Return True if (lat, lon) lies inside the Gulf of Gabes monitoring box."""
    return (LAT_MIN <= lat <= LAT_MAX) and (LON_MIN <= lon <= LON_MAX)
