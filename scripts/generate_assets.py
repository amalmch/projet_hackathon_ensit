"""
Generate PosidoniaGuard local static assets for the Gulf of Gabes digital twin:
  1. twin/public/assets/heightmap.png   (1024x1024, 8-bit grayscale, min=-800, max=400, sea=0)
  2. twin/public/assets/seabed_mask.png (1024x1024, RGB seabed classification mask matching Firas's 4 classes + land)
  3. twin/public/assets/waterbump.png   (512x512, seamless RGB normal map for Babylon WaterMaterial)
  4. twin/public/models/drone.glb       (lightweight valid glTF 2.0 binary UAV model < 50 KB)
"""

import json
import math
import os
import struct
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT / "twin" / "public" / "assets"
MODELS_DIR = ROOT / "twin" / "public" / "models"


def ensure_dirs() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)


def generate_heightmap_and_mask() -> None:
    size = 1024
    # Grid in normalized coordinates [0, 1]
    # col (x): 0 -> lon 10.05 (west), 1 -> lon 10.25 (east)
    # row (y): 0 -> lat 34.05 (north), 1 -> lat 33.85 (south)
    xs = np.linspace(10.05, 10.25, size, dtype=np.float32)
    ys = np.linspace(34.05, 33.85, size, dtype=np.float32)
    lon, lat = np.meshgrid(xs, ys)

    # Approximate Gulf of Gabes coastline around Gabes city (33.88N, 10.10E) to Ghannouch / Skhira direction
    coast_lon = (
        10.098
        + 0.015 * np.sin((lat - 33.85) * 18.0)
        - 0.09 * (lat - 33.85)
        + 0.004 * np.cos((lat - 33.90) * 45.0)
    )
    # Add Gabes port / GCT industrial jetty protrusion near lat 33.91
    port_bump = 0.011 * np.exp(-((lat - 33.912) / 0.009) ** 2)
    coast_lon = coast_lon + port_bump

    # Distance east of coastline (positive = sea, negative = land)
    dist_sea = lon - coast_lon

    # Base real-world elevation in meters:
    # Land: rises from 0m at shore up to ~32m inland
    # Sea: very shallow Gulf of Gabes shelf (-1m to -12m near shore, down to -52m in east)
    elev_m = np.where(
        dist_sea < 0,
        np.clip((-dist_sea) * 420.0 + 1.5, 0.5, 38.0),
        -1.2 - dist_sea * 280.0 - 18.0 * (np.maximum(dist_sea - 0.05, 0.0) ** 1.3),
    )

    # Add natural bathymetric sandbanks, channels, and gentle topography
    rng = np.random.default_rng(42)
    noise_low = (
        np.sin(lon * 190.0 + lat * 140.0) * 2.2
        + np.cos(lon * 320.0 - lat * 260.0) * 1.4
        + np.sin(lon * 610.0 + lat * 520.0) * 0.7
    )
    fine_noise = rng.normal(0.0, 0.6, (size, size)).astype(np.float32)
    elev_m = elev_m + noise_low + fine_noise

    # Keep shallow Posidonia banks in northern & southern clear zones (-3m to -16m)
    # and slightly deeper dredged channel near Gabes port (lat ~33.912)
    port_channel = np.exp(-((lat - 33.912) / 0.006) ** 2) * np.where(dist_sea > 0, 1.0, 0.0)
    elev_m = elev_m - 4.5 * port_channel

    # Convert real elevation [-80m, +40m] -> Babylon [-800, +400] -> 8-bit [0, 255]
    # y_scene = elev_m * 10
    # pixel = ((y_scene + 800) / 1200) * 255
    y_scene = np.clip(elev_m * 10.0, -800.0, 400.0)
    hm_u8 = np.clip(((y_scene + 800.0) / 1200.0) * 255.0, 0, 255).astype(np.uint8)
    hm_img = Image.fromarray(hm_u8, mode="L").filter(ImageFilter.GaussianBlur(radius=1.0))
    hm_img.save(ASSETS_DIR / "heightmap.png")

    # Build seabed_mask.png (Firas's 4 seabed classes + coastal land tint)
    # Class colors:
    #   Land: sandy coastal earth & urban Gabes tint
    #   0 = Sable (Sand): warm golden-beige underwater sand
    #   1 = Herbier sain (Healthy Posidonia oceanica): rich emerald/seagrass green
    #   2 = Matte morte / zone touchee phosphogypse (Dead matte / polluted): muted brown-ochre / rusty gray
    #   3 = Roche (Rock): cool slate gray
    rgb = np.zeros((size, size, 3), dtype=np.uint8)

    # Default sand (class 0)
    rgb[:, :] = [194, 178, 138]

    # Rock outcrops (class 3) along deeper ridges / rocky reefs
    rock_mask = (elev_m < -24.0) & (noise_low > 1.3)
    rgb[rock_mask] = [96, 108, 118]

    # Healthy Posidonia meadows (class 1): shallow clear waters (-2m to -20m), away from GCT outfall
    gct_dist = np.sqrt(((lat - 33.905) * 1.0) ** 2 + ((lon - 10.108) * 0.85) ** 2)
    patch_pattern = np.sin(lon * 240.0) * np.cos(lat * 210.0) + 0.5 * np.sin(lon * 480.0 - lat * 390.0)

    healthy_posidonia = (
        (elev_m <= -2.0)
        & (elev_m >= -21.0)
        & (gct_dist > 0.028)
        & (patch_pattern > -0.25)
    )
    rgb[healthy_posidonia] = [34, 155, 92]

    # Dead matte / phosphogypsum-stressed zone (class 2) radiating from GCT industrial complex
    dead_matte = (
        (elev_m < -0.5)
        & (elev_m >= -24.0)
        & (
            ((gct_dist <= 0.036) & (gct_dist > 0.008))
            | ((patch_pattern < -0.45) & (elev_m >= -18.0))
        )
    )
    rgb[dead_matte] = [138, 104, 72]

    # Phosphogypsum plume / high turbidity zone right outside GCT outfall
    plume = (elev_m < 0.0) & (gct_dist <= 0.018)
    rgb[plume] = [178, 148, 96]

    # Mainland (above sea level)
    land = elev_m >= 0.0
    rgb[land] = [212, 194, 158]
    # Industrial / urban Gabes coastal strip near 33.88..33.92
    urban = land & (lat >= 33.87) & (lat <= 33.93) & (dist_sea > -0.025)
    rgb[urban] = [165, 160, 152]

    mask_img = Image.fromarray(rgb, mode="RGB").filter(ImageFilter.GaussianBlur(radius=0.8))
    mask_img.save(ASSETS_DIR / "seabed_mask.png")


