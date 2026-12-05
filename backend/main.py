"""
PosidoniaGuard FastAPI Server & WebSocket Hub.

- WebSocket /ws: broadcasts exact dossier contract JSON for telemetry and alerts,
  plus Posidonia detection & disinfection mission updates.
- REST /api/posidonia: persistent geolocation store for detected Posidonia plants.
- REST /api/missions: human-in-the-loop disinfection mission planning & validation
  with healthy-seagrass no-spray safety barrier.
"""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend.geo import GEO_CONSTANTS, gps_to_scene, in_bbox
from backend.geolocation import pixel_to_gps
from backend.mission_sim import DroneMissionSimulator
from backend.storage import (
    complete_mission,
    create_mission,
    delete_posidonia_site,
    init_db,
    list_alerts,
    list_missions,
    list_posidonia_sites,
    save_alert,
    update_posidonia_status,
    upsert_posidonia_site,
)


class ConnectionManager:
    def __init__(self) -> None:
        self.active: set[WebSocket] = set()
        self.last_telemetry: dict[str, Any] | None = None

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.active.add(ws)
        if self.last_telemetry is not None:
            await ws.send_json(self.last_telemetry)

    def disconnect(self, ws: WebSocket) -> None:
        self.active.discard(ws)

    async def broadcast(self, payload: dict[str, Any], exclude: WebSocket | None = None) -> None:
        dead: list[WebSocket] = []
        for ws in list(self.active):
            if ws is exclude:
                continue
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.active.discard(ws)


manager = ConnectionManager()
demo_task: asyncio.Task | None = None


async def _run_demo_loop() -> None:
    sim = DroneMissionSimulator()
    while True:
        tick = sim.next_tick()
        manager.last_telemetry = tick["telemetry"]
        await manager.broadcast(tick["telemetry"])

        if tick["posidonia"]:
            saved = upsert_posidonia_site(tick["posidonia"])
            await manager.broadcast({"posidonia": saved})

        if tick["alert"]:
            saved_alert = save_alert(tick["alert"])
            await manager.broadcast(saved_alert)

        await asyncio.sleep(1.0)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield
    if demo_task and not demo_task.done():
        demo_task.cancel()


app = FastAPI(title="PosidoniaGuard API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class DroneTelemetry(BaseModel):
    lat: float
    lon: float
    alt_m: float
    cap_deg: float
    vitesse_ms: float
    phase: str | None = None
    spraying: bool = False


class PerfMetrics(BaseModel):
    latence_ms: float = 0
    fps: float = 0
    ram_mo: float = 0
    puissance_w: float = 0
    energie_j_par_image: float = 0
    taille_modele_mo: float = 0


class TelemetryPacket(BaseModel):
    drone: DroneTelemetry
    perf: PerfMetrics


class AlertPacket(BaseModel):
    id: str
    sev: str
    type: str
    src: str = "Drone"
    lat: float
    lon: float
    surf: float
    conf: float
    boat: bool = False
    t: str


class PosidoniaCreate(BaseModel):
    id: str | None = None
    name: str | None = None
    status: str = Field(default="healthy", pattern="^(healthy|infected|dead_matte|disinfected)$")
    lat: float
    lon: float
    depth_m: float = 6.0
    surf_ha: float = 1.2
    confidence: float = 0.90
    infection_cause: str = ""
    notes: str = ""
    detected_by: str = "Drone"


class PosidoniaPatch(BaseModel):
    status: str = Field(pattern="^(healthy|infected|dead_matte|disinfected)$")
    notes: str | None = None


class MissionCreate(BaseModel):
    mission: str | None = None
    alerte: str
    remede: str = "argile_modifiee"
    zone: list[list[float]]
    zones_interdites: str = "herbier_mask_v3.geojson"
    dose_l_par_ha: float = 12.0
    valide_par: str = "operateur_1"
    t: str | None = None


class GeolocateRequest(BaseModel):
    px: float
    py: float
    img_width: int = 512
    img_height: int = 512
    drone_lat: float
    drone_lon: float
    alt_m: float
    cap_deg: float
    fov_h_deg: float = 66.0
    fov_v_deg: float = 52.0
    gimbal_pitch_deg: float = -90.0


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "ws_clients": len(manager.active),
        "posidonia_count": len(list_posidonia_sites()),
        "alerts_count": len(list_alerts()),
        "missions_count": len(list_missions()),
        "demo_running": bool(demo_task and not demo_task.done()),
    }


@app.get("/api/demo/status")
def demo_status() -> dict[str, bool]:
    return {"running": bool(demo_task and not demo_task.done())}


@app.post("/api/demo/start")
async def demo_start() -> dict[str, bool]:
    global demo_task
    if not demo_task or demo_task.done():
        demo_task = asyncio.create_task(_run_demo_loop())
    return {"running": True}


@app.post("/api/demo/stop")
async def demo_stop() -> dict[str, bool]:
    global demo_task
    if demo_task and not demo_task.done():
        demo_task.cancel()
        demo_task = None
    return {"running": False}


@app.get("/api/constants")
def get_constants() -> dict[str, Any]:
    return GEO_CONSTANTS


@app.get("/api/posidonia")
def api_list_posidonia() -> list[dict[str, Any]]:
    return list_posidonia_sites()


