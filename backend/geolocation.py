"""
Pixel-to-GPS geolocation and Gulf of Gabes coastal seabed Posidonia detection (Amal -> Chaima).

1. pixel_to_gps(): Converts an image pixel (px, py) detected by the onboard AI camera
   into WGS84 (lat, lon) using drone GPS, altitude, heading (cap_deg), camera FOV,
   and gimbal pitch, sharing the exact same projection constants as the 3D twin.
2. sample_gabes_seabed(): Samples heightmap.png and seabed_mask.png at any (lat, lon)
   along the Gulf of Gabes coast to determine depth, land/sea status, and Posidonia condition.
"""

from __future__ import annotations

import math
from functools import lru_cache
from pathlib import Path
from typing import Any

from PIL import Image

from backend.geo import (
    GEO_CONSTANTS,
    LAT_MAX,
    LAT_MIN,
    LON_MAX,
    LON_MIN,
    ORIGIN_LAT,
    ORIGIN_LON,
    SCALE_X,
    SCALE_Z,
    in_bbox,
)

ROOT = Path(__file__).resolve().parent.parent
HEIGHTMAP_PATH = ROOT / "twin" / "public" / "assets" / "heightmap.png"
SEABED_MASK_PATH = ROOT / "twin" / "public" / "assets" / "seabed_mask.png"


def pixel_to_gps(
    px: float,
    py: float,
    img_width: int,
    img_height: int,
    drone_lat: float,
    drone_lon: float,
    alt_m: float,
    cap_deg: float,
    fov_h_deg: float = 66.0,
    fov_v_deg: float = 52.0,
    gimbal_pitch_deg: float = -90.0,
    target_plane_alt_m: float = 0.0,
) -> tuple[float, float]:
    """
    Project a pixel detection onto the sea surface / target elevation plane.

    Coordinate conventions:
      - px: 0 (left) .. img_width (right)
      - py: 0 (top)  .. img_height (bottom)
      - cap_deg: drone heading in degrees clockwise from true North (0=N, 90=E)
      - gimbal_pitch_deg: -90 is straight down (nadir), 0 is horizontal forward
    """
    if img_width <= 0 or img_height <= 0:
        raise ValueError("Image dimensions must be positive.")

    height_above_plane = max(float(alt_m) - float(target_plane_alt_m), 0.5)

    nx = (px - img_width / 2.0) / (img_width / 2.0)
    ny = (img_height / 2.0 - py) / (img_height / 2.0)

    tan_h = math.tan(math.radians(fov_h_deg) / 2.0)
    tan_v = math.tan(math.radians(fov_v_deg) / 2.0)

    ray_right = nx * tan_h
    ray_up_cam = ny * tan_v
    ray_fwd_cam = 1.0

    pitch_rad = math.radians(gimbal_pitch_deg)
    cos_p = math.cos(pitch_rad)
    sin_p = math.sin(pitch_rad)

    world_horiz_fwd = ray_fwd_cam * cos_p - ray_up_cam * sin_p
    world_vert = ray_fwd_cam * sin_p + ray_up_cam * cos_p

    if world_vert >= -0.05:
        world_vert = -0.05

    t = height_above_plane / (-world_vert)
    local_fwd_m = world_horiz_fwd * t
    local_right_m = ray_right * t

    hdg_rad = math.radians(cap_deg)
    sin_h = math.sin(hdg_rad)
    cos_h = math.cos(hdg_rad)

    dx_east_m = local_fwd_m * sin_h + local_right_m * cos_h
    dz_north_m = local_fwd_m * cos_h - local_right_m * sin_h

    drone_x = (drone_lon - ORIGIN_LON) * SCALE_X
    drone_z = (drone_lat - ORIGIN_LAT) * SCALE_Z

    target_lon = (drone_x + dx_east_m) / SCALE_X + ORIGIN_LON
    target_lat = (drone_z + dz_north_m) / SCALE_Z + ORIGIN_LAT

    return (round(target_lat, 6), round(target_lon, 6))


@lru_cache(maxsize=1)
def _load_seabed_rasters() -> tuple[Image.Image | None, Image.Image | None]:
    hm = Image.open(HEIGHTMAP_PATH).convert("L") if HEIGHTMAP_PATH.exists() else None
    mask = Image.open(SEABED_MASK_PATH).convert("RGB") if SEABED_MASK_PATH.exists() else None
    return hm, mask


