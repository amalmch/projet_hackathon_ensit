"""
Generate PosidoniaGuard local static assets for the Gulf of Gabes digital twin:
  1. twin/public/assets/heightmap.png   (1024x1024, 8-bit grayscale, min=-800, max=400, sea=0)
  2. twin/public/assets/seabed_mask.png (1024x1024, RGB seabed classification mask matching Firas's 4 classes + land)
  3. twin/public/assets/waterbump.png   (512x512, seamless RGB normal map if missing)
  4. twin/public/models/drone.glb       (lightweight valid glTF 2.0 binary UAV model < 50 KB if missing)
"""

import json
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


def _fractal_noise(size: int, seed: int = 42, octaves: tuple[tuple[int, float], ...] = ((6, 0.5), (14, 0.3), (32, 0.15), (72, 0.05))) -> np.ndarray:
    """Smooth multi-octave value noise in [-1, 1] without periodic sine stripes."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((size, size), dtype=np.float32)
    total_w = 0.0
    for grid_n, weight in octaves:
        coarse = rng.uniform(-1.0, 1.0, (grid_n, grid_n)).astype(np.float32)
        coarse_img = Image.fromarray(((coarse * 0.5 + 0.5) * 255.0).astype(np.uint8))
        up = coarse_img.resize((size, size), resample=Image.Resampling.BICUBIC)
        arr = (np.asarray(up, dtype=np.float32) / 255.0) * 2.0 - 1.0
        acc += arr * weight
        total_w += weight
    return acc / max(total_w, 1e-6)


def generate_heightmap_and_mask() -> None:
    size = 1024
    xs = np.linspace(10.05, 10.25, size, dtype=np.float32)
    ys = np.linspace(34.05, 33.85, size, dtype=np.float32)
    lon, lat = np.meshgrid(xs, ys)

    # Organic Gulf of Gabes coastline from Gabes south (33.85, 10.105) north toward Ghannouch/Metouia (34.05, 10.068)
    coast_wobble = _fractal_noise(size, seed=101, octaves=((5, 0.7), (12, 0.3)))[:, 0][:, None] * 0.004
    coast_lon = (
        10.104
        - 0.18 * (lat - 33.85)
        + 0.008 * np.sin((lat - 33.85) * 16.0)
        + coast_wobble
    )
    # Gabes port / GCT industrial jetty protrusion near lat 33.908
    port_bump = 0.012 * np.exp(-((lat - 33.908) / 0.007) ** 2)
    coast_lon = coast_lon + port_bump

    dist_sea = lon - coast_lon

    fbm_bath = _fractal_noise(size, seed=7, octaves=((8, 0.45), (20, 0.3), (48, 0.18), (96, 0.07)))
    fbm_meadow = _fractal_noise(size, seed=23, octaves=((7, 0.5), (16, 0.3), (36, 0.2)))

    # Realistic shallow Gulf of Gabes continental shelf (-1m to -38m) & inland plain (+1m to +34m)
    elev_m = np.where(
        dist_sea < 0,
        np.clip((-dist_sea) * 380.0 + 1.5, 0.4, 36.0),
        -1.2 - dist_sea * 230.0 - 15.0 * (np.maximum(dist_sea - 0.05, 0.0) ** 1.25),
    )
    elev_m = elev_m + fbm_bath * 3.8

    # Dredged port channel near Gabes port
    port_channel = np.exp(-((lat - 33.908) / 0.005) ** 2) * np.where(dist_sea > 0, 1.0, 0.0)
    elev_m = elev_m - 4.2 * port_channel

    y_scene = np.clip(elev_m * 10.0, -800.0, 400.0)
    hm_u8 = np.clip(((y_scene + 800.0) / 1200.0) * 255.0, 0, 255).astype(np.uint8)
    hm_img = Image.fromarray(hm_u8).filter(ImageFilter.GaussianBlur(radius=1.2))
    hm_img.save(ASSETS_DIR / "heightmap.png")

    # Organic 4-class seabed mask (Firas segmentation colors + coastal mainland)
    rgb = np.zeros((size, size, 3), dtype=np.uint8)

    # Class 0: Sable (natural warm Mediterranean sand)
    rgb[:, :] = [196, 182, 146]

    # Class 3: Roche (deep underwater rocky outcrops)
    rock_mask = (elev_m < -22.0) & (fbm_bath > 0.22)
    rgb[rock_mask] = [82, 98, 114]

    # Distance from GCT industrial complex outfall (~33.905, 10.106)
    gct_dist = np.sqrt(((lat - 33.905) * 1.0) ** 2 + ((lon - 10.106) * 0.85) ** 2)
    plume_shape = gct_dist + fbm_meadow * 0.008

    # Class 1: Herbier sain (Healthy Posidonia oceanica meadows in shallow clear waters -2m..-20m)
    healthy_posidonia = (
        (elev_m <= -1.8)
        & (elev_m >= -21.0)
        & (plume_shape > 0.030)
        & (fbm_meadow > -0.14)
    )
    rgb[healthy_posidonia] = [28, 152, 90]

    # Class 2: Matte morte / zone touchee par phosphogypse (radiating from GCT outfall)
    dead_matte = (
        (elev_m < -0.5)
        & (elev_m >= -24.0)
        & (
            ((plume_shape <= 0.035) & (plume_shape > 0.014))
            | ((fbm_meadow < -0.34) & (elev_m >= -18.0) & (plume_shape < 0.06))
        )
    )
    rgb[dead_matte] = [138, 104, 72]

    # High-turbidity phosphogypsum plume near GCT outfall
    plume = (elev_m < -0.2) & (plume_shape <= 0.017)
    rgb[plume] = [174, 142, 94]

    # Mainland Gabes (above sea level)
    land = elev_m >= 0.0
    rgb[land] = [210, 194, 160]
    urban = land & (lat >= 33.86) & (lat <= 33.93) & (dist_sea > -0.028)
    rgb[urban] = [158, 154, 148]

    mask_img = Image.fromarray(rgb).filter(ImageFilter.GaussianBlur(radius=1.0))
    mask_img.save(ASSETS_DIR / "seabed_mask.png")


def generate_water_bump() -> None:
    out_path = ASSETS_DIR / "waterbump.png"
    if out_path.exists():
        return
    size = 512
    u = np.linspace(0, 2 * np.pi, size, endpoint=False, dtype=np.float32)
    v = np.linspace(0, 2 * np.pi, size, endpoint=False, dtype=np.float32)
    uu, vv = np.meshgrid(u, v)
    h = (
        0.45 * np.sin(3 * uu + 2 * vv)
        + 0.30 * np.cos(5 * uu - 4 * vv)
        + 0.20 * np.sin(9 * uu + 7 * vv)
        + 0.12 * np.cos(13 * uu - 11 * vv)
    )
    dh_du = np.gradient(h, axis=1)
    dh_dv = np.gradient(h, axis=0)
    nx = -dh_du * 4.5
    ny = -dh_dv * 4.5
    nz = np.ones_like(nx)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz)
    normal_rgb = np.stack(
        [
            np.clip((nx / norm * 0.5 + 0.5) * 255.0, 0, 255),
            np.clip((ny / norm * 0.5 + 0.5) * 255.0, 0, 255),
            np.clip((nz / norm * 0.5 + 0.5) * 255.0, 0, 255),
        ],
        axis=-1,
    ).astype(np.uint8)
    Image.fromarray(normal_rgb).save(out_path)


def generate_drone_glb() -> None:
    out_path = MODELS_DIR / "drone.glb"
    if out_path.exists():
        return
    faces = [
        ((0, 0, 1), [(-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (0.5, 0.5, 0.5), (-0.5, 0.5, 0.5)]),
        ((0, 0, -1), [(0.5, -0.5, -0.5), (-0.5, -0.5, -0.5), (-0.5, 0.5, -0.5), (0.5, 0.5, -0.5)]),
        ((1, 0, 0), [(0.5, -0.5, 0.5), (0.5, -0.5, -0.5), (0.5, 0.5, -0.5), (0.5, 0.5, 0.5)]),
        ((-1, 0, 0), [(-0.5, -0.5, -0.5), (-0.5, -0.5, 0.5), (-0.5, 0.5, 0.5), (-0.5, 0.5, -0.5)]),
        ((0, 1, 0), [(-0.5, 0.5, 0.5), (0.5, 0.5, 0.5), (0.5, 0.5, -0.5), (-0.5, 0.5, -0.5)]),
        ((0, -1, 0), [(-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (0.5, -0.5, 0.5), (-0.5, -0.5, 0.5)]),
    ]
    positions, normals, indices = [], [], []
    for fi, (norm, corners) in enumerate(faces):
        base = fi * 4
        for c in corners:
            positions.extend(c)
            normals.extend(norm)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])

    pos_bytes = struct.pack(f"<{len(positions)}f", *positions)
    nrm_bytes = struct.pack(f"<{len(normals)}f", *normals)
    idx_bytes = struct.pack(f"<{len(indices)}H", *indices)

    bin_data = bytearray()
    pos_offset = 0
    bin_data.extend(pos_bytes)
    nrm_offset = len(bin_data)
    bin_data.extend(nrm_bytes)
    idx_offset = len(bin_data)
    bin_data.extend(idx_bytes)
    while len(bin_data) % 4 != 0:
        bin_data.append(0)

    materials = [
        {"name": "CarbonBody", "pbrMetallicRoughness": {"baseColorFactor": [0.10, 0.14, 0.18, 1.0], "metallicFactor": 0.5, "roughnessFactor": 0.4}},
        {"name": "EmeraldArm", "pbrMetallicRoughness": {"baseColorFactor": [0.06, 0.72, 0.50, 1.0], "metallicFactor": 0.25, "roughnessFactor": 0.35}},
        {"name": "SensorPod", "pbrMetallicRoughness": {"baseColorFactor": [0.96, 0.62, 0.04, 1.0], "metallicFactor": 0.3, "roughnessFactor": 0.3}, "emissiveFactor": [0.35, 0.2, 0.0]},
        {"name": "RotorDisc", "pbrMetallicRoughness": {"baseColorFactor": [0.40, 0.85, 0.95, 0.45], "metallicFactor": 0.1, "roughnessFactor": 0.2}, "alphaMode": "BLEND", "doubleSided": True},
    ]
    meshes = [{"name": f"CubeMat{m}", "primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "material": m}]} for m in range(4)]
    nodes = [
        {"name": "PosidoniaDrone", "children": list(range(1, 13))},
        {"name": "Fuselage", "mesh": 0, "translation": [0, 0, 0], "scale": [0.85, 0.28, 1.35]},
        {"name": "CameraNose", "mesh": 2, "translation": [0, -0.05, 0.68], "scale": [0.36, 0.22, 0.32]},
        {"name": "SprayerTank", "mesh": 2, "translation": [0, -0.24, -0.05], "scale": [0.42, 0.20, 0.65]},
        {"name": "ArmFL", "mesh": 1, "translation": [-0.65, 0.05, 0.65], "rotation": [0, 0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        {"name": "ArmFR", "mesh": 1, "translation": [0.65, 0.05, 0.65], "rotation": [0, -0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        {"name": "ArmRL", "mesh": 1, "translation": [-0.65, 0.05, -0.65], "rotation": [0, -0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        {"name": "ArmRR", "mesh": 1, "translation": [0.65, 0.05, -0.65], "rotation": [0, 0.3826834, 0, 0.9238795], "scale": [0.12, 0.09, 1.65]},
        {"name": "RotorFL", "mesh": 3, "translation": [-1.15, 0.16, 1.15], "scale": [0.95, 0.03, 0.95]},
        {"name": "RotorFR", "mesh": 3, "translation": [1.15, 0.16, 1.15], "scale": [0.95, 0.03, 0.95]},
        {"name": "RotorRL", "mesh": 3, "translation": [-1.15, 0.16, -1.15], "scale": [0.95, 0.03, 0.95]},
        {"name": "RotorRR", "mesh": 3, "translation": [1.15, 0.16, -1.15], "scale": [0.95, 0.03, 0.95]},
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
    out_path.write_bytes(glb)


if __name__ == "__main__":
    ensure_dirs()
    generate_heightmap_and_mask()
    generate_water_bump()
    generate_drone_glb()
    print("Generated organic fractal heightmap.png and seabed_mask.png.")
