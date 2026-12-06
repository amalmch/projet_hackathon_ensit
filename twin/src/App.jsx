import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Twin3DView from "./components/Twin3DView.jsx";
import PosidoniaMapView from "./components/PosidoniaMapView.jsx";
import InfoPanel from "./components/InfoPanel.jsx";
import { BBOX, DRONE_CONFIG } from "./constants/geo.js";
import { alerteVersAlert, etiquetteZone, fmt, niveauZone, pg, zoneVersSite } from "./api/pg.js";
import { SCENARIOS, envoyerSur, preparerDemo, retourBase } from "./scenarios.js";
import { BASE } from "./demoData.js";
import {
  Bell, Bot, Box, Camera, ClipboardCheck, Factory, FileText, LayoutDashboard, Leaf, Map as MapIcon, Play, Ship, Thermometer, Waves,
} from "lucide-react";

const INITIAL_TELEMETRY = {
  drone: { lat: BASE.lat, lon: BASE.lon, alt_m: -2, cap_deg: 40, vitesse_ms: 0, phase: "À la base" },
  perf: { latence_ms: 0, fps: 0, ram_mo: 0, puissance_w: 0, energie_j_par_image: 0, taille_modele_mo: 0 },
};

const RAIL = [
  { id: "vue", label: "Accueil", Icon: LayoutDashboard },
  { id: "drone", label: "Drone", Icon: Waves },
  { id: "herb", label: "Mémoire", Icon: Leaf },
  { id: "det", label: "Détections", Icon: Camera },
  { id: "pol", label: "Pollution", Icon: Factory },
  { id: "alert", label: "Alertes", Icon: Bell },
  { id: "boat", label: "Bateaux", Icon: Ship },
  { id: "check", label: "Check-ups", Icon: ClipboardCheck },
  { id: "agents", label: "Agents IA", Icon: Bot },
  { id: "env", label: "Environnement", Icon: Thermometer },
  { id: "doc", label: "Rapports", Icon: FileText },
];

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function Horloge() {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    const i = setInterval(() => setT(new Date()), 1000);
    return () => clearInterval(i);
  }, []);
  return <span className="chip">{t.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>;
}

