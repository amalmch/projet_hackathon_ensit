"""
Test telemetry & detection publisher for PosidoniaGuard.

Publishes fake telemetry every second inside the Gulf of Gabes box
(lon 10.05..10.25, lat 33.85..34.05) to FastAPI /ws, cycling through:
  1. Aerial patrol in the sky
  2. Diving underwater (alt_m < 0) to inspect Posidonia plants
  3. Saving geolocated plant status & raising alerts
  4. Targeted disinfection pass outside healthy seagrass zones
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import requests
import websockets

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.mission_sim import DroneMissionSimulator

WS_URL = "ws://127.0.0.1:8000/ws"
API_BASE = "http://127.0.0.1:8000"


async def run_publisher() -> None:
    print(f"Connecting to {WS_URL} ...")
    sim = DroneMissionSimulator()

    while True:
        try:
            async with websockets.connect(WS_URL) as ws:
                print("Connected! Running sky -> underwater dive -> inspection -> disinfection cycle (1 Hz)...")
                while True:
                    tick = sim.next_tick()
                    await ws.send(json.dumps(tick["telemetry"]))

                    if tick["posidonia"]:
                        try:
                            requests.post(f"{API_BASE}/api/posidonia", json=tick["posidonia"], timeout=2)
                            p = tick["posidonia"]
                            print(f"  [+] Saved Posidonia {p['id']} ({p['status']}) at {p['lat']}, {p['lon']}")
                        except Exception as exc:
                            print(f"  [!] Failed to save Posidonia: {exc}")

                    if tick["alert"]:
                        await ws.send(json.dumps(tick["alert"]))
                        a = tick["alert"]
                        print(f"  [!] Alert {a['id']} ({a['sev']}: {a['type']}) at {a['lat']}, {a['lon']}")

                    await asyncio.sleep(1.0)
        except Exception as exc:
            print(f"WebSocket disconnected ({exc}), retrying in 2s...")
            await asyncio.sleep(2.0)


if __name__ == "__main__":
    asyncio.run(run_publisher())