def generate_water_bump() -> None:
    size = 512
    u = np.linspace(0, 2 * np.pi, size, endpoint=False, dtype=np.float32)
    v = np.linspace(0, 2 * np.pi, size, endpoint=False, dtype=np.float32)
    uu, vv = np.meshgrid(u, v)

    # Multi-octave periodic wave height field (seamless tiling)
    h = (
        0.45 * np.sin(3 * uu + 2 * vv)
        + 0.30 * np.cos(5 * uu - 4 * vv)
        + 0.20 * np.sin(9 * uu + 7 * vv)
        + 0.12 * np.cos(13 * uu - 11 * vv)
        + 0.08 * np.sin(21 * uu + 17 * vv)
    )
    dh_du = np.gradient(h, axis=1)
    dh_dv = np.gradient(h, axis=0)

    nx = -dh_du * 4.5
    ny = -dh_dv * 4.5
    nz = np.ones_like(nx)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz)
    nx, ny, nz = nx / norm, ny / norm, nz / norm

    normal_rgb = np.stack(
        [
            np.clip((nx * 0.5 + 0.5) * 255.0, 0, 255),
            np.clip((ny * 0.5 + 0.5) * 255.0, 0, 255),
            np.clip((nz * 0.5 + 0.5) * 255.0, 0, 255),
        ],
        axis=-1,
    ).astype(np.uint8)
    Image.fromarray(normal_rgb, mode="RGB").save(ASSETS_DIR / "waterbump.png")