export default function App() {
  const [view, setView] = useState("vue");
  const [screen, setScreen] = useState("split");
  const [selZone, setSelZone] = useState(null);
  const [st, setSt] = useState({ zones: [], alertes: [], journal: [], missions: [], missionActive: null, bateaux: [], experiences: [] });
  const [apiOk, setApiOk] = useState(null);
  const [apiErreur, setApiErreur] = useState("");
  const [n8nOk, setN8nOk] = useState(null);
  const [route, setRoute] = useState([]);
  const [photo, setPhoto] = useState(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [telemetry, setTelemetry] = useState(INITIAL_TELEMETRY);
  const [trail, setTrail] = useState([]);
  const [plume, setPlume] = useState(null);
  const [curtains, setCurtains] = useState([]);
  const [boatAnim, setBoatAnim] = useState({});
  const [enCours, setEnCours] = useState(null); // index du scénario, "prep", "drone"
  const [prog, setProg] = useState({});
  const [message, setMessage] = useState("");
  const [focusTarget, setFocusTarget] = useState(null);

  // ---- travail d'Amal : sites, alertes et missions d'épandage de son serveur (port 8000), flux /ws
  const [amalSites, setAmalSites] = useState([]);
  const [amalAlerts, setAmalAlerts] = useState([]);
  const [amalMissions, setAmalMissions] = useState([]);
  const [selectedAlert, setSelectedAlert] = useState(null);
  const [missionError, setMissionError] = useState("");
  const [demoRunning, setDemoRunning] = useState(false);
  const telemetryRef = useRef(INITIAL_TELEMETRY);
  useEffect(() => { telemetryRef.current = telemetry; }, [telemetry]);

  /* ================= lecture de l'API d'analyse (zones, alertes, journal des agents…) ================= */
  const refresh = useCallback(async () => {
    try {
      const [zones, alertes, journal, missions, missionActive, bateaux] = await Promise.all([
        pg.zones(), pg.alertes(), pg.journal(60), pg.missions(), pg.missionActive(), pg.bateaux(),
      ]);
      setSt((s) => ({ ...s, zones, alertes, journal, missions, missionActive, bateaux }));
      setApiOk(true);
      setApiErreur("");
      return { zones, alertes, journal, missions, missionActive, bateaux };
    } catch (e) {
      setApiOk(false);
      setApiErreur(String(e.message || e));
      return null;
    }
  }, []);
  useEffect(() => {
    refresh();
    const i = setInterval(() => document.visibilityState === "visible" && refresh(), 2500);
    const j = setInterval(() => pg.experiences().then((x) => setSt((s) => ({ ...s, experiences: x || [] }))).catch(() => {}), 15000);
    pg.experiences().then((x) => setSt((s) => ({ ...s, experiences: x || [] }))).catch(() => {});
    const n8n = () => fetch("/sante-n8n").then((r) => setN8nOk(r.ok)).catch(() => setN8nOk(false));
    n8n();
    const k = setInterval(n8n, 10000);
    return () => { clearInterval(i); clearInterval(j); clearInterval(k); };
  }, [refresh]);

  /* ================= serveur d'Amal ================= */
  const loadAmal = useCallback(async () => {
    try {
      const [a, b, c, d] = await Promise.all(["/api/posidonia", "/api/alerts", "/api/missions", "/api/demo/status"].map((u) => fetch(u)));
      if (a.ok) setAmalSites(await a.json());
      if (b.ok) setAmalAlerts(await b.json());
      if (c.ok) setAmalMissions(await c.json());
      if (d.ok) setDemoRunning(Boolean((await d.json()).running));
    } catch { /* serveur d'Amal arrêté : la plateforme marche quand même */ }
  }, []);
  useEffect(() => { loadAmal(); }, [loadAmal]);

  useEffect(() => {
    let fini = false, timer = null, ws = null;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws.onopen = () => !fini && setWsConnected(true);
      ws.onclose = () => { if (!fini) { setWsConnected(false); timer = setTimeout(connect, 3000); } };
      ws.onerror = () => ws.close();
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.drone && msg.perf) {
            setTelemetry(msg);
            setTrail((p) => [...p, msg.drone].slice(-DRONE_CONFIG.trailMaxPoints));
          } else if (msg.id && msg.sev && typeof msg.lat === "number") setAmalAlerts((p) => [msg, ...p.filter((a) => a.id !== msg.id)].slice(0, 200));
          else if (msg.posidonia) setAmalSites((p) => [msg.posidonia, ...p.filter((s) => s.id !== msg.posidonia.id)]);
          else if (msg.posidonia_deleted) setAmalSites((p) => p.filter((s) => s.id !== msg.posidonia_deleted));
          else if (Array.isArray(msg.posidonia_reset)) setAmalSites(msg.posidonia_reset);
          else if (msg.mission) setAmalMissions((p) => [msg.mission, ...p.filter((x) => x.mission !== msg.mission.mission)]);
        } catch { /* message inconnu */ }
      };
    };
    connect();
    return () => { fini = true; if (timer) clearTimeout(timer); if (ws) ws.close(); };
  }, []);

  /* ================= drone et bateaux animés ================= */
  const poserDrone = useCallback((d, envoyer = true) => {
    const cur = telemetryRef.current;
    const next = {
      drone: {
        lat: Number(Math.min(Math.max(d.lat, BBOX.latMin), BBOX.latMax).toFixed(6)),
        lon: Number(Math.min(Math.max(d.lon, BBOX.lonMin), BBOX.lonMax).toFixed(6)),
        alt_m: Number((d.alt_m ?? cur.drone.alt_m).toFixed(1)),
        cap_deg: Number((d.cap_deg ?? cur.drone.cap_deg).toFixed(1)),
        vitesse_ms: d.vitesse_ms ?? 2.5,
        phase: d.phase || cur.drone.phase,
        spraying: false,
      },
      perf: cur.perf,
    };
    telemetryRef.current = next;
    setTelemetry(next);
    setTrail((p) => [...p, next.drone].slice(-DRONE_CONFIG.trailMaxPoints));
    // Le serveur d'Amal relaie la position aux autres écrans (/ws) ; pas besoin d'envoyer chaque image d'animation
    if (envoyer) fetch("/api/telemetry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) }).catch(() => {});
  }, []);

  const voler = useCallback(async (lat, lon, phase) => {
    const d0 = telemetryRef.current.drone;
    const dist = Math.hypot((lon - d0.lon) * 92439, (lat - d0.lat) * 110922);
    const cap = ((Math.atan2((lon - d0.lon) * 92439, (lat - d0.lat) * 110922) * 180) / Math.PI + 360) % 360;
    const n = Math.max(10, Math.min(36, Math.round(dist / 160)));
    for (let i = 1; i <= n; i++) {
      const t = i / n, e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      poserDrone({ lat: d0.lat + (lat - d0.lat) * e, lon: d0.lon + (lon - d0.lon) * e, alt_m: -3, cap_deg: cap, phase, vitesse_ms: 3 }, i % 3 === 0 || i === n);
      await pause(90);
    }
  }, [poserDrone]);
  const plonger = useCallback(async (phase) => {
    const d = telemetryRef.current.drone;
    for (let a = d.alt_m; a >= -12; a -= 2) { poserDrone({ ...d, alt_m: a, phase, vitesse_ms: 0.5 }, a <= -11); await pause(80); }
  }, [poserDrone]);
  const remonter = useCallback(async () => {
    const d = telemetryRef.current.drone;
    for (let a = d.alt_m; a <= -2; a += 2.5) { poserDrone({ ...d, alt_m: a, phase: "Remontée : point GPS en surface" }, a > -4.5); await pause(70); }
  }, [poserDrone]);
  const boatAnimRef = useRef({});
  useEffect(() => { boatAnimRef.current = boatAnim; }, [boatAnim]);
  const naviguer = useCallback(async (b, lat, lon) => {
    const d = boatAnimRef.current[b.id] || { lat: b.lat, lon: b.lon };
    const n = Math.max(12, Math.min(40, Math.round(Math.hypot((lon - d.lon) * 92439, (lat - d.lat) * 110922) / 150)));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      setBoatAnim((p) => ({ ...p, [b.id]: { lat: d.lat + (lat - d.lat) * t, lon: d.lon + (lon - d.lon) * t } }));
      await pause(90);
    }
    await pg.majBateau(b.id, { statut: b.statut === "rideau_pose" ? "rideau_pose" : "en_route", lat, lon }).catch(() => {});
  }, []);
  const deplacerBateau = useCallback(async (id, [lat, lon]) => {
    setBoatAnim((p) => ({ ...p, [id]: { lat, lon } }));
  }, []);

  const say = useCallback((agent, msg) => { setMessage(msg); return pg.ecrireJournal(agent, msg).catch(() => {}); }, []);
  const ctx = useMemo(() => ({
    say, voler, plonger, remonter, naviguer, deplacerBateau, refresh, setPlume, setCurtains, setRoute, setPhoto,
    selectZone: (id) => { setSelZone(id); },
  }), [say, voler, plonger, remonter, naviguer, deplacerBateau, refresh]);

  const lancer = useCallback(async (cle, fn) => {
    if (enCours !== null) return;
    setEnCours(cle);
    setProg((p) => ({ ...p, [cle]: 0.08 }));
    try {
      await fn((v) => setProg((p) => ({ ...p, [cle]: v })));
    } catch (e) {
      console.error(e);
      setMessage(`Erreur : ${e.message}. Vérifiez que l'API (8100) et n8n (5678) tournent.`);
    }
    setProg((p) => ({ ...p, [cle]: 1 }));
    await refresh();
    setEnCours(null);
    setTimeout(() => setProg((p) => ({ ...p, [cle]: 0 })), 1500);
  }, [enCours, refresh]);

  /* ================= données pour la carte et le jumeau ================= */
  const sitesPg = useMemo(() => st.zones.map(zoneVersSite), [st.zones]);
  // Les sites d'exemple du serveur d'Amal ne s'affichent que pendant son vol libre (sinon ils se mélangeraient à la mémoire)
  const amalVisibles = demoRunning || !st.zones.length;
  const sitesCarte = useMemo(() => [...sitesPg, ...(amalVisibles ? amalSites : [])], [sitesPg, amalSites, amalVisibles]);
  const sitesJumeau = useMemo(() => [...sitesPg.filter((s) => s.niveau !== "hist"), ...(amalVisibles ? amalSites : [])], [sitesPg, amalSites, amalVisibles]);
  const alertesEnCours = useMemo(() => st.alertes.filter((a) => !String(a.statut).startsWith("clos")), [st.alertes]);
  const alertsCarte = useMemo(() => [...alertesEnCours.filter((a) => a.lat != null).map(alerteVersAlert), ...(amalVisibles ? amalAlerts : [])], [alertesEnCours, amalAlerts, amalVisibles]);
  const bateaux = useMemo(() => st.bateaux.map((b) => ({ ...b, ...(b.statut === "au_port" && !boatAnim[b.id] ? {} : boatAnim[b.id] || {}) })), [st.bateaux, boatAnim]);
  useEffect(() => {
    // un bateau rentré au port n'est plus animé : on oublie sa position animée
    const auPort = st.bateaux.filter((b) => b.statut === "au_port").map((b) => b.id);
    if (auPort.some((id) => boatAnimRef.current[id]) && enCours === null)
      setBoatAnim((p) => { const q = { ...p }; auPort.forEach((id) => delete q[id]); return q; });
  }, [st.bateaux, enCours]);
  const etiquettes = useMemo(() => st.zones.map((z) => ({ id: z.id, pg_id: z.id, lat: z.lat, lon: z.lon, ...etiquetteZone(z) })), [st.zones]);

  const kpi = useMemo(() => {
    const vis = st.zones.filter((z) => z.dernier_passage && z.dernier_passage.couverture >= 0.03);
    const sst = vis.map((z) => z.dernier_passage.sst).filter((x) => x != null);
    return [
      [st.zones.length, "Zones mémorisées"],
      [vis.length ? `${fmt((vis.reduce((s, z) => s + z.dernier_passage.couverture, 0) / vis.length) * 100)} %` : "—", "Couverture moyenne"],
      [st.zones.filter((z) => niveauZone(z) === "tres").length, "Zones critiques"],
      [alertesEnCours.length, "Alertes en cours"],
      [sst.length ? `${fmt(sst.reduce((a, b) => a + b, 0) / sst.length, 1)} °C` : "—", "Eau (Open-Meteo)"],
    ];
  }, [st.zones, alertesEnCours]);

  const dernier = st.journal[0];

  /* ================= actions du panneau de droite ================= */
  const onUpload = useCallback(async (zone, fichier) => {
    const d = telemetryRef.current.drone;
    setMessage("Analyse de la photo : YOLO espèce, YOLO état, Transformer de gravité…");
    try {
      const r = await pg.analyser({ fichier, lat: zone?.lat ?? d.lat, lon: zone?.lon ?? d.lon, zoneId: zone?.id });
      setMessage(r.resume);
      await refresh();
      setSelZone(r.zone.id);
    } catch (e) {
      setMessage(String(e.message).includes("503")
        ? "Aucun modèle YOLO configuré sur l'API : lancez-la avec PG_MODEL=chemin\\vers\\best.pt pour analyser une photo quelconque."
        : `Analyse impossible : ${e.message}`);
    }
  }, [refresh]);

  const panelProps = {
    view, st, selZone, onSelectZone: setSelZone, telemetry, enCours: enCours !== null, plume, setPlume, apiOk, apiErreur, n8nOk,
    onVoirCarte: (z) => { setFocusTarget({ lat: z.lat, lon: z.lon, _ts: Date.now() }); setSelZone(z.id); },
    onMessage: setMessage,
    onPreparer: () => lancer("prep", () => preparerDemo(ctx)),
    onSendDrone: (z) => lancer("drone", (av) => envoyerSur(ctx, z, av)),
    onRetourBase: () => lancer("drone", () => retourBase(ctx)),
    onFocus: (z) => { setFocusTarget({ lat: z.lat, lon: z.lon, _ts: Date.now() }); if (screen === "map") setScreen("split"); },
    onUpload,
    onCloreAlerte: async (id) => { await pg.statutAlerte(id, "close", "close par l'opérateur"); refresh(); },
    onVerifierSatellite: async () => {
      const s = await pg.satellite().catch(() => null);
      if (s?.suspicion) setPlume({ lat: s.lat + 0.004, lon: s.lon + 0.008, r: 1300 });
      setMessage(s ? (s.suspicion ? `Sentinel-2 (${s.mode}) : eau ${s.rapport} fois plus trouble que le large. Suspicion de rejet.` : "Sentinel-2 : rien d'anormal.") : "Satellite indisponible.");
    },
    onCopier: (quoi) => navigator.clipboard?.writeText(JSON.stringify(quoi === "zones" ? st.zones : st.alertes, null, 1)).then(() => setMessage("Copié dans le presse-papiers.")),
    amal: {
      demoRunning,
      onToggleDemo: async () => {
        const r = await fetch(demoRunning ? "/api/demo/stop" : "/api/demo/start", { method: "POST" }).catch(() => null);
        if (r?.ok) setDemoRunning(Boolean((await r.json()).running));
        else setMessage("Serveur du jumeau (port 8000) injoignable.");
      },
      sidebar: {
        posidoniaSites: amalSites, alerts: amalAlerts, missions: amalMissions, selectedAlert, onSelectAlert: setSelectedAlert,
        onFocusLocation: (l) => setFocusTarget({ ...l, _ts: Date.now() }),
        onUpdatePosidoniaStatus: () => {}, onDeletePosidonia: () => {}, onResetPosidonia: () => {},
        missionError,
        onCreateMission: async (payload) => {
          setMissionError("");
          const r = await fetch("/api/missions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).catch(() => null);
          if (!r) return setMissionError("Serveur du jumeau (port 8000) injoignable.");
          if (!r.ok) return setMissionError((await r.json().catch(() => ({}))).detail || "Mission refusée par la barrière de sécurité.");
          const m = await r.json();
          setAmalMissions((p) => [m, ...p.filter((x) => x.mission !== m.mission)]);
        },
        onCompleteMission: async (id) => {
          const r = await fetch(`/api/missions/${id}/complete`, { method: "POST" }).catch(() => null);
          if (r?.ok) { const m = await r.json(); setAmalMissions((p) => p.map((x) => (x.mission === m.mission ? m : x))); loadAmal(); }
        },
      },
    },
  };

  const onSelectSite = useCallback((props) => {
    if (props?.pg_id != null && props.pg_id !== "null") setSelZone(Number(props.pg_id));
    else setSelectedAlert(props);
  }, []);

  const show3d = screen === "3d" || screen === "split";
  const showMap = screen === "map" || screen === "split";

  return (
    <div className="app">
      <nav className="rail" aria-label="Sections">
        <div className="logo" title="PosidoniaGuard"><Leaf size={24} /></div>
        {RAIL.map((it) => (
          <button key={it.id} className="rail-btn" aria-pressed={view === it.id && !selZone} onClick={() => { setView(it.id); setSelZone(null); }} title={it.label}>
            <it.Icon size={21} strokeWidth={1.8} />
            {it.label}
            {it.id === "alert" && alertesEnCours.length > 0 && <span className="rail-badge">{alertesEnCours.length}</span>}
          </button>
        ))}
        <div className="rail-foot">Golfe de Gabès</div>
      </nav>

      <header className="top">
        <div>
          <h1>Posidonia<em>Guard</em> · golfe de Gabès</h1>
          <p className="sub">Drone sous-marin connecté · YOLO + Transformer · agents IA n8n</p>
        </div>
        <div className="kpis">
          {kpi.map(([v, l]) => (<div className="kpi" key={l}><b>{v}</b><span>{l}</span></div>))}
        </div>
        <div className="chips">
          <button className={`chip ${apiOk ? "live" : "ko"}`} onClick={() => { setView("doc"); setSelZone(null); }} title={apiErreur || "API d'analyse (port 8100)"}><i />{apiOk === false ? "API d'analyse injoignable" : "API d'analyse"}</button>
          <span className={`chip ${n8nOk ? "live" : "ko"}`} title="n8n (port 5678)"><i />{n8nOk ? "Agents IA actifs" : "Agents IA arrêtés"}</span>
          <span className={`chip ${wsConnected ? "live" : ""}`}><i />{wsConnected ? "Jumeau connecté" : "Jumeau hors ligne"}</span>
          <Horloge />
        </div>
      </header>

      <main className="center">
        <div className="vues-switch" role="group" aria-label="Affichage">
          {[["split", "Carte + 3D", LayoutDashboard], ["map", "Carte GPS", MapIcon], ["3d", "Jumeau 3D", Box]].map(([k, l, I]) => (
            <button key={k} className={`btn sm ${screen === k ? "btn-primary" : ""}`} onClick={() => setScreen(k)}><I size={13} /> {l}</button>
          ))}
        </div>
        <div className={`views ${screen === "split" ? "split" : ""}`}>
          {showMap && (
            <section className="card" aria-label="Carte GPS">
              <div className="cardh"><h2><span className="ico"><MapIcon size={15} /></span>Carte GPS</h2><small>Cliquez une zone pour sa fiche</small></div>
              <div className="fig on-dark"><div className="fig-inner">
                <PosidoniaMapView
                  compact
                  telemetry={telemetry}
                  trail={trail}
                  alerts={alertsCarte}
                  posidoniaSites={sitesCarte}
                  missions={amalMissions}
                  boats={bateaux}
                  curtains={curtains}
                  plume={plume}
                  labels={etiquettes}
                  route={route}
                  onSavePosidonia={() => {}}
                  onSelectSiteForMission={onSelectSite}
                  onFocusIn3D={(l) => setFocusTarget({ ...l, _ts: Date.now() })}
                  onManualMoveDrone={(d) => poserDrone({ ...d, alt_m: -3 })}
                  onTriggerGeolocate={() => setView("det")}
                  focusTarget={focusTarget}
                />
              </div></div>
              <div className="legend">
                {[["#0b6b3a", "Posidonie (à évaluer)"], ["#7fd14a", "Cymodocée (à évaluer)"], ["#1f9d63", "Sain"], ["#2a9bd0", "Très peu infecté (< 10 %)"], ["#e0971a", "Moyennement (10–40 %)"], ["#e0604b", "Critique (≥ 40 %)"], ["#7d8f95", "Ancienne zone"], ["#ffd166", "Bateau / rideau"]].map(([c, l]) => (
                  <span key={l}><i style={{ background: c }} />{l}</span>
                ))}
              </div>
            </section>
          )}
          {show3d && (
            <section className="card" aria-label="Jumeau numérique 3D">
              <div className="cardh"><h2><span className="ico"><Box size={15} /></span>Jumeau 3D · caméra du drone</h2><small>Glisser : tourner · molette : zoom</small></div>
              <div className="fig on-dark"><div className="fig-inner">
                <Twin3DView
                  telemetry={telemetry}
                  trail={trail}
                  alerts={alertsCarte}
                  posidoniaSites={sitesJumeau}
                  missions={amalMissions}
                  focusTarget={focusTarget}
                  wsConnected={wsConnected}
                  autoGeolocate={false}
                  onToggleAutoGeolocate={() => {}}
                  onTriggerGeolocate={() => setView("det")}
                  onManualMoveDrone={(d) => poserDrone(d)}
                  lastGeolocEvent={message}
                />
                {photo && (
                  <div className="cam-drone">
                    <div className="cam-titre">Caméra du drone · {photo.titre}</div>
                    <div className="cam-img">
                      <img src={photo.url} alt={photo.titre} />
                      <svg viewBox="0 0 640 640" preserveAspectRatio="none">
                        {(photo.dets || []).map((d, i) => (
                          <g key={i}>
                            <rect x={d.box[0]} y={d.box[1]} width={d.box[2] - d.box[0]} height={d.box[3] - d.box[1]} fill="none" stroke={d.classe === "posidonie" ? "#16c060" : "#ff9a3c"} strokeWidth="6" />
                          </g>
                        ))}
                      </svg>
                    </div>
                    <div className="cam-leg">{photo.legende ? photo.legende : (photo.dets || []).length ? `${photo.dets.length} détection(s) · ${[...new Set(photo.dets.map((d) => (d.classe === "posidonie" ? "posidonie" : "cymodocée")))].join(", ")}` : "aucune herbe détectée"}</div>
                    <button className="cam-x" onClick={() => setPhoto(null)} aria-label="Fermer">×</button>
                  </div>
                )}
              </div></div>
              <div className="legend">
                <span><i style={{ background: "#0e8a45" }} />Posidonie</span>
                <span><i style={{ background: "#86d84c" }} />Cymodocée</span>
                <span><i style={{ background: "#d9c79b" }} />Herbier infecté</span>
                <span><i style={{ background: "#a08660" }} />Fond nu</span>
              </div>
            </section>
          )}
        </div>

        <div className="scen">
          {SCENARIOS.map((s, i) => (
            <div key={s.titre} className={`sc ${enCours === i ? "on" : ""}`}>
              <h3><em>{i + 1}</em>{s.titre}</h3>
              <p>{s.texte}</p>
              <div className="prog"><i style={{ width: `${(prog[i] || 0) * 100}%` }} /></div>
              <button className="btn btn-primary" disabled={enCours !== null} onClick={() => lancer(i, (av) => s.run(ctx, av))}>
                <Play size={14} />{enCours === i ? "En cours…" : "Lancer"}
              </button>
            </div>
          ))}
        </div>

        <div className="ticker">
          <b>{dernier ? dernier.agent : "Prêt"}</b>
          <span>{message && enCours !== null ? message : dernier ? dernier.message : "Préparez la démo (Vue d'ensemble), puis lancez un scénario. Les agents pilotent le drone, analysent et alertent."}</span>
        </div>
      </main>

      <aside className="side">
        <InfoPanel {...panelProps} />
      </aside>
    </div>
  );
}