@app.post("/api/posidonia")
async def api_create_posidonia(payload: PosidoniaCreate) -> dict[str, Any]:
    saved = upsert_posidonia_site(payload.model_dump())
    await manager.broadcast({"posidonia": saved})
    return saved


@app.patch("/api/posidonia/{site_id}")
async def api_patch_posidonia(site_id: str, payload: PosidoniaPatch) -> dict[str, Any]:
    updated = update_posidonia_status(site_id, payload.status, payload.notes)
    if not updated:
        raise HTTPException(status_code=404, detail="Posidonia site not found")
    await manager.broadcast({"posidonia": updated})
    return updated


@app.delete("/api/posidonia/{site_id}")
async def api_delete_posidonia(site_id: str) -> dict[str, Any]:
    ok = delete_posidonia_site(site_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Posidonia site not found")
    await manager.broadcast({"posidonia_deleted": site_id})
    return {"deleted": site_id}


@app.get("/api/posidonia/export.geojson")
def api_export_posidonia_geojson() -> JSONResponse:
    sites = list_posidonia_sites()
    features = []
    for s in sites:
        features.append(
            {
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [s["lon"], s["lat"]],
                },
                "properties": {
                    "id": s["id"],
                    "name": s["name"],
                    "status": s["status"],
                    "depth_m": s["depth_m"],
                    "surf_ha": s["surf_ha"],
                    "confidence": s["confidence"],
                    "infection_cause": s["infection_cause"],
                    "notes": s["notes"],
                    "detected_by": s["detected_by"],
                    "detected_at": s["detected_at"],
                    "disinfected_at": s["disinfected_at"],
                },
            }
        )
    return JSONResponse(
        content={
            "type": "FeatureCollection",
            "name": "PosidoniaGuard_Gabes_Sites",
            "features": features,
        }
    )


@app.get("/api/alerts")
def api_list_alerts() -> list[dict[str, Any]]:
    return list_alerts()


@app.post("/api/alerts")
async def api_post_alert(payload: AlertPacket) -> dict[str, Any]:
    data = payload.model_dump()
    saved = save_alert(data)
    # Broadcast exact dossier contract JSON on /ws
    await manager.broadcast(data)
    return saved


@app.post("/api/telemetry")
async def api_post_telemetry(payload: TelemetryPacket) -> dict[str, Any]:
    data = payload.model_dump()
    manager.last_telemetry = data
    # Broadcast exact dossier contract JSON on /ws
    await manager.broadcast(data)
    return {"ok": True, "clients": len(manager.active)}


@app.get("/api/missions")
def api_list_missions() -> list[dict[str, Any]]:
    return list_missions()


@app.post("/api/missions")
async def api_create_mission(payload: MissionCreate) -> dict[str, Any]:
    data = payload.model_dump()
    if not data.get("t"):
        data["t"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        mission = create_mission(data)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    await manager.broadcast({"mission": mission})
    return mission


@app.post("/api/missions/{mission_id}/complete")
async def api_complete_mission(mission_id: str) -> dict[str, Any]:
    mission = complete_mission(mission_id)
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    await manager.broadcast({"mission": mission})
    # Also broadcast updated Posidonia sites
    for site in list_posidonia_sites():
        if site["id"] in mission.get("updated_sites", []):
            await manager.broadcast({"posidonia": site})
    return mission


@app.post("/api/geolocate")
def api_geolocate(req: GeolocateRequest) -> dict[str, Any]:
    lat, lon = pixel_to_gps(
        px=req.px,
        py=req.py,
        img_width=req.img_width,
        img_height=req.img_height,
        drone_lat=req.drone_lat,
        drone_lon=req.drone_lon,
        alt_m=req.alt_m,
        cap_deg=req.cap_deg,
        fov_h_deg=req.fov_h_deg,
        fov_v_deg=req.fov_v_deg,
        gimbal_pitch_deg=req.gimbal_pitch_deg,
    )
    x, y, z = gps_to_scene(lat, lon, 0.0)
    return {
        "lat": lat,
        "lon": lon,
        "scene": {"x": x, "y": y, "z": z},
        "in_bbox": in_bbox(lat, lon),
    }


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    """
    Browser WebSocket endpoint.
    Also accepts incoming telemetry/alert JSON packets from publishers (e.g. simulate_telemetry.py)
    and relays exact dossier contract JSON to all connected browsers.
    """
    await manager.connect(ws)
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue

            if not isinstance(msg, dict):
                continue

            # Exact telemetry contract: {"drone": {...}, "perf": {...}}
            if "drone" in msg and "perf" in msg:
                manager.last_telemetry = msg
                await manager.broadcast(msg, exclude=ws)
            # Exact alert contract: {"id": ..., "sev": ..., "type": ..., ...}
            elif "id" in msg and "sev" in msg and "lat" in msg and "lon" in msg:
                save_alert(msg)
                await manager.broadcast(msg, exclude=ws)
            # Posidonia detection saved via WS
            elif "posidonia" in msg and isinstance(msg["posidonia"], dict):
                saved = upsert_posidonia_site(msg["posidonia"])
                await manager.broadcast({"posidonia": saved}, exclude=ws)
    except WebSocketDisconnect:
        manager.disconnect(ws)
    except Exception:
        manager.disconnect(ws)
