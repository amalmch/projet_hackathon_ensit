import React, { memo, useEffect, useState } from "react";
import { ArrowLeft, Copy, Crosshair, Navigation, Send, Upload } from "lucide-react";
import { NIVEAUX, dms, fmt, niveauZone, pg, typeAlerte } from "../api/pg.js";
import SidebarPanel from "./SidebarPanel.jsx";

const Pill = ({ n, suffixe }) => (
  <span className="pill" style={{ background: NIVEAUX[n].color, color: "#fff" }}>
    {NIVEAUX[n].label}
    {suffixe ? ` · ${suffixe}` : ""}
  </span>
);

const Evol = ({ v }) =>
  v == null ? <span>—</span> : (
    <b style={{ color: v > 2 ? "#1f9d63" : v < -2 ? "#e0604b" : "#66888f" }}>
      {v > 0 ? "+" : ""}
      {fmt(v, 1)} %
    </b>
  );

const heure = (t) => (t ? new Date(t).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");

function Barre({ label, v, color }) {
  return (
    <div className="bar">
      <span>{label}</span>
      <div className="t">
        <i style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%`, background: color }} />
      </div>
      <b>{fmt(v * 100)} %</b>
    </div>
  );
}

function Courbe({ passages }) {
  if (!passages || passages.length < 2) return <p className="muted-line">Un seul passage pour l'instant : la courbe apparaît au prochain check-up.</p>;
  const v = passages.map((p) => p.analyse.couverture_totale);
  const mn = Math.min(...v) - 0.05, mx = Math.max(...v) + 0.05, W = 300, H = 60;
  const pts = v.map((x, i) => [(i * W) / (v.length - 1), H - 6 - ((x - mn) / (mx - mn || 1)) * (H - 12)]);
  const monte = v[v.length - 1] >= v[0];
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label="Évolution de la couverture">
      <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={monte ? "#1f9d63" : "#e0604b"} strokeWidth="3" vectorEffect="non-scaling-stroke" />
      {pts.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r="4" fill="#0b2f3a" />)}
    </svg>
  );
}

function ZoneCard({ zone, onBack, onSendDrone, onFocus, onUpload, enCours }) {
  const [hist, setHist] = useState(null);
  const [copie, setCopie] = useState(false);
  const d = zone.dernier_passage;
  const n = niveauZone(zone);
  useEffect(() => {
    let ok = true;
    pg.historique(zone.id).then((h) => ok && setHist(h)).catch(() => {});
    return () => (ok = false);
  }, [zone.id, d?.t]);
  const img = pg.image(d?.image_annotee);
  const copier = () => {
    const t = `${zone.lat.toFixed(6)}, ${zone.lon.toFixed(6)}`;
    navigator.clipboard?.writeText(t).then(() => setCopie(true), () => setCopie(true));
  };
  const pire = d?.infection_details?.filter(Boolean) || [];
  return (
    <div className="panel">
      <button className="btn sm" onClick={onBack}><ArrowLeft size={13} /> Retour</button>
      <h3 className="zone-titre">{zone.nom}</h3>
      <p className="muted-line">{zone.origine === "historique" ? zone.note || "Ancienne zone d'herbier" : "Zone suivie par le drone"} · <Pill n={n} /></p>
      <h4>Dernière photo du drone</h4>
      {img ? <img className="photo" src={img} alt={`Dernière photo de ${zone.nom}`} /> : <div className="photo vide">Pas encore de photo : zone jamais visitée.</div>}
      <div className="coord">
        <b>{zone.lat.toFixed(6)}° N, {zone.lon.toFixed(6)}° E</b>
        <span>{dms(zone.lat, "N", "S")} · {dms(zone.lon, "E", "O")}</span>
      </div>
      {d && d.couverture >= 0.03 && (
        <>
          <h4>Couverture (YOLO espèce)</h4>
          <Barre label="Posidonie" v={d.posidonie} color="#0e8a45" />
          <Barre label="Cymodocée" v={d.cymodocee} color="#86d84c" />
          <Barre label="Fond nu" v={Math.max(0, 1 - d.couverture)} color="#c4a46a" />
          <h4>Santé (YOLO état + Transformer)</h4>
          <dl className="kv">
            <dt>Niveau</dt><dd><Pill n={n} /></dd>
            <dt>Tissu abîmé</dt><dd>{fmt(d.necrose * 100, 1)} %</dd>
            {pire.length > 0 && (<><dt>Herbes infectées</dt><dd>{pire.join(" ; ")}</dd></>)}
            <dt>Évolution (30 j)</dt><dd><Evol v={d.evolution_pct} /> {d.tendance ? `(${d.tendance})` : "(premier passage)"}</dd>
            <dt>Température</dt><dd>{d.sst != null ? `${fmt(d.sst, 1)} °C` : "—"}</dd>
            <dt>Dernier passage</dt><dd>{heure(d.t)} · {d.n_passages} passage(s)</dd>
          </dl>
          {d.recolonisation && <p className="note">La cymodocée progresse sur le fond nu : début probable de recolonisation.</p>}
          <p className="note">Seuils du Transformer : moins de 10 % de tissu abîmé = très peu infecté · 10 à 40 % = moyennement · 40 % et plus = infection critique (repères du Wasting Index, Burdick et al., 1993).</p>
          <h4>Historique de couverture</h4>
          <Courbe passages={hist?.passages} />
        </>
      )}
      {d && d.couverture < 0.03 && <p className="note">Fond nu à l'endroit d'un ancien herbier : zone candidate à la restauration (boutures, récifs), après avis de l'INSTM.</p>}
      <label className="up">
        <Upload size={14} /> Ajouter une photo à cette zone (analyse YOLO + Transformer)
        <input type="file" accept="image/*" onChange={(e) => e.target.files[0] && onUpload(zone, e.target.files[0])} />
      </label>
      <div className="row">
        <button className="btn btn-primary sm" disabled={enCours} onClick={() => onSendDrone(zone)}><Send size={13} /> Envoyer le drone</button>
        <button className="btn sm" onClick={() => onFocus(zone)}><Crosshair size={13} /> Voir en 3D</button>
        <button className="btn sm" onClick={copier}><Copy size={13} /> {copie ? "Copié" : "Copier les coordonnées"}</button>
      </div>
    </div>
  );
}

function ListeZones({ zones, onSelect }) {
  if (!zones.length) return <p className="empty">Aucune zone en mémoire. Cliquez « Préparer la démo » (Vue d'ensemble).</p>;
  return (
    <div className="list">
      {zones.map((z) => {
        const n = niveauZone(z), d = z.dernier_passage;
        return (
          <button key={z.id} className="item" onClick={() => onSelect(z.id)}>
            <div className="r"><strong>{z.nom}</strong><Pill n={n} /></div>
            <small>
              {d ? `Posidonie ${fmt(d.posidonie * 100)} % · cymodocée ${fmt(d.cymodocee * 100)} % · évolution ${d.evolution_pct == null ? "—" : (d.evolution_pct > 0 ? "+" : "") + d.evolution_pct + " %"}` : z.note || "Jamais visitée"}
            </small>
          </button>
        );
      })}
    </div>
  );
}

function Journal({ journal, n = 40 }) {
  if (!journal.length) return <p className="empty">Aucune décision pour l'instant. Lancez un scénario.</p>;
  return (
    <div className="log">
      {journal.slice(0, n).map((j) => (
        <div key={j.id}>
          <time>{new Date(j.t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</time>
          <b>{j.agent}</b>
          <span>{j.message}</span>
        </div>
      ))}
    </div>
  );
}

function Question() {
  const [q, setQ] = useState("Quelles zones faut-il surveiller en priorité, et pourquoi ?");
  const [r, setR] = useState(null);
  const [att, setAtt] = useState(false);
  const envoyer = async (e) => {
    e.preventDefault();
    setAtt(true);
    try {
      setR(await (await fetch("/n8n/pg-memoire", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: q }) })).json());
    } catch {
      setR({ reponse: "Agent Mémoire injoignable : n8n est-il lancé ?", source: "erreur" });
    }
    setAtt(false);
  };
  return (
    <form className="question" onSubmit={envoyer}>
      <label htmlFor="q">Demander aux agents</label>
      <textarea id="q" rows={2} value={q} onChange={(e) => setQ(e.target.value)} />
      <button className="btn btn-primary sm" disabled={att}>{att ? "L'agent réfléchit…" : "Envoyer à l'agent Mémoire"}</button>
      {r && <p className="reponse">{r.reponse}<small> · {r.source === "modele_de_secours" ? "texte de secours (aucune clé LLM)" : r.source}</small></p>}
    </form>
  );
}

function InfoPanel(props) {
  const { view, st, selZone, onSelectZone, telemetry, amal } = props;
  const zones = st.zones || [];
  const zone = zones.find((z) => z.id === selZone);
  if (zone) return <ZoneCard zone={zone} onBack={() => onSelectZone(null)} {...props} />;
  const ouvertes = (st.alertes || []).filter((a) => !String(a.statut).startsWith("clos"));
  const d = telemetry?.drone;
  const V = {
    vue: () => (
      <>
        <h3>Vue d'ensemble</h3>
        <p className="muted-line">{zones.length} zones en mémoire · {ouvertes.length} alertes en cours</p>
        <div className="row">
          <button className="btn btn-primary sm" disabled={props.enCours} onClick={props.onPreparer}>{zones.length ? "Réinitialiser la démo" : "Préparer la démo"}</button>
        </div>
        <h4>Zones à surveiller en priorité</h4>
        <ListeZones zones={zones.filter((z) => ["tres", "moy", "hist", "nu"].includes(niveauZone(z)))} onSelect={onSelectZone} />
        <Question />
        <h4>Dernières décisions des agents</h4>
        <Journal journal={st.journal || []} n={6} />
      </>
    ),
    drone: () => (
      <>
        <h3>Drone</h3>
        <p className="muted-line">Téléphone Android dans un caisson : caméra, YOLO en local, GPS pris en surface</p>
        <dl className="kv">
          <dt>Phase</dt><dd>{d?.phase || "à la base"}</dd>
          <dt>Position</dt><dd>{d ? `${d.lat.toFixed(5)}° N, ${d.lon.toFixed(5)}° E` : "—"}</dd>
          <dt>Profondeur</dt><dd>{d ? `${fmt(Math.max(0, -d.alt_m), 0)} m` : "—"}</dd>
          <dt>Cap</dt><dd>{d ? `${fmt(d.cap_deg, 0)}°` : "—"}</dd>
          <dt>Mission</dt><dd>{st.missionActive ? `#${st.missionActive.id} · ${st.missionActive.type} · ${st.missionActive.points.length} point(s)` : "aucune"}</dd>
        </dl>
        {st.missionActive && (
          <ol className="pts">{st.missionActive.points.map((p, i) => <li key={i}>{p.nom} <small>({p.action})</small></li>)}</ol>
        )}
        <h4>Mesures embarquées (téléphone)</h4>
        <dl className="kv">
          <dt>Latence</dt><dd>{telemetry?.perf?.latence_ms ? `${fmt(telemetry.perf.latence_ms, 1)} ms` : "en attente du téléphone"}</dd>
          <dt>FPS</dt><dd>{telemetry?.perf?.fps || "—"}</dd>
          <dt>Modèle</dt><dd>YOLO11 TFLite INT8 (10 Mo, −0,4 point de mAP)</dd>
        </dl>
        <div className="row">
          <button className="btn sm" onClick={amal.onToggleDemo}>{amal.demoRunning ? "Arrêter le vol libre" : "Vol libre + plongée (jumeau)"}</button>
          <button className="btn sm" disabled={props.enCours} onClick={props.onRetourBase}><Navigation size={13} /> Retour à la base</button>
        </div>
      </>
    ),
    herb: () => (<><h3>Herbiers</h3><p className="muted-line">Mémoire des zones (agent Mémoire)</p><ListeZones zones={zones} onSelect={onSelectZone} /></>),
    det: () => (
      <>
        <h3>Détections</h3>
        <p className="muted-line">Chaque photo passe par YOLO espèce, YOLO état, puis le Transformer de gravité</p>
        <div className="vignettes">
          {zones.filter((z) => z.dernier_passage?.image_annotee).map((z) => (
            <button key={z.id} onClick={() => onSelectZone(z.id)} title={z.nom}>
              <img src={pg.image(z.dernier_passage.image_annotee)} alt={z.nom} />
              <span>{z.nom}</span>
            </button>
          ))}
        </div>
        <label className="up">
          <Upload size={14} /> Analyser une photo à la position actuelle du drone
          <input type="file" accept="image/*" onChange={(e) => e.target.files[0] && props.onUpload(null, e.target.files[0])} />
        </label>
      </>
    ),
    pol: () => (
      <>
        <h3>Pollution · phosphogypse</h3>
        <p className="muted-line">Trois niveaux de détection, l'usine n'est alertée qu'après confirmation</p>
        <div className="list">
          <div className="item"><div className="r"><strong>1 · Satellite Sentinel-2</strong><small>{props.plume ? "panache vu" : "RAS"}</small></div><small>Turbidité de surface, toutes les 6 h (agent Pollution)</small></div>
          <div className="item"><div className="r"><strong>2 · Drone (téléphone)</strong><small>{ouvertes.some((a) => a.type === "rejet_detecte") ? "rejet confirmé" : "RAS"}</small></div><small>Eau blanchâtre et lisse près de l'émissaire, prélèvement</small></div>
          <div className="item"><div className="r"><strong>3 · Bouée ESP32</strong><small>optionnelle</small></div><small>pH, turbidité, température → webhook pg-pollution</small></div>
        </div>
        <div className="row"><button className="btn sm" onClick={props.onVerifierSatellite}>Vérifier le satellite maintenant</button></div>
      </>
    ),
    alert: () => (
      <>
        <h3>Alertes</h3>
        <p className="muted-line">{ouvertes.length} en cours · traitées par l'agent Alertes</p>
        {!(st.alertes || []).length && <p className="empty">Aucune alerte.</p>}
        <div className="list">
          {(st.alertes || []).map((a) => (
            <div key={a.id} className="item" onClick={() => a.zone_id && onSelectZone(a.zone_id)}>
              <div className="r"><strong>{typeAlerte(a.type)}</strong><span className={`pill ${a.gravite === "info" ? "basse" : a.gravite}`}>{a.gravite}</span></div>
              <small>{a.message}</small>
              <small><b>Action :</b> {a.action}</small>
              <div className="r"><small>Statut : {a.statut.replace("_", " ")} · {heure(a.t)}</small>
                {!String(a.statut).startsWith("clos") && <button className="btn sm" onClick={(e) => { e.stopPropagation(); props.onCloreAlerte(a.id); }}>Clore</button>}
              </div>
            </div>
          ))}
        </div>
      </>
    ),
    boat: () => (
      <>
        <h3>Bateaux et rideaux</h3>
        <p className="muted-line">Envoyés par l'agent Alertes, seulement vers un herbier sain ou très peu infecté</p>
        <div className="list">
          {(st.bateaux || []).map((b) => (
            <div key={b.id} className="item"><div className="r"><strong>{b.nom}</strong><small>{b.statut.replace("_", " ")}</small></div>
              <small>Rideau de {b.rideau_m} m{b.cible ? ` · cible : ${b.cible.zone}` : ""}</small></div>
          ))}
        </div>
        <h4>Épandage ciblé (validation humaine)</h4>
        <SidebarPanel {...amal.sidebar} tab="missions" onTabChange={() => {}} />
      </>
    ),
    check: () => (
      <>
        <h3>Check-ups</h3>
        <p className="muted-line">Un passage tous les 30 jours sur chaque zone (agent Check-up, chaque jour à 7 h)</p>
        <div className="list">
          {zones.map((z) => {
            const d = z.dernier_passage;
            const age = d ? Math.floor((Date.now() - new Date(d.t)) / 864e5) : null;
            return (
              <button key={z.id} className="item" onClick={() => onSelectZone(z.id)}>
                <div className="r"><strong>{z.nom}</strong><small>{age == null ? "jamais visitée" : age >= 30 ? "à revisiter" : `dans ${30 - age} j`}</small></div>
                <small>Dernière évolution : {d?.evolution_pct == null ? "—" : `${d.evolution_pct > 0 ? "+" : ""}${d.evolution_pct} %`}</small>
              </button>
            );
          })}
        </div>
      </>
    ),
    agents: () => (
      <>
        <h3>Agents IA (n8n)</h3>
        <p className="muted-line">Mémoire · Mission · Analyse · Pollution · Alertes · Check-up · Expériences</p>
        <Question />
        <h4>Journal</h4>
        <Journal journal={st.journal || []} />
      </>
    ),
    env: () => (
      <>
        <h3>Environnement</h3>
        <p className="muted-line">Température de surface (Open-Meteo Marine), mesurée à chaque passage</p>
        <dl className="kv">{zones.filter((z) => z.dernier_passage?.sst != null).map((z) => (<React.Fragment key={z.id}><dt>{z.nom}</dt><dd>{fmt(z.dernier_passage.sst, 1)} °C</dd></React.Fragment>))}</dl>
        <p className="note">Seuil de stress de la posidonie retenu : 28 °C (à valider avec des biologistes). Au-dessus, l'agent Analyse crée une alerte « stress thermique ».</p>
      </>
    ),
    doc: () => (
      <>
        <h3>Rapports</h3>
        <p className="muted-line">Exports pour les autorités, l'INSTM et le rapport du hackathon</p>
        <div className="row">
          <button className="btn sm" onClick={() => props.onCopier("zones")}>Copier les zones (JSON)</button>
          <button className="btn sm" onClick={() => props.onCopier("alertes")}>Copier les alertes (JSON)</button>
          <button className="btn sm" onClick={() => fetch("/n8n/pg-checkup", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"rapport":true}' })}>Rapport mensuel (agent)</button>
        </div>
        <h4>Expériences (P6)</h4>
        {(st.experiences || []).length ? (
          <table className="mini"><thead><tr><th>Configuration</th><th>mAP50-95</th><th>Graines</th></tr></thead>
            <tbody>{st.experiences.map((l) => <tr key={l.config}><td>{l.config}</td><td>{l.map50_95} ± {l.map50_95_ecart_type}</td><td>{l.n_graines}</td></tr>)}</tbody></table>
        ) : <p className="empty">Pas encore de campagne : agent Expériences (webhook pg-experiences).</p>}
        <p className="note">Chaque détection est horodatée et géolocalisée : utilisable comme preuve.</p>
      </>
    ),
  };
  return <div className="panel">{(V[view] || V.vue)()}</div>;
}

export default memo(InfoPanel);
