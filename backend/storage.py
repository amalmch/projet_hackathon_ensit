"""SQLite persistence for Posidonia plant coordinates, pollution alerts, and disinfection missions."""

from __future__ import annotations

import json
import math
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DB_PATH = Path(__file__).resolve().parent / "posidoniaguard.db"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _connect() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS posidonia_sites (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('healthy', 'infected', 'dead_matte', 'disinfected')),
                lat REAL NOT NULL,
                lon REAL NOT NULL,
                depth_m REAL NOT NULL DEFAULT 6.0,
                surf_ha REAL NOT NULL DEFAULT 1.5,
                confidence REAL NOT NULL DEFAULT 0.90,
                infection_cause TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                detected_by TEXT DEFAULT 'Drone',
                detected_at TEXT NOT NULL,
                disinfected_at TEXT DEFAULT NULL
            );

            CREATE TABLE IF NOT EXISTS alerts (
                id TEXT PRIMARY KEY,
                sev TEXT NOT NULL,
                type TEXT NOT NULL,
                src TEXT NOT NULL,
                lat REAL NOT NULL,
                lon REAL NOT NULL,
                surf REAL NOT NULL,
                conf REAL NOT NULL,
                boat INTEGER NOT NULL DEFAULT 0,
                t TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active'
            );

            CREATE TABLE IF NOT EXISTS missions (
                mission TEXT PRIMARY KEY,
                alerte TEXT NOT NULL,
                remede TEXT NOT NULL,
                zone_json TEXT NOT NULL,
                zones_interdites TEXT NOT NULL DEFAULT 'herbier_mask_v3.geojson',
                dose_l_par_ha REAL NOT NULL DEFAULT 0.0,
                valide_par TEXT NOT NULL,
                t TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'validated'
            );
            """
        )

        count = conn.execute("SELECT COUNT(*) FROM posidonia_sites").fetchone()[0]
        if count == 0:
            _seed_initial_data(conn)
        elif count > 80:
            _dedupe_excess_sites(conn)


def _dedupe_excess_sites(conn: sqlite3.Connection, min_dist_m: float = 450.0) -> None:
    """Keep baseline POS-001..POS-005 and prune overly dense auto-scanned duplicates."""
    rows = conn.execute("SELECT * FROM posidonia_sites ORDER BY detected_at ASC, id ASC").fetchall()
    kept: list[tuple[float, float]] = []
    to_delete: list[str] = []
    for r in rows:
        lat, lon = float(r["lat"]), float(r["lon"])
        is_baseline = str(r["id"]).startswith("POS-00") and len(str(r["id"])) == 7
        if is_baseline:
            kept.append((lat, lon))
            continue
        too_close = any(
            math.hypot((lon - klon) * 92439.0, (lat - klat) * 110922.0) < min_dist_m
            for klat, klon in kept
        )
        if too_close:
            to_delete.append(r["id"])
        else:
            kept.append((lat, lon))
    if to_delete:
        conn.executemany("DELETE FROM posidonia_sites WHERE id = ?", [(sid,) for sid in to_delete])
        conn.commit()


def reset_posidonia_sites() -> list[dict[str, Any]]:
    with _connect() as conn:
        conn.execute("DELETE FROM posidonia_sites")
        conn.execute("DELETE FROM alerts")
        conn.commit()
        _seed_initial_data(conn)
    return list_posidonia_sites()


def _seed_initial_data(conn: sqlite3.Connection) -> None:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    initial_sites = [
        (
            "POS-001",
            "Herbier Nord Ghannouch",
            "healthy",
            33.9820,
            10.1280,
            5.4,
            12.5,
            0.95,
            "",
            "Dense healthy Posidonia oceanica meadow — strict no-spray zone.",
            "Sentinel-2 + Drone",
            now,
            None,
        ),
        (
            "POS-002",
            "Herbier Gabes-Sud Sain",
            "healthy",
            33.8680,
            10.1420,
            7.2,
            9.8,
            0.93,
            "",
            "Intact Posidonia bed serving as fish nursery.",
            "Drone",
            now,
            None,
        ),
        (
            "POS-003",
            "Zone GCT Phosphogypse Alpha",
            "infected",
            33.9140,
            10.1240,
            4.8,
            3.6,
            0.89,
            "Karenia selliformis bloom & phosphate stress",
            "Epiphyte stress & toxic algal bloom adjacent to seagrass edge. Eligible for targeted modified-clay treatment.",
            "Drone",
            now,
            None,
        ),
        (
            "POS-004",
            "Matte Morte Emissaire GCT",
            "dead_matte",
            33.9045,
            10.1120,
            3.2,
            6.4,
            0.94,
            "Phosphogypsum acidic discharge",
            "Degraded dead matte near industrial outfall — water sampling & authority alert only.",
            "Drone",
            now,
            None,
        ),
        (
            "POS-005",
            "Herbier Chenal Est (Infecte)",
            "infected",
            33.9380,
            10.1560,
            9.1,
            2.9,
            0.87,
            "Nutrient-driven algal bloom",
            "Requires disinfection mission outside healthy meadow buffer.",
            "Drone",
            now,
            None,
        ),
    ]
    conn.executemany(
        """
        INSERT INTO posidonia_sites
        (id, name, status, lat, lon, depth_m, surf_ha, confidence, infection_cause, notes, detected_by, detected_at, disinfected_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        initial_sites,
    )

    initial_alerts = [
        ("PG-0412", "haute", "Efflorescence d'algues (Karenia)", "Drone", 33.9140, 10.1240, 3.6, 0.89, 0, now, "active"),
        ("PG-0413", "critique", "Panache phosphogypse (GCT)", "Drone", 33.9045, 10.1120, 6.4, 0.94, 0, now, "active"),
        ("PG-0414", "moyenne", "Cicatrice de chalutage", "Drone", 33.9560, 10.1720, 2.1, 0.86, 1, now, "active"),
    ]
    conn.executemany(
        """
        INSERT INTO alerts (id, sev, type, src, lat, lon, surf, conf, boat, t, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        initial_alerts,
    )
    conn.commit()


def list_posidonia_sites() -> list[dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM posidonia_sites ORDER BY detected_at DESC, id DESC").fetchall()
        return [dict(r) for r in rows]


def upsert_posidonia_site(site: dict[str, Any]) -> dict[str, Any]:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    site_id = site.get("id") or f"POS-{int(datetime.now(timezone.utc).timestamp() * 1000) % 1000000:06d}"
    with _connect() as conn:
        existing = conn.execute("SELECT * FROM posidonia_sites WHERE id = ?", (site_id,)).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE posidonia_sites
                SET name=?, status=?, lat=?, lon=?, depth_m=?, surf_ha=?, confidence=?,
                    infection_cause=?, notes=?, detected_by=?, disinfected_at=?
                WHERE id=?
                """,
                (
                    site.get("name", existing["name"]),
                    site.get("status", existing["status"]),
                    float(site.get("lat", existing["lat"])),
                    float(site.get("lon", existing["lon"])),
                    float(site.get("depth_m", existing["depth_m"])),
                    float(site.get("surf_ha", existing["surf_ha"])),
                    float(site.get("confidence", existing["confidence"])),
                    site.get("infection_cause", existing["infection_cause"]),
                    site.get("notes", existing["notes"]),
                    site.get("detected_by", existing["detected_by"]),
                    site.get("disinfected_at", existing["disinfected_at"]),
                    site_id,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO posidonia_sites
                (id, name, status, lat, lon, depth_m, surf_ha, confidence, infection_cause, notes, detected_by, detected_at, disinfected_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    site_id,
                    site.get("name", f"Posidonia {site_id}"),
                    site.get("status", "healthy"),
                    float(site["lat"]),
                    float(site["lon"]),
                    float(site.get("depth_m", 6.0)),
                    float(site.get("surf_ha", 1.2)),
                    float(site.get("confidence", 0.90)),
                    site.get("infection_cause", ""),
                    site.get("notes", ""),
                    site.get("detected_by", "Drone"),
                    site.get("detected_at", now),
                    site.get("disinfected_at"),
                ),
            )
        conn.commit()
        row = conn.execute("SELECT * FROM posidonia_sites WHERE id = ?", (site_id,)).fetchone()
        return dict(row)


def update_posidonia_status(site_id: str, status: str, notes: str | None = None) -> dict[str, Any] | None:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    disinfected_at = now if status == "disinfected" else None
    with _connect() as conn:
        existing = conn.execute("SELECT * FROM posidonia_sites WHERE id = ?", (site_id,)).fetchone()
        if not existing:
            return None
        conn.execute(
            """
            UPDATE posidonia_sites
            SET status = ?,
                notes = COALESCE(?, notes),
                disinfected_at = COALESCE(?, disinfected_at)
            WHERE id = ?
            """,
            (status, notes, disinfected_at, site_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM posidonia_sites WHERE id = ?", (site_id,)).fetchone()
        return dict(row)


def delete_posidonia_site(site_id: str) -> bool:
    with _connect() as conn:
        cur = conn.execute("DELETE FROM posidonia_sites WHERE id = ?", (site_id,))
        conn.commit()
        return cur.rowcount > 0


def list_alerts() -> list[dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM alerts ORDER BY t DESC, id DESC LIMIT 200").fetchall()
        result = []
        for r in rows:
            d = dict(r)
            d["boat"] = bool(d["boat"])
            result.append(d)
        return result


def save_alert(alert: dict[str, Any]) -> dict[str, Any]:
    with _connect() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO alerts (id, sev, type, src, lat, lon, surf, conf, boat, t, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                alert["id"],
                alert["sev"],
                alert["type"],
                alert.get("src", "Drone"),
                float(alert["lat"]),
                float(alert["lon"]),
                float(alert["surf"]),
                float(alert["conf"]),
                1 if alert.get("boat") else 0,
                alert["t"],
                alert.get("status", "active"),
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM alerts WHERE id = ?", (alert["id"],)).fetchone()
        d = dict(row)
        d["boat"] = bool(d["boat"])
        return d


def list_missions() -> list[dict[str, Any]]:
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM missions ORDER BY t DESC").fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["zone"] = json.loads(d.pop("zone_json"))
            out.append(d)
        return out


def _point_in_polygon(lat: float, lon: float, polygon: list[list[float]]) -> bool:
    inside = False
    n = len(polygon)
    if n < 3:
        return False
    j = n - 1
    for i in range(n):
        yi, xi = polygon[i][0], polygon[i][1]
        yj, xj = polygon[j][0], polygon[j][1]
        if ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def create_mission(mission_data: dict[str, Any]) -> dict[str, Any]:
    """Validate and store a targeted disinfection mission, checking no-spray healthy Posidonia zones."""
    zone = mission_data["zone"]
    with _connect() as conn:
        healthy_sites = conn.execute(
            "SELECT id, name, lat, lon FROM posidonia_sites WHERE status = 'healthy'"
        ).fetchall()

        conflicts = []
        for s in healthy_sites:
            if _point_in_polygon(s["lat"], s["lon"], zone):
                conflicts.append({"id": s["id"], "name": s["name"], "lat": s["lat"], "lon": s["lon"]})

        if conflicts:
            raise ValueError(
                f"Safety barrier triggered: spray polygon overlaps healthy Posidonia zone(s): "
                + ", ".join(c["name"] for c in conflicts)
            )

        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        mission_id = mission_data.get("mission") or f"M-{int(datetime.now(timezone.utc).timestamp()) % 10000:04d}"
        t_val = mission_data.get("t", now)

        conn.execute(
            """
            INSERT OR REPLACE INTO missions
            (mission, alerte, remede, zone_json, zones_interdites, dose_l_par_ha, valide_par, t, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                mission_id,
                mission_data["alerte"],
                mission_data["remede"],
                json.dumps(zone),
                mission_data.get("zones_interdites", "herbier_mask_v3.geojson"),
                float(mission_data.get("dose_l_par_ha", 12.0)),
                mission_data.get("valide_par", "operateur_1"),
                t_val,
                mission_data.get("status", "validated"),
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM missions WHERE mission = ?", (mission_id,)).fetchone()
        d = dict(row)
        d["zone"] = json.loads(d.pop("zone_json"))
        return d


def complete_mission(mission_id: str) -> dict[str, Any] | None:
    """Mark a disinfection mission completed and transition infected Posidonia sites inside/near its zone to disinfected."""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with _connect() as conn:
        row = conn.execute("SELECT * FROM missions WHERE mission = ?", (mission_id,)).fetchone()
        if not row:
            return None
        zone = json.loads(row["zone_json"])
        conn.execute("UPDATE missions SET status = 'completed' WHERE mission = ?", (mission_id,))
        conn.execute("UPDATE alerts SET status = 'mitigated' WHERE id = ?", (row["alerte"],))

        # Compute centroid of spray polygon to also catch nearby infected points within ~350m
        c_lat = sum(p[0] for p in zone) / len(zone)
        c_lon = sum(p[1] for p in zone) / len(zone)
        infected = conn.execute("SELECT * FROM posidonia_sites WHERE status = 'infected'").fetchall()
        updated_sites = []
        for s in infected:
            dist_m = math.hypot((s["lon"] - c_lon) * 92439, (s["lat"] - c_lat) * 110922)
            if _point_in_polygon(s["lat"], s["lon"], zone) or dist_m <= 350.0:
                conn.execute(
                    "UPDATE posidonia_sites SET status = 'disinfected', disinfected_at = ? WHERE id = ?",
                    (now, s["id"]),
                )
                updated_sites.append(s["id"])

        conn.commit()
        updated_row = conn.execute("SELECT * FROM missions WHERE mission = ?", (mission_id,)).fetchone()
        d = dict(updated_row)
        d["zone"] = json.loads(d.pop("zone_json"))
        d["updated_sites"] = updated_sites
        return d
