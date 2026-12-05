import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Twin3DView from "./components/Twin3DView.jsx";
import PosidoniaMapView from "./components/PosidoniaMapView.jsx";
import SidebarPanel from "./components/SidebarPanel.jsx";
import { BBOX, DRONE_CONFIG, ORIGIN, PROJECTION } from "./constants/geo.js";
import {
  Bell,
  Box,
  Crosshair,
  Droplets,
  Leaf,
  LayoutDashboard,
  Map as MapIcon,
  MapPin,
  Play,
  ScanLine,
  ShieldCheck,
  Square,
  Waves,
} from "lucide-react";

const INITIAL_TELEMETRY = {
  drone: {
    lat: 33.914,
    lon: 10.124,
    alt_m: -35,
    cap_deg: 42,
    vitesse_ms: 4.5,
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

function LiveClock() {
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="chip">
      {clock.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
    </span>
  );
}

export default function App() {
  // Two primary screens ("3d" | "map") plus optional "split" comparison mode
  const [screen, setScreen] = useState("split");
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
  const [sideTab, setSideTab] = useState("posidonia");

  // Active coastal geolocation key: automatically scans & saves Posidonia GPS coords
  const [autoGeolocate, setAutoGeolocate] = useState(true);
  const [lastGeolocEvent, setLastGeolocEvent] = useState("");

  const wsRef = useRef(null);
  const autoGeolocateRef = useRef(true);
  const lastScannedPosRef = useRef(null);
  const telemetryRef = useRef(INITIAL_TELEMETRY);

  useEffect(() => {
    autoGeolocateRef.current = autoGeolocate;
  }, [autoGeolocate]);

  useEffect(() => {
    telemetryRef.current = telemetry;
  }, [telemetry]);

  const kpi = useMemo(() => {
    const c = { healthy: 0, bad: 0, done: 0 };
    for (const p of posidoniaSites) {
      if (p.status === "healthy") c.healthy++;
      else if (p.status === "infected" || p.status === "dead_matte") c.bad++;
      else if (p.status === "disinfected") c.done++;
    }
    return c;
  }, [posidoniaSites]);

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

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // Run coastal Posidonia detection + GPS coordinate saving via /api/geolocate/scan
  const runGeolocationScan = useCallback(async (droneState, force = false) => {
    if (!droneState) return;
    try {
      const res = await fetch("/api/geolocate/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          drone_lat: droneState.lat,
          drone_lon: droneState.lon,
          alt_m: droneState.alt_m,
          cap_deg: droneState.cap_deg,
          px: 256,
          py: 256,
          auto_save: true,
          force,
        }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.saved && data.site) {
        setLastGeolocEvent(
          `📍 ${data.site.id} (${data.site.status}) · ${data.lat.toFixed(5)}°N, ${data.lon.toFixed(5)}°E`
        );
      } else if (force) {
        setLastGeolocEvent(
          `${data.reason} (${data.lat.toFixed(5)}°N, ${data.lon.toFixed(5)}°E)`
        );
      }
    } catch (err) {
      console.warn("Geolocation scan failed:", err);
    }
  }, []);

  const handleTriggerGeolocate = useCallback(() => {
    runGeolocationScan(telemetryRef.current?.drone, true);
  }, [runGeolocationScan]);

  // Global Geolocation Key [G] works across both 3D and Map screens
  useEffect(() => {
    const onGlobalKey = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea") return;
      if (e.key.toLowerCase() === "g") {
        e.preventDefault();
        handleTriggerGeolocate();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [handleTriggerGeolocate]);

  // Auto-geolocate when diving/inspecting near or under water and moving >= 500m
  useEffect(() => {
    const d = telemetry?.drone;
    if (!d || !autoGeolocateRef.current || d.alt_m >= 10) return;
    const prev = lastScannedPosRef.current;
    if (prev) {
      const distM = Math.hypot(
        (d.lon - prev.lon) * PROJECTION.scaleX,
        (d.lat - prev.lat) * PROJECTION.scaleZ
      );
      if (distM < 500) return;
    }
    lastScannedPosRef.current = { lat: d.lat, lon: d.lon };
    runGeolocationScan(d, false);
  }, [telemetry, runGeolocationScan]);

  // Manual coastal drone movement (WASD / Shift+Click 3D / Click on Map)
  const handleManualMoveDrone = useCallback(
    async ({ lat, lon, alt_m, cap_deg, phase }) => {
      const clampedLat = Math.min(Math.max(lat, BBOX.latMin), BBOX.latMax);
      const clampedLon = Math.min(Math.max(lon, BBOX.lonMin), BBOX.lonMax);
      const current = telemetryRef.current;

      const nextTelemetry = {
        drone: {
          lat: Number(clampedLat.toFixed(6)),
          lon: Number(clampedLon.toFixed(6)),
          alt_m: Number((alt_m ?? current.drone.alt_m).toFixed(1)),
          cap_deg: Number((cap_deg ?? current.drone.cap_deg).toFixed(1)),
          vitesse_ms: 12.0,
          phase: phase || current.drone.phase || "Pilotage Manuel Côte Gabès",
          spraying: false,
        },
        perf: {
          latence_ms: current.perf.latence_ms || 18.2,
          fps: current.perf.fps || 48,
          ram_mo: current.perf.ram_mo || 324,
          puissance_w: current.perf.puissance_w || 7.1,
          energie_j_par_image: current.perf.energie_j_par_image || 0.14,
          taille_modele_mo: current.perf.taille_modele_mo || 4.8,
        },
      };

      setTelemetry(nextTelemetry);
      setTrail((prev) => {
        const next = [...prev, nextTelemetry.drone];
        return next.length > DRONE_CONFIG.trailMaxPoints
          ? next.slice(-DRONE_CONFIG.trailMaxPoints)
          : next;
      });

      // Sync manual move to FastAPI /api/telemetry so /ws clients stay in sync
      fetch("/api/telemetry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextTelemetry),
      }).catch(() => { });
    },
    []
  );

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

          if (msg.id && msg.sev && typeof msg.lat === "number") {
            setAlerts((prev) => {
              const without = prev.filter((a) => a.id !== msg.id);
              return [msg, ...without].slice(0, 200);
            });
            return;
          }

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

          if (Array.isArray(msg.posidonia_reset)) {
            setPosidoniaSites(msg.posidonia_reset);
            return;
          }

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

  const handleResetPosidonia = useCallback(async () => {
    try {
      const res = await fetch("/api/posidonia/reset", { method: "POST" });
      if (res.ok) {
        setPosidoniaSites(await res.json());
        loadInitialData();
      }
    } catch (err) {
      console.error("Error resetting Posidonia sites:", err);
    }
  }, [loadInitialData]);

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

  const handleToggleAutoGeolocate = useCallback(() => {
    setAutoGeolocate((v) => !v);
  }, []);

  const handleFocusLocation = useCallback((loc) => {
    setFocusTarget({ ...loc, _ts: Date.now() });
  }, []);

  const handleFocusIn3D = useCallback((loc) => {
    setFocusTarget({ ...loc, _ts: Date.now() });
    setScreen((prev) => (prev === "split" ? "split" : "3d"));
  }, []);

  const handleCompleteMission = useCallback(
    async (missionId) => {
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
    },
    [loadInitialData]
  );

  const RAIL = [
    { id: "split", kind: "view", label: "Aperçu", Icon: LayoutDashboard },
    { id: "3d", kind: "view", label: "Jumeau 3D", Icon: Box },
    { id: "map", kind: "view", label: "Carte GPS", Icon: MapIcon },
    { sep: true },
    { id: "posidonia", kind: "tab", label: "Herbiers", Icon: Leaf },
    { id: "alerts", kind: "tab", label: "Alertes", Icon: Bell, badge: alerts.length },
    { id: "missions", kind: "tab", label: "Désinfection", Icon: Droplets },
  ];

  const onRail = (it) => (it.kind === "view" ? setScreen(it.id) : setSideTab(it.id));
  const pressed = (it) => (it.kind === "view" ? screen === it.id : sideTab === it.id);

  const show3d = screen === "3d" || screen === "split";
  const showMap = screen === "map" || screen === "split";

  const droneMode =
    telemetry?.drone?.phase || (demoRunning ? "Démo vol + plongée en cours" : "Prêt · en attente d’une mission");

  return (
    <div className="app">
      {/* ---------- icon rail ---------- */}
      <nav className="rail" aria-label="Sections">
        <div className="logo" title="PosidoniaGuard">
          <Waves size={24} />
        </div>
        {RAIL.map((it, i) =>
          it.sep ? (
            <div key={`sep${i}`} className="rail-sep" />
          ) : (
            <button
              key={it.id}
              className="rail-btn"
              aria-pressed={pressed(it)}
              onClick={() => onRail(it)}
              title={it.label}
            >
              <it.Icon size={22} strokeWidth={1.8} />
              {it.label}
              {it.badge > 0 && <span className="rail-badge">{it.badge > 99 ? "99+" : it.badge}</span>}
            </button>
          )
        )}
        <div className="rail-foot">Golfe de Gabès</div>
      </nav>

      {/* ---------- top bar ---------- */}
      <header className="top">
        <div>
          <h1>
            Posidonia<em>Guard</em> · golfe de Gabès
          </h1>
          <p className="sub">Jumeau numérique 3D et cartographie géolocalisée des herbiers de Posidonie</p>
        </div>
        <div className="kpis">
          <div className="kpi">
            <span className="kpi-dot" style={{ background: "#35b274" }}>
              <Leaf size={16} />
            </span>
            <b>{kpi.healthy}</b>
            <span>Herbiers sains</span>
          </div>
          <div className="kpi">
            <span className="kpi-dot" style={{ background: "#d6b25e" }}>
              <ShieldCheck size={16} />
            </span>
            <b>{kpi.bad}</b>
            <span>Contaminés</span>
          </div>
          <div className="kpi">
            <span className="kpi-dot" style={{ background: "#2a9bd0" }}>
              <Droplets size={16} />
            </span>
            <b>{kpi.done}</b>
            <span>Désinfectés</span>
          </div>
          <div className="kpi">
            <span className="kpi-dot" style={{ background: "#e0604b" }}>
              <Bell size={16} />
            </span>
            <b>{alerts.length}</b>
            <span>Alertes</span>
          </div>
        </div>
        <div className="chips">
          <span className={`chip ${wsConnected ? "live" : ""}`}>
            <i />
            {wsConnected ? "Flux temps réel connecté" : "En attente du serveur"}
          </span>
          <LiveClock />
        </div>
      </header>

      {/* ---------- centre ---------- */}
      <main className="center">
        <div className={`views ${screen === "split" ? "split" : ""}`}>
          {showMap && (
            <section className="card" aria-label="Carte géolocalisée Posidonia">
              <div className="cardh">
                <h2>
                  <span className="ico">
                    <MapIcon size={15} />
                  </span>
                  Carte GPS
                </h2>
                <small>Cliquez un herbier pour sa fiche</small>
              </div>
              <div className="fig on-dark">
                <div className="fig-inner">
                  <PosidoniaMapView
                    compact={screen === "split"}
                    telemetry={telemetry}
                    trail={trail}
                    alerts={alerts}
                    posidoniaSites={posidoniaSites}
                    missions={missions}
                    onSavePosidonia={handleSavePosidonia}
                    onSelectSiteForMission={setSelectedAlert}
                    onFocusIn3D={handleFocusIn3D}
                    onManualMoveDrone={handleManualMoveDrone}
                    onTriggerGeolocate={handleTriggerGeolocate}
                    focusTarget={focusTarget}
                  />
                </div>
              </div>
              <div className="legend">
                <span><i style={{ background: "#10b981" }} />Herbier sain</span>
                <span><i style={{ background: "#d9c79b" }} />Contaminé</span>
                <span><i style={{ background: "#a08660" }} />Matte morte</span>
                <span><i style={{ background: "#38bdf8" }} />Désinfecté</span>
                <span><i style={{ background: "#a78bfa" }} />Mission</span>
                <span><i style={{ background: "#fbbf24" }} />Drone</span>
              </div>
            </section>
          )}

          {show3d && (
            <section className="card" aria-label="Jumeau numérique 3D">
              <div className="cardh">
                <h2>
                  <span className="ico">
                    <Box size={15} />
                  </span>
                  Jumeau 3D · caméra du drone
                </h2>
                <small>Glisser : tourner · molette : zoom</small>
              </div>
              <div className="fig on-dark">
                <div className="fig-inner">
                  <Twin3DView
                    telemetry={telemetry}
                    trail={trail}
                    alerts={alerts}
                    posidoniaSites={posidoniaSites}
                    missions={missions}
                    focusTarget={focusTarget}
                    wsConnected={wsConnected}
                    autoGeolocate={autoGeolocate}
                    onToggleAutoGeolocate={handleToggleAutoGeolocate}
                    onTriggerGeolocate={handleTriggerGeolocate}
                    onManualMoveDrone={handleManualMoveDrone}
                    lastGeolocEvent={lastGeolocEvent}
                  />
                </div>
              </div>
              <div className="legend">
                <span><i style={{ background: "#0e8a45" }} />Posidonie</span>
                <span><i style={{ background: "#86d84c" }} />Cymodocée</span>
                <span><i style={{ background: "#ef8a3a" }} />Éponges et coraux</span>
                <span><i style={{ background: "#d9c79b" }} />Herbier contaminé</span>
                <span><i style={{ background: "#38bdf8" }} />Traité</span>
              </div>
            </section>
          )}
        </div>

        <div className="scen">
          <div className={`sc ${demoRunning ? "on" : ""}`}>
            <h3>
              <em>01</em> Démo vol + plongée
            </h3>
            <p>Le drone survole la côte puis plonge inspecter les herbiers, avec détections en direct.</p>
            <button className={`btn ${demoRunning ? "btn-amber" : "btn-primary"}`} onClick={handleToggleDemo}>
              {demoRunning ? <Square size={14} /> : <Play size={14} />}
              {demoRunning ? "Arrêter la démo" : "Lancer la démo"}
            </button>
          </div>
          <div className={`sc ${autoGeolocate ? "on" : ""}`}>
            <h3>
              <em>02</em> Géolocalisation auto
            </h3>
            <p>Enregistre automatiquement les coordonnées des herbiers rencontrés le long de la côte.</p>
            <button className={`btn ${autoGeolocate ? "btn-primary" : ""}`} onClick={() => setAutoGeolocate((v) => !v)}>
              <MapPin size={14} />
              {autoGeolocate ? "Active" : "Désactivée"}
            </button>
          </div>
          <div className="sc">
            <h3>
              <em>03</em> Scan GPS manuel
            </h3>
            <p>Géolocalise le point sous le drone maintenant. Raccourci clavier : touche G.</p>
            <button className="btn" onClick={handleTriggerGeolocate}>
              <ScanLine size={14} />
              Scanner ici
            </button>
          </div>
          <div className="sc">
            <h3>
              <em>04</em> Désinfection ciblée
            </h3>
            <p>Planifiez un épandage. Les herbiers sains restent protégés par la barrière de sécurité.</p>
            <button
              className="btn"
              onClick={() => setSideTab("missions")}
            >
              <Crosshair size={14} />
              Ouvrir les missions
            </button>
          </div>
        </div>

        <div className="ticker">
          <b>{droneMode}</b>
          <span>
            {lastGeolocEvent ||
              "Choisissez une action ci-dessus. Les coordonnées GPS des herbiers détectés apparaissent ici."}
          </span>
        </div>
      </main>

      {/* ---------- right panel ---------- */}
      <aside className="side">
        <SidebarPanel
          posidoniaSites={posidoniaSites}
          alerts={alerts}
          missions={missions}
          selectedAlert={selectedAlert}
          onSelectAlert={setSelectedAlert}
          onFocusLocation={handleFocusLocation}
          onUpdatePosidoniaStatus={handleUpdatePosidoniaStatus}
          onDeletePosidonia={handleDeletePosidonia}
          onResetPosidonia={handleResetPosidonia}
          onCreateMission={handleCreateMission}
          onCompleteMission={handleCompleteMission}
          missionError={missionError}
          tab={sideTab}
          onTabChange={setSideTab}
        />
      </aside>
    </div>
  );
}