"""Mémoire de la plateforme (SQLite) : zones d'herbier, passages du drone, alertes.
C'est la « mémoire » que l'agent n8n interroge pour savoir où envoyer le drone."""
from __future__ import annotations

import json
import math
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from . import config as C

SCHEMA = """
CREATE TABLE IF NOT EXISTS zones(id INTEGER PRIMARY KEY, nom TEXT, lat REAL, lon REAL, rayon_m REAL,
  origine TEXT, note TEXT, cree_le TEXT);
CREATE TABLE IF NOT EXISTS passages(id INTEGER PRIMARY KEY, zone_id INTEGER, t TEXT, lat REAL, lon REAL,
  image TEXT, image_annotee TEXT, sst REAL, analyse TEXT, comparaison TEXT);
CREATE TABLE IF NOT EXISTS alertes(id INTEGER PRIMARY KEY, type TEXT, gravite TEXT, zone_id INTEGER, lat REAL,
  lon REAL, t TEXT, message TEXT, action TEXT, statut TEXT, details TEXT);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def dist_m(lat1, lon1, lat2, lon2) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


class _Res:
    """Résultat déjà lu, pour ne jamais garder un curseur ouvert hors du verrou."""
    def __init__(self, cur):
        self.rows = cur.fetchall() if cur.description else []
        self.lastrowid = cur.lastrowid

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return self.rows

    def __iter__(self):
        return iter(self.rows)


class _DB:
    """Connexion SQLite partagée entre les fils de FastAPI (et les appels simultanés de n8n) : un verrou."""
    def __init__(self, path):
        self._c = sqlite3.connect(path, check_same_thread=False)
        self._c.row_factory = sqlite3.Row
        self._lock = threading.RLock()

    def execute(self, q, args=()):
        with self._lock:
            return _Res(self._c.execute(q, args))

    def executescript(self, s):
        with self._lock:
            self._c.executescript(s)

    def commit(self):
        with self._lock:
            self._c.commit()


class Store:
    def __init__(self, path: str = C.DB_PATH):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = _DB(path)
        self.db.executescript(SCHEMA)

    # ---- zones
    def add_zone(self, nom, lat, lon, rayon_m=C.ZONE_RADIUS_M, origine="detection", note="") -> int:
        cur = self.db.execute("INSERT INTO zones(nom,lat,lon,rayon_m,origine,note,cree_le) VALUES(?,?,?,?,?,?,?)",
                              (nom, lat, lon, rayon_m, origine, note, now()))
        self.db.commit()
        return cur.lastrowid

    def zones(self) -> list[dict]:
        return [dict(r) for r in self.db.execute("SELECT * FROM zones ORDER BY id")]

    def zone(self, zid: int) -> dict | None:
        r = self.db.execute("SELECT * FROM zones WHERE id=?", (zid,)).fetchone()
        return dict(r) if r else None

    def nearest_zone(self, lat, lon) -> dict | None:
        best, bd = None, 1e18
        for z in self.zones():
            d = dist_m(lat, lon, z["lat"], z["lon"])
            if d <= z["rayon_m"] and d < bd:
                best, bd = z, d
        return best

    # ---- passages
    def add_passage(self, zone_id, lat, lon, image, image_annotee, sst, analyse, comparaison, t=None) -> int:
        cur = self.db.execute("INSERT INTO passages(zone_id,t,lat,lon,image,image_annotee,sst,analyse,comparaison) VALUES(?,?,?,?,?,?,?,?,?)",
                              (zone_id, t or now(), lat, lon, image, image_annotee, sst, json.dumps(analyse), json.dumps(comparaison)))
        self.db.commit()
        return cur.lastrowid

    def passages(self, zone_id) -> list[dict]:
        rows = self.db.execute("SELECT * FROM passages WHERE zone_id=? ORDER BY t, id", (zone_id,)).fetchall()
        return [dict(r, analyse=json.loads(r["analyse"]), comparaison=json.loads(r["comparaison"] or "null")) for r in rows]

    def last_passage(self, zone_id) -> dict | None:
        p = self.passages(zone_id)
        return p[-1] if p else None

    def due_checkups(self, days=C.CHECKUP_DAYS, ref: datetime | None = None) -> list[dict]:
        ref = ref or datetime.now(timezone.utc)
        out = []
        for z in self.zones():
            last = self.last_passage(z["id"])
            age = None if not last else (ref - datetime.fromisoformat(last["t"])).days
            if last is None or age >= days:
                out.append(dict(z, jours_depuis_dernier_passage=age))
        return out

    # ---- alertes
    def add_alert(self, a: dict) -> int:
        cur = self.db.execute("INSERT INTO alertes(type,gravite,zone_id,lat,lon,t,message,action,statut,details) VALUES(?,?,?,?,?,?,?,?,?,?)",
                              (a["type"], a["gravite"], a.get("zone_id"), a.get("lat"), a.get("lon"), a.get("t", now()),
                               a["message"], a.get("action"), a.get("statut", "ouverte"), json.dumps(a.get("details", {}))))
        self.db.commit()
        return cur.lastrowid

    def alerts(self, statut: str | None = None) -> list[dict]:
        q, args = "SELECT * FROM alertes", ()
        if statut:
            q, args = q + " WHERE statut=?", (statut,)
        return [dict(r, details=json.loads(r["details"] or "{}")) for r in self.db.execute(q + " ORDER BY id DESC", args)]

    def set_alert_status(self, aid: int, statut: str, note: str = "") -> dict | None:
        self.db.execute("UPDATE alertes SET statut=?, details=json_set(COALESCE(details,'{}'),'$.note',?) WHERE id=?", (statut, note, aid))
        self.db.commit()
        r = self.db.execute("SELECT * FROM alertes WHERE id=?", (aid,)).fetchone()
        return dict(r) if r else None
