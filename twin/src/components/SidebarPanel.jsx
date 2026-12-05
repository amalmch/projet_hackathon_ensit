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
import posidoniaPhoto from "../assets/posidonia.jpg";

const STATUS_LABELS = {
  healthy: "Sain (protégé)",
  infected: "Contaminé",
  dead_matte: "Matte morte",
  disinfected: "Désinfecté",
};

const STATUS_COLOR = {
  healthy: "#35b274",
  infected: "#d6b25e",
  dead_matte: "#a0825a",
  disinfected: "#2a9bd0",
};

const SEV_COLOR = { critique: "#e0604b", haute: "#e0604b", moyenne: "#e0971a", basse: "#2a9bd0" };

const REMEDY_OPTIONS = [
  { value: "argile_modifiee", label: "Argile modifiée (algues toxiques Karenia)" },
  { value: "bioremediation_hydrocarbures", label: "Agent de bioremédiation (hydrocarbures)" },
  { value: "prelevement_eau_preuve", label: "Prélèvement d’eau + alerte (phosphogypse GCT)" },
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
  missionError,
  tab = "posidonia",
  onTabChange = () => {},
}) {
  const [showAllSites, setShowAllSites] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [remede, setRemede] = useState("argile_modifiee");
  const [dose, setDose] = useState(12);
  const [operatorName, setOperatorName] = useState("operateur_1");

  const selected = posidoniaSites.find((s) => s.id === selectedId) || null;
  const visibleSites = showAllSites ? posidoniaSites : posidoniaSites.slice(0, 40);
  const visibleAlerts = alerts.slice(0, 40);

  const total = posidoniaSites.length || 1;
  const healthyCount = posidoniaSites.filter((s) => s.status === "healthy").length;
  const contaminatedCount = posidoniaSites.filter(
    (s) => s.status === "infected" || s.status === "dead_matte"
  ).length;
  const disinfectedCount = posidoniaSites.filter((s) => s.status === "disinfected").length;
  const pct = (n) => Math.round((n / total) * 100);

  const handlePlanFromTarget = (target) => {
    // 140 m × 140 m spray polygon centred on the target
    const dLat = 0.0011;
    const dLon = 0.0013;
    const r = (v) => Number(v.toFixed(6));
    const zone = [
      [r(target.lat + dLat), r(target.lon - dLon)],
      [r(target.lat + dLat), r(target.lon + dLon)],
      [r(target.lat - dLat), r(target.lon + dLon)],
      [r(target.lat - dLat), r(target.lon - dLon)],
    ];
    onCreateMission({
      alerte: target.id,
      remede,
      zone,
      zones_interdites: "herbier_mask_v3.geojson",
      dose_l_par_ha: Number(dose) || 0,
      valide_par: operatorName || "operateur_1",
    });
    onTabChange("missions");
  };

  const pickSite = (site) => {
    setSelectedId(site.id);
    onFocusLocation({ lat: site.lat, lon: site.lon });
  };

  return (
    <>
      {/* ---------- zone sheet ---------- */}
      <section className="hero">
        <img src={posidoniaPhoto} alt="Herbier de Posidonia oceanica" />
        {selected && (
          <button className="hero-x" onClick={() => setSelectedId(null)} title="Fermer la fiche">
            <X size={15} />
          </button>
        )}
        <div className="hero-cap">
          <div className="eyebrow">{selected ? "Fiche de zone" : "Posidonia oceanica"}</div>
          <h2>{selected ? selected.name : "Herbiers du golfe de Gabès"}</h2>
        </div>
      </section>

      {selected ? (
        <section className="panel">
          <div className="coord">
            <b>
              {selected.lat.toFixed(6)}° N · {selected.lon.toFixed(6)}° E
            </b>
          </div>
          <dl className="kv">
            <dt>Statut</dt>
            <dd>
              <span className={`pill ${selected.status}`}>
                {STATUS_LABELS[selected.status] || selected.status}
              </span>
            </dd>
            <dt>Profondeur</dt>
            <dd>−{selected.depth_m} m</dd>
            <dt>Surface</dt>
            <dd>{selected.surf_ha} ha</dd>
            {selected.infection_cause && (
              <>
                <dt>Cause</dt>
                <dd>{selected.infection_cause}</dd>
              </>
            )}
          </dl>
          {selected.notes && (
            <p className="muted-line" style={{ margin: "10px 0 0" }}>
              {selected.notes}
            </p>
          )}
          <div className="hud-actions" style={{ marginTop: 12 }}>
            <button className="btn sm" onClick={() => onFocusLocation({ lat: selected.lat, lon: selected.lon })}>
              <Crosshair size={13} /> Localiser
            </button>
            {selected.status === "infected" && (
              <button className="btn btn-primary sm" onClick={() => handlePlanFromTarget(selected)}>
                <Droplets size={13} /> Planifier remède
              </button>
            )}
            {selected.status !== "disinfected" && selected.status !== "healthy" && (
              <button className="btn sm" onClick={() => onUpdatePosidoniaStatus(selected.id, "disinfected")}>
                <CheckCircle2 size={13} /> Marquer désinfecté
              </button>
            )}
            <button
              className="btn btn-danger sm"
              title="Supprimer"
              onClick={() => {
                onDeletePosidonia(selected.id);
                setSelectedId(null);
              }}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </section>
      ) : (
        <section className="panel">
          <div className="panel-head">
            <h3>État des herbiers</h3>
            {onResetPosidonia && (
              <button
                className="btn sm"
                onClick={onResetPosidonia}
                title="Supprimer les doublons et revenir aux sites de base"
              >
                Réinitialiser
              </button>
            )}
          </div>
          <div className="hbar">
            <span>Sains</span>
            <div className="t">
              <i style={{ width: `${pct(healthyCount)}%`, background: "#35b274" }} />
            </div>
            <b>{healthyCount}</b>
          </div>
          <div className="hbar">
            <span>Contaminés</span>
            <div className="t">
              <i style={{ width: `${pct(contaminatedCount)}%`, background: "#d6b25e" }} />
            </div>
            <b>{contaminatedCount}</b>
          </div>
          <div className="hbar">
            <span>Désinfectés</span>
            <div className="t">
              <i style={{ width: `${pct(disinfectedCount)}%`, background: "#2a9bd0" }} />
            </div>
            <b>{disinfectedCount}</b>
          </div>
        </section>
      )}

      {/* ---------- tabs ---------- */}
      <div className="seg" role="tablist">
        {[
          ["posidonia", `Herbiers · ${posidoniaSites.length}`],
          ["alerts", `Alertes · ${alerts.length}`],
          ["missions", `Missions · ${missions.length}`],
        ].map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? "active" : ""}
            onClick={() => onTabChange(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* ---------- lists ---------- */}
      {tab === "posidonia" && (
        <div className="list">
          {visibleSites.length === 0 && <div className="empty">Aucun herbier enregistré pour l’instant.</div>}
          {visibleSites.map((site) => (
            <div
              key={site.id}
              className={`item ${selectedId === site.id ? "sel" : ""}`}
              style={{ "--c": STATUS_COLOR[site.status] }}
              onClick={() => pickSite(site)}
            >
              <div className="r">
                <strong className="item-title">
                  <Leaf size={13} style={{ flexShrink: 0, color: STATUS_COLOR[site.status] }} />
                  <span>{site.name}</span>
                </strong>
                <span className={`pill ${site.status}`}>{STATUS_LABELS[site.status] || site.status}</span>
              </div>
              <div className="coords-line">
                {site.lat.toFixed(5)}°N · {site.lon.toFixed(5)}°E · −{site.depth_m} m · {site.surf_ha} ha
              </div>
              {site.infection_cause && <div className="item-cause">{site.infection_cause}</div>}
              {site.notes && <div className="item-note">{site.notes}</div>}
              <div className="item-actions">
                <button
                  className="btn sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    pickSite(site);
                  }}
                >
                  <Crosshair size={12} /> Localiser
                </button>
                {site.status === "infected" && (
                  <button
                    className="btn btn-primary sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePlanFromTarget(site);
                    }}
                  >
                    <Droplets size={12} /> Planifier remède
                  </button>
                )}
                {site.status !== "disinfected" && site.status !== "healthy" && (
                  <button
                    className="btn sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdatePosidoniaStatus(site.id, "disinfected");
                    }}
                  >
                    <CheckCircle2 size={12} /> Désinfecter
                  </button>
                )}
                <button
                  className="btn btn-danger sm"
                  style={{ marginLeft: "auto" }}
                  title="Supprimer"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (selectedId === site.id) setSelectedId(null);
                    onDeletePosidonia(site.id);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
          {posidoniaSites.length > 40 && !showAllSites && (
            <button className="btn" onClick={() => setShowAllSites(true)}>
              Afficher les {posidoniaSites.length} sites
            </button>
          )}
        </div>
      )}

      {tab === "alerts" && (
        <div className="list">
          {visibleAlerts.length === 0 && <div className="empty">Aucune alerte active.</div>}
          {visibleAlerts.map((alert) => (
            <div
              key={alert.id}
              className={`item ${selectedAlert?.id === alert.id ? "sel" : ""}`}
              style={{ "--c": SEV_COLOR[alert.sev?.toLowerCase()] || "#2a9bd0" }}
              onClick={() => onFocusLocation({ lat: alert.lat, lon: alert.lon })}
            >
              <div className="r">
                <strong className="item-title">
                  <AlertTriangle
                    size={13}
                    style={{ flexShrink: 0, color: SEV_COLOR[alert.sev?.toLowerCase()] || "#2a9bd0" }}
                  />
                  <span>{alert.type}</span>
                </strong>
                <span className={`pill ${alert.sev?.toLowerCase()}`}>{alert.sev}</span>
              </div>
              <div className="coords-line">
                {alert.id} · {alert.lat.toFixed(5)}°N · {alert.lon.toFixed(5)}°E · {alert.surf} ha
              </div>
              <small>
                Source : {alert.src} · confiance {Math.round(alert.conf * 100)} %
                {alert.boat ? " · navire détecté" : ""}
              </small>
              <div className="item-actions">
                <button
                  className="btn sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onFocusLocation({ lat: alert.lat, lon: alert.lon });
                  }}
                >
                  <Crosshair size={12} /> Localiser
                </button>
                <button
                  className="btn btn-primary sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAlert(alert);
                    handlePlanFromTarget(alert);
                  }}
                >
                  <Droplets size={12} /> Valider la désinfection
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "missions" && (
        <div className="list">
          <section className="panel">
            <h3 style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              Intervention drone <ShieldCheck size={16} />
            </h3>
            <p className="muted-line" style={{ margin: "0 0 8px" }}>
              Barrière de sécurité active : toute zone chevauchant un herbier sain est bloquée par le serveur.
            </p>
            <select className="select-field" value={remede} onChange={(e) => setRemede(e.target.value)}>
              {REMEDY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div className="form-grid" style={{ marginTop: 8 }}>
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
              <div className="notice" style={{ marginTop: 8 }}>
                {missionError}
              </div>
            )}
          </section>

          {missions.length === 0 && (
            <div className="empty">
              Aucune mission validée. Choisissez un herbier contaminé ou une alerte pour planifier une
              désinfection ciblée.
            </div>
          )}

          {missions.map((m) => (
            <div
              key={m.mission}
              className="item"
              style={{ "--c": m.status === "completed" ? "#2a9bd0" : "#35b274", cursor: "default" }}
            >
              <div className="r">
                <strong className="item-title">
                  <span>
                    {m.mission} → {m.alerte}
                  </span>
                </strong>
                <span className={`pill ${m.status === "completed" ? "disinfected" : "healthy"}`}>
                  {m.status === "completed" ? "Exécutée" : "Validée"}
                </span>
              </div>
              <small>
                Remède : <b>{m.remede}</b> · dose <b>{m.dose_l_par_ha} L/ha</b>
                <br />
                Validé par <b>{m.valide_par}</b> · exclusion : {m.zones_interdites}
              </small>
              {m.status !== "completed" && (
                <div className="item-actions">
                  <button className="btn btn-primary sm" onClick={() => onCompleteMission(m.mission)}>
                    <CheckCircle2 size={13} /> Déclencher l’épandage
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export default memo(SidebarPanel);