def sample_gabes_seabed(
    lat: float,
    lon: float,
    force_coastal_detect: bool = False,
) -> dict[str, Any]:
    """
    Sample depth and seabed classification at any (lat, lon) in the Gulf of Gabes box.
    Returns detection info: in_water, depth_m, detected, status, name, infection_cause, confidence.
    """
    if not in_bbox(lat, lon):
        return {
            "in_bbox": False,
            "in_water": False,
            "detected": False,
            "depth_m": 0.0,
            "reason": "Hors de la zone Golfe de Gabes",
        }

    hm, mask = _load_seabed_rasters()
    min_h = float(GEO_CONSTANTS["terrain"]["minHeight"])
    max_h = float(GEO_CONSTANTS["terrain"]["maxHeight"])
    exag = float(GEO_CONSTANTS["terrain"]["verticalExaggeration"])

    if hm is not None and mask is not None:
        w, h = hm.size
        col = min(max(int(round((lon - LON_MIN) / (LON_MAX - LON_MIN) * (w - 1))), 0), w - 1)
        row = min(max(int(round((LAT_MAX - lat) / (LAT_MAX - LAT_MIN) * (h - 1))), 0), h - 1)

        hm_val = hm.getpixel((col, row))
        y_scene = min_h + (hm_val / 255.0) * (max_h - min_h)
        elev_m = y_scene / exag
        r, g, b = mask.getpixel((col, row))
    else:
        elev_m = -6.0
        r, g, b = (34, 155, 92)

    if elev_m >= -0.3:
        return {
            "in_bbox": True,
            "in_water": False,
            "detected": False,
            "depth_m": 0.0,
            "reason": "Sur terre ferme (cote de Gabes)",
        }

    depth_m = round(abs(elev_m), 1)

    # Classify pixel color from Firas's seabed_mask.png
    # Healthy Posidonia: green dominant (rgb ~ 34, 155, 92)
    if g > r + 24 and g > b + 18:
        return {
            "in_bbox": True,
            "in_water": True,
            "detected": True,
            "depth_m": depth_m,
            "status": "healthy",
            "name": "Herbier Posidonia Sain",
            "infection_cause": "",
            "notes": "Herbier dense detecte et geolocalise automatiquement — zone interdite.",
            "confidence": 0.94,
            "surf_ha": 2.4,
        }

    # Distance to GCT industrial complex outfall (~33.905, 10.108)
    dist_gct_m = math.hypot((lon - 10.108) * SCALE_X, (lat - 33.905) * SCALE_Z)

    # Dead matte / phosphogypsum plume: warm ochre-brown near GCT (rgb ~ 138, 104, 72 or 178, 148, 96)
    if (r > b + 28) and (g < 155) and (elev_m >= -26.0):
        if dist_gct_m < 2200:
            return {
                "in_bbox": True,
                "in_water": True,
                "detected": True,
                "depth_m": depth_m,
                "status": "dead_matte",
                "name": "Matte Morte (Rejet GCT)",
                "infection_cause": "Depot historique de phosphogypse & eau acide",
                "notes": "Matte degradee geolocalisee pres des emissaires — prelevement & alerte.",
                "confidence": 0.91,
                "surf_ha": 3.1,
            }
        return {
            "in_bbox": True,
            "in_water": True,
            "detected": True,
            "depth_m": depth_m,
            "status": "infected",
            "name": "Posidonia Infectee (Cote Gabes)",
            "infection_cause": "Stress phosphorique & efflorescence Karenia selliformis",
            "notes": "Posidonia stressee geolocalisee — candidate pour desinfection ciblee.",
            "confidence": 0.89,
            "surf_ha": 2.1,
        }

    # Shallow coastal zone margin when operator triggers manual Geolocation key [G]
    if force_coastal_detect and elev_m >= -28.0:
        status = "infected" if dist_gct_m < 4200 else "healthy"
        return {
            "in_bbox": True,
            "in_water": True,
            "detected": True,
            "depth_m": depth_m,
            "status": status,
            "name": "Posidonia Infectee (Cote)" if status == "infected" else "Herbier Posidonia Cotier",
            "infection_cause": "Turbidite / phosphates cotiers" if status == "infected" else "",
            "notes": "Geolocalisation manuelle [G] sur la cote de Gabes.",
            "confidence": 0.86,
            "surf_ha": 1.6,
        }

    return {
        "in_bbox": True,
        "in_water": True,
        "detected": False,
        "depth_m": depth_m,
        "reason": "Fond sableux / rocheux sans herbier dense",
    }
