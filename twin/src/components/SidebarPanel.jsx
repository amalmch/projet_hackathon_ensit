import React, { memo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Droplets,
  Leaf,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";

const STATUS_LABELS = {
  healthy: "Sain (Interdit)",
  infected: "Contaminé",
  dead_matte: "Matte morte",
  disinfected: "Désinfecté",
};

const REMEDY_OPTIONS = [
  { value: "argile_modifiee", label: "Argile modifiée (Algues toxiques Karenia)" },
  { value: "bioremediation_hydrocarbures", label: "Agent bioremédiation (Hydrocarbures)" },
  { value: "prelevement_eau_preuve", label: "Prélèvement eau + alerte (Phosphogypse GCT)" },
];

function SidebarPanel({
  posidoniaSites,
  alerts,
  missions,
  selectedAlert,
  onSelectAlert,
  onFocusLocation,
  onUpdatePosidoniaStatus,
  onDeletePosidonia,
  onResetPosidonia,
  onCreateMission,
  onCompleteMission,
  onClose,
  missionError,
}) {
  const [tab, setTab] = useState("posidonia");
  const [showAllSites, setShowAllSites] = useState(false);
  const [remede, setRemede] = useState("argile_modifiee");
  const [dose, setDose] = useState(12);
  const [operatorName, setOperatorName] = useState("operateur_1");

  const visibleSites = showAllSites ? posidoniaSites : posidoniaSites.slice(0, 40);
  const visibleAlerts = alerts.slice(0, 40);
  const contaminatedCount = posidoniaSites.filter((s) => s.status === "infected" || s.status === "dead_matte").length;
  const healthyCount = posidoniaSites.filter((s) => s.status === "healthy").length;
  const disinfectedCount = posidoniaSites.filter((s) => s.status === "disinfected").length;

  const handlePlanFromTarget = (target) => {
    // Build a 140m x 140m spray polygon centered on the target
    const dLat = 0.0011;
    const dLon = 0.0013;
    const zone = [
      [Number((target.lat + dLat).toFixed(6)), Number((target.lon - dLon).toFixed(6))],
      [Number((target.lat + dLat).toFixed(6)), Number((target.lon + dLon).toFixed(6))],
      [Number((target.lat - dLat).toFixed(6)), Number((target.lon + dLon).toFixed(6))],
      [Number((target.lat - dLat).toFixed(6)), Number((target.lon - dLon).toFixed(6))],
    ];
    onCreateMission({
      alerte: target.id,
      remede,
      zone,
      zones_interdites: "herbier_mask_v3.geojson",
      dose_l_par_ha: Number(dose) || 0,
      valide_par: operatorName || "operateur_1",
    });
    setTab("missions");
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-tabs" style={{ gridTemplateColumns: onClose ? "1fr 1fr 1fr auto" : "repeat(3, 1fr)" }}>
        <button
          className={`sidebar-tab ${tab === "posidonia" ? "active" : ""}`}
          onClick={() => setTab("posidonia")}
        >
          Posidonia ({posidoniaSites.length})
        </button>
        <button
          className={`sidebar-tab ${tab === "alerts" ? "active" : ""}`}
          onClick={() => setTab("alerts")}
        >
          Alertes ({alerts.length})
        </button>
        <button
          className={`sidebar-tab ${tab === "missions" ? "active" : ""}`}
          onClick={() => setTab("missions")}
        >
          Désinfection ({missions.length})
        </button>
        {onClose && (
          <button
            className="sidebar-tab"
            style={{ padding: "10px 12px" }}
            onClick={onClose}
            title="Fermer le panneau"
          >
            <X size={15} />
          </button>
        )}
      </div>

      <div className="sidebar-body">
        {tab === "posidonia" && (
          <>
            <div className="item-card" style={{ background: "rgba(16, 185, 129, 0.08)" }}>
              <div className="telemetry-grid" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
                <div>
                  <div className="metric-label">Sains</div>
                  <div className="metric-val" style={{ color: "#6ee7b7" }}>{healthyCount}</div>
                </div>
                <div>
                  <div className="metric-label">Contaminés</div>
                  <div className="metric-val" style={{ color: "#e7d7ad" }}>{contaminatedCount}</div>
                </div>
                <div>
                  <div className="metric-label">Désinfectés</div>
                  <div className="metric-val" style={{ color: "#7dd3fc" }}>{disinfectedCount}</div>
                </div>
              </div>
              {onResetPosidonia && (
                <div style={{ marginTop: 8, display: "flex", justifyContent: "flex-end" }}>
                  <button
                    className="btn"
                    style={{ fontSize: 11, padding: "4px 9px" }}
                    onClick={onResetPosidonia}
                    title="Supprimer les doublons et revenir aux sites de base"
                  >
                    Réinitialiser les sites
                  </button>
                </div>
              )}
            </div>

            {visibleSites.map((site) => (
              <div key={site.id} className="item-card">
                <div className="item-header">
                  <strong style={{ fontSize: 13 }}>
                    <Leaf size={12} style={{ marginRight: 5, verticalAlign: "-1px" }} />
                    {site.name}
                  </strong>
                  <span className={`badge ${site.status}`}>
                    {STATUS_LABELS[site.status] || site.status}
                  </span>
                </div>

                <div className="coords-line">
                  {site.lat.toFixed(6)}°N · {site.lon.toFixed(6)}°E · -{site.depth_m}m · {site.surf_ha} ha
                </div>

                {site.infection_cause && (
                  <div className="muted-line" style={{ color: "#e7d7ad" }}>
                    {site.infection_cause}
                  </div>
                )}

                {site.notes && <div className="muted-line">{site.notes}</div>}

                <div className="hud-actions" style={{ marginTop: 4 }}>
                  <button
                    className="btn"
                    onClick={() => onFocusLocation({ lat: site.lat, lon: site.lon })}
                  >
                    <Crosshair size={12} />
                    Localiser
                  </button>

                  {site.status === "infected" && (
                    <button
                      className="btn btn-primary"
                      onClick={() => handlePlanFromTarget(site)}
                    >
                      <Droplets size={12} />
                      Planifier Remède
                    </button>
                  )}

                  {site.status !== "disinfected" && site.status !== "healthy" && (
                    <button
                      className="btn"
                      onClick={() => onUpdatePosidoniaStatus(site.id, "disinfected")}
                    >
                      <CheckCircle2 size={12} />
                      Marquer Désinfecté
                    </button>
                  )}

                  <button
                    className="btn btn-danger"
                    title="Supprimer"
                    onClick={() => onDeletePosidonia(site.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}

            {posidoniaSites.length > 40 && !showAllSites && (
              <button className="btn" onClick={() => setShowAllSites(true)}>
                Afficher tous les {posidoniaSites.length} sites
              </button>
            )}
          </>
        )}

        {tab === "alerts" && (
          <>
            {visibleAlerts.map((alert) => (
              <div
                key={alert.id}
                className="item-card"
                style={{
                  borderColor:
                    selectedAlert?.id === alert.id ? "rgba(56,189,248,0.6)" : undefined,
                }}
              >
                <div className="item-header">
                  <strong style={{ fontSize: 13 }}>
                    <AlertTriangle size={12} style={{ marginRight: 5, verticalAlign: "-1px" }} />
                    {alert.id} · {alert.type}
                  </strong>
                  <span className={`badge ${alert.sev?.toLowerCase()}`}>{alert.sev}</span>
                </div>

                <div className="coords-line">
                  {alert.lat.toFixed(6)}°N · {alert.lon.toFixed(6)}°E · {alert.surf} ha
                </div>

                <div className="muted-line">
                  Source: {alert.src} · Confiance: {Math.round(alert.conf * 100)}%
                  {alert.boat ? " · Navire détecté" : ""}
                </div>

                <div className="hud-actions" style={{ marginTop: 4 }}>
                  <button
                    className="btn"
                    onClick={() => onFocusLocation({ lat: alert.lat, lon: alert.lon })}
                  >
                    <Crosshair size={12} />
                    Voir
                  </button>
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      onSelectAlert(alert);
                      handlePlanFromTarget(alert);
                    }}
                  >
                    <Droplets size={12} />
                    Valider Désinfection
                  </button>
                </div>
              </div>
            ))}
          </>
        )}

        {tab === "missions" && (
          <>
            <div className="item-card">
              <div className="hud-title" style={{ marginBottom: 4 }}>
                <span>Paramètres Intervention Drone</span>
                <ShieldCheck size={14} />
              </div>
              <div className="muted-line" style={{ marginBottom: 6 }}>
                Barrière de sécurité active : toute zone chevauchant un herbier sain est
                automatiquement bloquée par le serveur.
              </div>
              <select
                className="select-field"
                value={remede}
                onChange={(e) => setRemede(e.target.value)}
              >
                {REMEDY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <div className="form-grid" style={{ marginTop: 6 }}>
                <input
                  className="input-field"
                  type="number"
                  value={dose}
                  onChange={(e) => setDose(e.target.value)}
                  placeholder="Dose (L/ha)"
                />
                <input
                  className="input-field"
                  value={operatorName}
                  onChange={(e) => setOperatorName(e.target.value)}
                  placeholder="Opérateur"
                />
              </div>
              {missionError && (
                <div
                  className="muted-line"
                  style={{
                    color: "#fca5a5",
                    background: "rgba(220,38,38,0.18)",
                    padding: "6px 8px",
                    borderRadius: 6,
                    marginTop: 6,
                  }}
                >
                  {missionError}
                </div>
              )}
            </div>

            {missions.length === 0 && (
              <div className="muted-line">
                Aucune mission validée. Sélectionnez un site infecté ou une alerte pour planifier
                une désinfection ciblée.
              </div>
            )}

            {missions.map((m) => (
              <div key={m.mission} className="item-card">
                <div className="item-header">
                  <strong style={{ fontSize: 13 }}>
                    {m.mission} → {m.alerte}
                  </strong>
                  <span className={`badge ${m.status === "completed" ? "disinfected" : "healthy"}`}>
                    {m.status === "completed" ? "Exécutée" : "Validée"}
                  </span>
                </div>
                <div className="muted-line">
                  Remède: <b>{m.remede}</b> · Dose: <b>{m.dose_l_par_ha} L/ha</b>
                  <br />
                  Validé par: <b>{m.valide_par}</b> · Exclusion: {m.zones_interdites}
                </div>
                {m.status !== "completed" && (
                  <div className="hud-actions" style={{ marginTop: 4 }}>
                    <button
                      className="btn btn-primary"
                      onClick={() => onCompleteMission(m.mission)}
                    >
                      <CheckCircle2 size={12} />
                      Déclencher Épandage &amp; Marquer Désinfecté
                    </button>
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}

export default memo(SidebarPanel);