"""
Pixel-to-GPS geolocation module (Amal -> Chaima).

Converts an image pixel (px, py) detected by the onboard AI camera into
WGS84 (lat, lon) using drone GPS, altitude, heading (cap_deg), camera FOV,
and gimbal pitch, sharing the exact same projection constants as the 3D twin.
"""

from __future__ import annotations

import math
from backend.geo import ORIGIN_LAT, ORIGIN_LON, SCALE_X, SCALE_Z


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

    # Normalized image coordinates in [-1, 1]; +nx is right, +ny is up in camera frame
    nx = (px - img_width / 2.0) / (img_width / 2.0)
    ny = (img_height / 2.0 - py) / (img_height / 2.0)

    tan_h = math.tan(math.radians(fov_h_deg) / 2.0)
    tan_v = math.tan(math.radians(fov_v_deg) / 2.0)

    # Camera-space ray before pitch & heading rotation:
    # right (+Xc), forward (+Zc), up (+Yc)
    ray_right = nx * tan_h
    ray_up_cam = ny * tan_v
    ray_fwd_cam = 1.0

    # Gimbal pitch rotation around right axis:
    # At pitch = -90 deg (nadir), camera forward points straight down (-Y world)
    # and camera up points toward drone forward (+Z horizontal).
    pitch_rad = math.radians(gimbal_pitch_deg)
    cos_p = math.cos(pitch_rad)
    sin_p = math.sin(pitch_rad)

    world_horiz_fwd = ray_fwd_cam * cos_p - ray_up_cam * sin_p
    world_vert = ray_fwd_cam * sin_p + ray_up_cam * cos_p

    # Guard against rays pointing at or above the horizon
    if world_vert >= -0.05:
        world_vert = -0.05

    t = height_above_plane / (-world_vert)
    local_fwd_m = world_horiz_fwd * t
    local_right_m = ray_right * t

    # Rotate by drone heading (cap_deg clockwise from North)
    # North = +Z, East = +X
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
