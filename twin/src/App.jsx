import React, { useCallback, useEffect, useRef, useState } from "react";
import Twin3DView from "./components/Twin3DView.jsx";
import PosidoniaMapView from "./components/PosidoniaMapView.jsx";
import SidebarPanel from "./components/SidebarPanel.jsx";
import { DRONE_CONFIG, ORIGIN } from "./constants/geo.js";
import { Box, Columns2, Map as MapIcon, Play, Square } from "lucide-react";

const INITIAL_TELEMETRY = {
  drone: {
    lat: ORIGIN.lat,
    lon: ORIGIN.lon,
    alt_m: 60,
    cap_deg: 42,
    vitesse_ms: 8,
  },
  perf: {
    latence_ms: 0,
    fps: 0,
    ram_mo: 0,
    puissance_w: 0,
    energie_j_par_image: 0,
    taille_modele_mo: 0,
  },
};

export default function App() {
  // Two primary screens ("3d" | "map") plus optional "split" comparison mode
  const [screen, setScreen] = useState("3d");
  const [wsConnected, setWsConnected] = useState(false);

  const [telemetry, setTelemetry] = useState(INITIAL_TELEMETRY);
  const [trail, setTrail] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [posidoniaSites, setPosidoniaSites] = useState([]);
  const [missions, setMissions] = useState([]);
  const [selectedAlert, setSelectedAlert] = useState(null);
  const [focusTarget, setFocusTarget] = useState(null);
  const [missionError, setMissionError] = useState("");
  const [demoRunning, setDemoRunning] = useState(false);

  const wsRef = useRef(null);

  // Initial REST load for saved Posidonia coordinates, alerts, and missions
  const loadInitialData = useCallback(async () => {
    try {
      const [posRes, alertRes, misRes, demoRes] = await Promise.all([
        fetch("/api/posidonia"),
        fetch("/api/alerts"),
        fetch("/api/missions"),
        fetch("/api/demo/status"),
      ]);
      if (posRes.ok) setPosidoniaSites(await posRes.json());
      if (alertRes.ok) setAlerts(await alertRes.json());
      if (misRes.ok) setMissions(await misRes.json());
      if (demoRes.ok) {
        const d = await demoRes.json();
        setDemoRunning(Boolean(d.running));
      }
    } catch (err) {
      console.warn("Backend REST not reachable yet:", err);
    }
  }, []);

  const handleToggleDemo = useCallback(async () => {
    try {
      const endpoint = demoRunning ? "/api/demo/stop" : "/api/demo/start";
      const res = await fetch(endpoint, { method: "POST" });
      if (res.ok) {
        const d = await res.json();
        setDemoRunning(Boolean(d.running));
      }
    } catch (err) {
      console.error("Failed to toggle demo simulation:", err);
    }
  }, [demoRunning]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // Live WebSocket connection to FastAPI /ws
  useEffect(() => {
    let closed = false;
    let reconnectTimer = null;

    function connect() {
      const proto = window.location.protocol === "https:" ? "wss" : "ws";
      const wsUrl = `${proto}://${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!closed) setWsConnected(true);
      };

      ws.onclose = () => {
        if (!closed) {
          setWsConnected(false);
          reconnectTimer = setTimeout(connect, 2000);
        }
      };

      ws.onerror = () => {
        ws.close();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          // 1. Exact telemetry contract: { drone: {...}, perf: {...} }
          if (msg.drone && msg.perf) {
            setTelemetry(msg);
            setTrail((prev) => {
              const next = [...prev, msg.drone];
              return next.length > DRONE_CONFIG.trailMaxPoints
                ? next.slice(-DRONE_CONFIG.trailMaxPoints)
                : next;
            });
            return;
          }

          // 2. Exact alert contract: { id, sev, type, src, lat, lon, surf, conf, boat, t }
          if (msg.id && msg.sev && typeof msg.lat === "number") {
            setAlerts((prev) => {
              const without = prev.filter((a) => a.id !== msg.id);
              return [msg, ...without].slice(0, 200);
            });
            return;
          }

          // 3. Saved Posidonia detection update
          if (msg.posidonia) {
            const site = msg.posidonia;
            setPosidoniaSites((prev) => {
              const without = prev.filter((s) => s.id !== site.id);
              return [site, ...without];
            });
            return;
          }

          if (msg.posidonia_deleted) {
            setPosidoniaSites((prev) => prev.filter((s) => s.id !== msg.posidonia_deleted));
            return;
          }

          // 4. Disinfection mission update
          if (msg.mission && typeof msg.mission === "object") {
            const m = msg.mission;
            setMissions((prev) => {
              const without = prev.filter((x) => x.mission !== m.mission);
              return [m, ...without];
            });
          }
        } catch (err) {
          console.error("Failed to parse WS message:", err);
        }
      };
    }

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, []);

  const handleSavePosidonia = useCallback(async (payload) => {
    try {
      const res = await fetch("/api/posidonia", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const saved = await res.json();
        setPosidoniaSites((prev) => [saved, ...prev.filter((s) => s.id !== saved.id)]);
      }
    } catch (err) {
      console.error("Error saving Posidonia site:", err);
    }
  }, []);

  const handleUpdatePosidoniaStatus = useCallback(async (siteId, status) => {
    try {
      const res = await fetch(`/api/posidonia/${siteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        const updated = await res.json();
        setPosidoniaSites((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
    } catch (err) {
      console.error("Error updating Posidonia status:", err);
    }
  }, []);

  const handleDeletePosidonia = useCallback(async (siteId) => {
    try {
      const res = await fetch(`/api/posidonia/${siteId}`, { method: "DELETE" });
      if (res.ok) {
        setPosidoniaSites((prev) => prev.filter((s) => s.id !== siteId));
      }
    } catch (err) {
      console.error("Error deleting Posidonia site:", err);
    }
  }, []);

  const handleCreateMission = useCallback(async (payload) => {
    setMissionError("");
    try {
      const res = await fetch("/api/missions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        setMissionError(errBody.detail || "Mission refusée par la barrière de sécurité.");
        return;
      }
      const created = await res.json();
      setMissions((prev) => [created, ...prev.filter((m) => m.mission !== created.mission)]);
    } catch (err) {
      setMissionError("Impossible de contacter le serveur FastAPI.");
    }
  }, []);

  const handleCompleteMission = useCallback(async (missionId) => {
    try {
      const res = await fetch(`/api/missions/${missionId}/complete`, { method: "POST" });
      if (res.ok) {
        const updated = await res.json();
        setMissions((prev) =>
          prev.map((m) => (m.mission === updated.mission ? updated : m))
        );
        loadInitialData();
      }
    } catch (err) {
      console.error("Error completing mission:", err);
    }
  }, [loadInitialData]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-badge">PG</div>
          <div>
            <div className="brand-title">PosidoniaGuard · Golfe de Gabès</div>
            <div className="brand-sub">
              Jumeau Numérique 3D &amp; Cartographie Géolocalisée des Herbiers
            </div>
          </div>
        </div>

        <nav className="screen-tabs" aria-label="Écrans principaux">
          <button
            className={`screen-tab ${screen === "3d" ? "active" : ""}`}
            onClick={() => setScreen("3d")}
          >
            <Box size={15} />
            Écran 1 · Jumeau 3D
          </button>
          <button
            className={`screen-tab ${screen === "map" ? "active" : ""}`}
            onClick={() => setScreen("map")}
          >
            <MapIcon size={15} />
            Écran 2 · Carte Posidonia
          </button>
          <button
            className={`screen-tab ${screen === "split" ? "active" : ""}`}
            onClick={() => setScreen("split")}
          >
            <Columns2 size={15} />
            Vue Double
          </button>
        </nav>

        <div className="topbar-right">
          <button
            className={`btn ${demoRunning ? "btn-amber" : "btn-primary"}`}
            onClick={handleToggleDemo}
          >
            {demoRunning ? <Square size={13} /> : <Play size={13} />}
            {demoRunning ? "Arrêter Démo" : "Démo Vol + Plongée"}
          </button>
          <div className="status-pill">
            <span className={`dot ${wsConnected ? "live" : "offline"}`} />
            {wsConnected ? "WS /ws Connecté" : "WS En attente"}
          </div>
          <div className="status-pill">
            {posidoniaSites.length} sites Posidonia
          </div>
        </div>
      </header>

      <main className="workspace">
        <div className={`stage-grid ${screen === "split" ? "split" : ""}`}>
          {(screen === "3d" || screen === "split") && (
            <section className="stage-pane" aria-label="Écran Jumeau 3D">
              <Twin3DView
                telemetry={telemetry}
                trail={trail}
                alerts={alerts}
                posidoniaSites={posidoniaSites}
                missions={missions}
                focusTarget={focusTarget}
                wsConnected={wsConnected}
              />
            </section>
          )}

          {(screen === "map" || screen === "split") && (
            <section className="stage-pane" aria-label="Écran Carte Géolocalisée Posidonia">
              <PosidoniaMapView
                telemetry={telemetry}
                trail={trail}
                alerts={alerts}
                posidoniaSites={posidoniaSites}
                missions={missions}
                onSavePosidonia={handleSavePosidonia}
                onSelectSiteForMission={(site) => setSelectedAlert(site)}
                onFocusIn3D={(loc) => {
                  setFocusTarget({ ...loc, _ts: Date.now() });
                  setScreen("3d");
                }}
                focusTarget={focusTarget}
              />
            </section>
          )}
        </div>

        <SidebarPanel
          posidoniaSites={posidoniaSites}
          alerts={alerts}
          missions={missions}
          selectedAlert={selectedAlert}
          onSelectAlert={setSelectedAlert}
          onFocusLocation={(loc) => setFocusTarget({ ...loc, _ts: Date.now() })}
          onUpdatePosidoniaStatus={handleUpdatePosidoniaStatus}
          onDeletePosidonia={handleDeletePosidonia}
          onCreateMission={handleCreateMission}
          onCompleteMission={handleCompleteMission}
          missionError={missionError}
        />
      </main>
    </div>
  );
}