def generate_drone_glb() -> None:
    """Create a valid, lightweight (<10 KB) glTF 2.0 binary (.glb) quadcopter UAV model."""
    # Unit cube (-0.5..0.5) with 24 vertices (4 per face) and 36 indices
    faces = [
        # normal, 4 corners (CCW looking from outside)
        ((0, 0, 1), [(-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (0.5, 0.5, 0.5), (-0.5, 0.5, 0.5)]),
        ((0, 0, -1), [(0.5, -0.5, -0.5), (-0.5, -0.5, -0.5), (-0.5, 0.5, -0.5), (0.5, 0.5, -0.5)]),
        ((1, 0, 0), [(0.5, -0.5, 0.5), (0.5, -0.5, -0.5), (0.5, 0.5, -0.5), (0.5, 0.5, 0.5)]),
        ((-1, 0, 0), [(-0.5, -0.5, -0.5), (-0.5, -0.5, 0.5), (-0.5, 0.5, 0.5), (-0.5, 0.5, -0.5)]),
        ((0, 1, 0), [(-0.5, 0.5, 0.5), (0.5, 0.5, 0.5), (0.5, 0.5, -0.5), (-0.5, 0.5, -0.5)]),
        ((0, -1, 0), [(-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (0.5, -0.5, 0.5), (-0.5, -0.5, 0.5)]),
    ]
    positions = []
    normals = []
    indices = []
    for fi, (norm, corners) in enumerate(faces):
        base = fi * 4
        for c in corners:
            positions.extend(c)
            normals.extend(norm)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])

    pos_bytes = struct.pack(f"<{len(positions)}f", *positions)
    nrm_bytes = struct.pack(f"<{len(normals)}f", *normals)
    idx_bytes = struct.pack(f"<{len(indices)}H", *indices)

    # Pad binary buffer to 4-byte alignment
    bin_data = bytearray()
    pos_offset = 0
    bin_data.extend(pos_bytes)
    nrm_offset = len(bin_data)
    bin_data.extend(nrm_bytes)
    idx_offset = len(bin_data)
    bin_data.extend(idx_bytes)
    while len(bin_data) % 4 != 0:
        bin_data.append(0)

    # Materials:
    # 0: Carbon fuselage (dark slate)
    # 1: PosidoniaGuard emerald arms
    # 2: Bright cyan/amber sensor & sprayer pod
    # 3: Rotor disc (translucent light cyan)
    materials = [
        {"name": "CarbonBody", "pbrMetallicRoughness": {"baseColorFactor": [0.10, 0.14, 0.18, 1.0], "metallicFactor": 0.5, "roughnessFactor": 0.4}},
        {"name": "EmeraldArm", "pbrMetallicRoughness": {"baseColorFactor": [0.06, 0.72, 0.50, 1.0], "metallicFactor": 0.25, "roughnessFactor": 0.35}},
        {"name": "SensorPod", "pbrMetallicRoughness": {"baseColorFactor": [0.96, 0.62, 0.04, 1.0], "metallicFactor": 0.3, "roughnessFactor": 0.3}, "emissiveFactor": [0.35, 0.2, 0.0]},
        {"name": "RotorDisc", "pbrMetallicRoughness": {"baseColorFactor": [0.40, 0.85, 0.95, 0.45], "metallicFactor": 0.1, "roughnessFactor": 0.2}, "alphaMode": "BLEND", "doubleSided": True},
    ]

    meshes = [
        {
            "name": f"CubeMat{m}",
            "primitives": [
                {
                    "attributes": {"POSITION": 0, "NORMAL": 1},
                    "indices": 2,
                    "material": m,
                }
            ],
        }
        for m in range(4)
    ]

    # Build quadcopter parts as child nodes of root
    # Forward direction in Babylon/glTF = +Z
    nodes = [
        {"name": "PosidoniaDrone", "children": list(range(1, 13))},
        # 1: Central fuselage
        {"name": "Fuselage", "mesh": 0, "translation": [0, 0, 0], "scale": [0.85, 0.28, 1.35]},
        # 2: Forward camera/AI edge compute nose
        {"name": "CameraNose", "mesh": 2, "translation": [0, -0.05, 0.68], "scale": [0.36, 0.22, 0.32]},
        # 3: Underside sprayer tank
        {"name": "SprayerTank", "mesh": 2, "translation": [0, -0.24, -0.05], "scale": [0.42, 0.20, 0.65]},
        # 4-7: 4 diagonal arms (X configuration)
        {"name": "ArmFL", "mesh": 1, "translation": [-0.65, 0.05, 0.65], "rotation": [0, 0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        {"name": "ArmFR", "mesh": 1, "translation": [0.65, 0.05, 0.65], "rotation": [0, -0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        {"name": "ArmRL", "mesh": 1, "translation": [-0.65, 0.05, -0.65], "rotation": [0, -0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        {"name": "ArmRR", "mesh": 1, "translation": [0.65, 0.05, -0.65], "rotation": [0, 0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        # 8-11: 4 rotor discs
        {"name": "RotorFL", "mesh": 3, "translation": [-1.15, 0.16, 1.15], "scale": [0.95, 0.03, 0.95]},
        {"name": "RotorFR", "mesh": 3, "translation": [1.15, 0.16, 1.15], "scale": [0.95, 0.03, 0.95]},
        {"name": "RotorRL", "mesh": 3, "translation": [-1.15, 0.16, -1.15], "scale": [0.95, 0.03, 0.95]},
        {"name": "RotorRR", "mesh": 3, "translation": [1.15, 0.16, -1.15], "scale": [0.95, 0.03, 0.95]},
        # 12: Top GPS mast
        {"name": "GpsMast", "mesh": 0, "translation": [0, 0.25, -0.25], "scale": [0.18, 0.22, 0.18]},
    ]

    gltf = {
        "asset": {"version": "2.0", "generator": "PosidoniaGuard-Generator"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "buffers": [{"byteLength": len(bin_data)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": pos_offset, "byteLength": len(pos_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": nrm_offset, "byteLength": len(nrm_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": idx_offset, "byteLength": len(idx_bytes), "target": 34963},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 24, "type": "VEC3", "min": [-0.5, -0.5, -0.5], "max": [0.5, 0.5, 0.5]},
            {"bufferView": 1, "componentType": 5126, "count": 24, "type": "VEC3"},
            {"bufferView": 2, "componentType": 5123, "count": 36, "type": "SCALAR"},
        ],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_data)
    glb = bytearray()
    glb.extend(struct.pack("<4sII", b"glTF", 2, total_len))
    glb.extend(struct.pack("<II", len(json_bytes), 0x4E4F534A))
    glb.extend(json_bytes)
    glb.extend(struct.pack("<II", len(bin_data), 0x004E4942))
    glb.extend(bin_data)

    out_path = MODELS_DIR / "drone.glb"
    out_path.write_bytes(glb)
    print(f"Generated {out_path} ({len(glb)} bytes)")


if __name__ == "__main__":
    ensure_dirs()
    generate_heightmap_and_mask()
    generate_water_bump()
    generate_drone_glb()
    print("All assets generated successfully.")
