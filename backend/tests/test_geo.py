"""Unit tests for shared GPS projection, pixel-to-GPS geolocation, and FastAPI endpoints."""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.geo import ORIGIN_LAT, ORIGIN_LON, gps_to_scene, in_bbox, scene_to_gps
from backend.geolocation import pixel_to_gps
from backend.main import app


def test_gps_to_scene_origin():
    x, y, z = gps_to_scene(ORIGIN_LAT, ORIGIN_LON, 60.0)
    assert abs(x) < 1e-6
    assert abs(z) < 1e-6
    assert y == 60.0


def test_gps_roundtrip():
    lat, lon, alt = 33.9876, 10.1842, 75.5
    x, y, z = gps_to_scene(lat, lon, alt)
    lat2, lon2, alt2 = scene_to_gps(x, y, z)
    assert abs(lat - lat2) < 1e-7
    assert abs(lon - lon2) < 1e-7
    assert abs(alt - alt2) < 1e-7


def test_pixel_to_gps_nadir_center():
    # Center pixel at nadir (-90 deg) must map directly below the drone
    lat, lon = pixel_to_gps(
        px=256,
        py=256,
        img_width=512,
        img_height=512,
        drone_lat=33.95,
        drone_lon=10.15,
        alt_m=60.0,
        cap_deg=42.0,
    )
    assert abs(lat - 33.95) < 1e-6
    assert abs(lon - 10.15) < 1e-6


def test_pixel_to_gps_heading_offset():
    # Top center pixel (py=0) with drone heading North (0 deg) should be north of drone
    lat_n, lon_n = pixel_to_gps(256, 0, 512, 512, 33.95, 10.15, 100.0, cap_deg=0.0)
    assert lat_n > 33.95
    assert abs(lon_n - 10.15) < 1e-6

    # Top center pixel with drone heading East (90 deg) should be east of drone
    lat_e, lon_e = pixel_to_gps(256, 0, 512, 512, 33.95, 10.15, 100.0, cap_deg=90.0)
    assert lon_e > 10.15
    assert abs(lat_e - 33.95) < 1e-6


def test_bbox_check():
    assert in_bbox(33.95, 10.15) is True
    assert in_bbox(33.80, 10.15) is False


def test_api_posidonia_and_mission_safety():
    with TestClient(app) as client:
        res = client.get("/api/posidonia")
        assert res.status_code == 200
        sites = res.json()
        assert len(sites) >= 4

        # Try creating a disinfection mission that overlaps healthy POS-001 (33.9820, 10.1280) -> must be blocked!
        bad_mission = {
            "alerte": "PG-0412",
            "remede": "argile_modifiee",
            "zone": [
                [33.985, 10.125],
                [33.985, 10.131],
                [33.979, 10.131],
                [33.979, 10.125],
            ],
            "valide_par": "operateur_1",
        }
        res_bad = client.post("/api/missions", json=bad_mission)
        assert res_bad.status_code == 409

        # Valid disinfection zone around infected POS-003 (33.9140, 10.1240)
        good_mission = {
            "alerte": "PG-0412",
            "remede": "argile_modifiee",
            "zone": [
                [33.916, 10.122],
                [33.916, 10.126],
                [33.912, 10.126],
                [33.912, 10.122],
            ],
            "valide_par": "operateur_1",
        }
        res_good = client.post("/api/missions", json=good_mission)
        assert res_good.status_code == 201 or res_good.status_code == 200
        mission_id = res_good.json()["mission"]

        # Export GeoJSON
        res_geo = client.get("/api/posidonia/export.geojson")
        assert res_geo.status_code == 200
        assert res_geo.json()["type"] == "FeatureCollection"

        # Clean up test mission status check
        assert mission_id.startswith("M-")


def test_drone_dive_cycle_and_demo_endpoints():
    from backend.mission_sim import DroneMissionSimulator

    sim = DroneMissionSimulator()
    alts = []
    detections = []
    for _ in range(32):
        tick = sim.next_tick()
        alts.append(tick["telemetry"]["drone"]["alt_m"])
        if tick["posidonia"]:
            detections.append(tick["posidonia"])

    assert max(alts) < 0.0  # Swims continuously underwater
    assert min(alts) < -30.0  # Inspects Posidonia meadows near seabed
    assert len(detections) >= 1

    with TestClient(app) as client:
        res_start = client.post("/api/demo/start")
        assert res_start.status_code == 200
        assert res_start.json()["running"] is True
        res_stop = client.post("/api/demo/stop")
        assert res_stop.status_code == 200
        assert res_stop.json()["running"] is False


def test_coastal_geolocate_scan_and_land_guard():
    with TestClient(app) as client:
        # Inland Gabes mainland (lon 10.06, lat 33.90) -> must report in_water=False
        res_land = client.post(
            "/api/geolocate/scan",
            json={
                "drone_lat": 33.90,
                "drone_lon": 10.06,
                "alt_m": 40.0,
                "cap_deg": 0.0,
                "force": True,
            },
        )
        assert res_land.status_code == 200
        assert res_land.json()["in_water"] is False
        assert res_land.json()["saved"] is False

        # Coastal water (lon 10.145, lat 33.99) -> force scan saves GPS coordinates
        res_sea = client.post(
            "/api/geolocate/scan",
            json={
                "drone_lat": 33.99,
                "drone_lon": 10.145,
                "alt_m": -35.0,
                "cap_deg": 45.0,
                "force": True,
            },
        )
        assert res_sea.status_code == 200
        body = res_sea.json()
        assert body["in_water"] is True
        assert body["detected"] is True
        assert body["saved"] is True
        assert body["site"]["id"].startswith("POS-GPS-")

