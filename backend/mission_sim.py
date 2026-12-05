"""
Shared realistic Sky-to-Underwater Posidonia inspection & disinfection flight cycle.

Used both by standalone `simulate_telemetry.py` (over WebSocket /ws) and by the
FastAPI built-in Demo Mode toggle (`/api/demo/start`).
"""

from __future__ import annotations

import math
import random
from datetime import datetime, timezone
from typing import Any

from backend.geo import LAT_MAX, LAT_MIN, LON_MAX, LON_MIN, ORIGIN_LAT, ORIGIN_LON, SCALE_X, SCALE_Z
from backend.geolocation import pixel_to_gps


def clamp_to_box(lat: float, lon: float) -> tuple[float, float]:
    lat = min(max(lat, LAT_MIN + 0.004), LAT_MAX - 0.004)
    lon = min(max(lon, LON_MIN + 0.004), LON_MAX - 0.004)
    return lat, lon


class DroneMissionSimulator:
    """Generates a 32-second repeating sky -> dive -> inspect -> disinfect cycle over Gabes."""

    TARGETS = [
        # (lat, lon, status, name_prefix, cause, notes)
        (
            33.9140,
            10.1240,
            "infected",
            "Posidonia GCT Infectee",
            "Efflorescence Karenia & turbidite phosphogypse",
            "Inspectee sous l'eau par le drone — eligible epandage argile modifiee.",
        ),
        (
            33.9820,
            10.1280,
            "healthy",
            "Herbier Sain Ghannouch",
            "",
            "Herbier dense intact confirme sous l'eau — zone strictement interdite.",
        ),
        (
            33.9380,
            10.1560,
            "infected",
            "Posidonia Chenal Infectee",
            "Stress phosphorique & algues toxiques",
            "Detection sous-marine confirmee — traitement cible recommande.",
        ),
        (
            33.8710,
            10.1380,
            "healthy",
            "Herbier Cote Sud Gabes",
            "",
            "Herbier sain le long de la cote sud — zone protegee.",
        ),
        (
            34.0120,
            10.1140,
            "healthy",
            "Herbier Cote Nord Ghannouch",
            "",
            "Herbier Posidonia cotier sain en eau claire.",
        ),
    ]

    def __init__(self) -> None:
        self.step = 0
        self.alert_seq = 500
        self.pos_seq = 120
        self.prev_lat = ORIGIN_LAT
        self.prev_lon = ORIGIN_LON

    def next_tick(self) -> dict[str, Any]:
        """Return dict with telemetry, optional posidonia detection, and optional alert."""
        cycle_len = 32
        target_idx = (self.step // cycle_len) % len(self.TARGETS)
        t_lat, t_lon, t_status, t_name, t_cause, t_notes = self.TARGETS[target_idx]
        c = self.step % cycle_len

        # Compute smooth position approaching target, circling underwater, then ascending
        if c < 9:
            # Phase 1: Aerial approach from ~900m away down toward target
            frac = c / 8.0
            lat = t_lat + (1.0 - frac) * 0.0075 * math.cos(target_idx * 1.7)
            lon = t_lon + (1.0 - frac) * 0.0095 * math.sin(target_idx * 1.7)
            alt_m = 75.0 - frac * 55.0  # +75m -> +20m
            phase = "Surveillance Aerienne"
            spraying = False
        elif c < 14:
            # Phase 2: Dive through water surface (y=0) down to Posidonia meadow
            frac = (c - 9) / 4.0
            angle = frac * 0.8
            lat = t_lat + 0.0005 * math.sin(angle)
            lon = t_lon + 0.0006 * math.cos(angle)
            alt_m = 20.0 - frac * 68.0  # +20m -> -48m (dives through y=0!)
            phase = "Plongee Sous-Marine"
            spraying = False
        elif c < 23:
            # Phase 3: Underwater hover & close inspection of Posidonia plants
            frac = (c - 14) / 8.0
            angle = frac * math.pi * 2.0
            lat = t_lat + 0.00045 * math.sin(angle)
            lon = t_lon + 0.00055 * math.cos(angle)
            alt_m = -48.0 - 8.0 * math.sin(frac * math.pi)  # -48m .. -56m right above plants
            phase = "Inspection Plantes (Sous l'eau)"
            spraying = False
        elif c < 28:
            # Phase 4: Surface & targeted disinfection if infected (never over healthy!)
            frac = (c - 23) / 4.0
            lat = t_lat + 0.0004 * math.cos(frac * math.pi)
            lon = t_lon + 0.0004 * math.sin(frac * math.pi)
            if t_status == "infected":
                alt_m = -20.0 + frac * 48.0  # rises to +28m while spraying target polygon
                phase = "Epandage Remede (Zone Infectee)"
                spraying = frac > 0.35
            else:
                alt_m = -40.0 + frac * 90.0  # rises cleanly, no spraying over healthy Posidonia!
                phase = "Remontee (Herbier Sain Protege)"
                spraying = False
        else:
            # Phase 5: Climb back to aerial cruise altitude
            frac = (c - 28) / 3.0
            lat = t_lat + frac * 0.0035 * math.cos((target_idx + 1) * 1.7)
            lon = t_lon + frac * 0.0045 * math.sin((target_idx + 1) * 1.7)
            alt_m = 28.0 + frac * 47.0
            phase = "Transit Aerien"
            spraying = False

        lat, lon = clamp_to_box(lat, lon)
        dx_m = (lon - self.prev_lon) * SCALE_X
        dz_m = (lat - self.prev_lat) * SCALE_Z
        cap_deg = (math.degrees(math.atan2(dx_m, dz_m)) + 360.0) % 360.0 if self.step > 0 else 42.0
        speed_ms = min(max(math.hypot(dx_m, dz_m), 4.0), 18.0) if self.step > 0 else 8.0
        self.prev_lat, self.prev_lon = lat, lon

        telemetry = {
            "drone": {
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "alt_m": round(alt_m, 1),
                "cap_deg": round(cap_deg, 1),
                "vitesse_ms": round(speed_ms, 1),
                "phase": phase,
                "spraying": spraying,
            },
            "perf": {
                "latence_ms": round(random.uniform(15.8, 21.5), 1),
                "fps": round(random.uniform(44.0, 56.0), 1),
                "ram_mo": round(random.uniform(312.0, 345.0), 1),
                "puissance_w": round(random.uniform(6.4, 8.3), 2),
                "energie_j_par_image": round(random.uniform(0.12, 0.17), 3),
                "taille_modele_mo": 4.8,
            },
        }

        posidonia = None
        alert = None

        # At c == 18 (middle of underwater inspection), geolocate and save Posidonia detection
        if c == 18:
            self.pos_seq += 1
            det_lat, det_lon = pixel_to_gps(
                px=random.uniform(220, 292),
                py=random.uniform(220, 292),
                img_width=512,
                img_height=512,
                drone_lat=lat,
                drone_lon=lon,
                alt_m=max(abs(alt_m), 10.0),
                cap_deg=cap_deg,
            )
            det_lat, det_lon = clamp_to_box(det_lat, det_lon)
            posidonia = {
                "id": f"POS-{self.pos_seq}",
                "name": f"{t_name} #{self.pos_seq}",
                "status": t_status,
                "lat": det_lat,
                "lon": det_lon,
                "depth_m": round(random.uniform(4.5, 9.5), 1),
                "surf_ha": round(random.uniform(1.4, 3.8), 2),
                "confidence": round(random.uniform(0.88, 0.96), 2),
                "infection_cause": t_cause,
                "notes": t_notes,
                "detected_by": "Drone Sous-Marin INT8",
            }

            if t_status == "infected":
                self.alert_seq += 1
                alert = {
                    "id": f"PG-{self.alert_seq:04d}",
                    "sev": "haute",
                    "type": "Posidonia infectee (Karenia / phosphates)",
                    "src": "Drone",
                    "lat": det_lat,
                    "lon": det_lon,
                    "surf": posidonia["surf_ha"],
                    "conf": posidonia["confidence"],
                    "boat": False,
                    "t": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                }

        self.step += 1
        return {"telemetry": telemetry, "posidonia": posidonia, "alert": alert}
