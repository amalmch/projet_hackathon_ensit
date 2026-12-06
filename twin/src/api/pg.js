/* Branchement de la plateforme sur l'API d'analyse (Firas, /pg → port 8100) et les agents n8n (/n8n → port 5678).
   Les adresses passent par le proxy de Vite (vite.config.js) : aucune clé ici. */

const API = "/pg";
const N8N = "/n8n";

async function req(url, opts = {}) {
  const r = await fetch(url, opts);
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw new Error(`${url} → ${r.status} ${t.slice(0, 160)}`);
  }
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const post = (url, body) =>
  req(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });

export const pg = {
  sante: () => req(`${API}/sante`),
  zones: () => req(`${API}/zones`),
  historique: (id) => req(`${API}/zones/${id}/historique`),
  ajouterZone: (z) => post(`${API}/zones`, z),
  alertes: () => req(`${API}/alertes`),
  statutAlerte: (id, statut, note = "") => post(`${API}/alertes/${id}/statut`, { statut, note }),
  journal: (n = 60) => req(`${API}/agents/journal?limite=${n}`),
  ecrireJournal: (agent, message, niveau = "info") => post(`${API}/agents/journal`, { agent, message, niveau }),
  missions: () => req(`${API}/missions`),
  missionActive: () => req(`${API}/missions/active`),
  statutMission: (id, statut) => post(`${API}/missions/${id}/statut`, { statut }),
  bateaux: () => req(`${API}/bateaux`),
  majBateau: (id, corps) => post(`${API}/bateaux/${id}`, corps),
  satellite: () => req(`${API}/satellite/turbidite`),
  satelliteInfo: () => req(`${API}/satellite/info`),
  satelliteImage: (couche, lat, lon, km = 6) => `${API}/satellite/image?couche=${couche}&lat=${lat}&lon=${lon}&km=${km}`,
  async pollutionImage({ fichier, lat, lon, source = "drone" }) {
    const f = new FormData();
    f.append("image", fichier, fichier.name || "eau.jpg");
    f.append("lat", lat);
    f.append("lon", lon);
    f.append("source", source);
    return req(`${API}/pollution/image`, { method: "POST", body: f });
  },
  rejet: (lat, lon, source = "drone") => post(`${API}/rejets`, { lat, lon, source }),
  cloreRejets: (note) => post(`${API}/rejets/clore`, { note }),
  experiences: () => req(`${API}/experiences/synthese`),
  reinitialiser: () => post(`${API}/demo/reinitialiser`, {}),
  image: (chemin) => (chemin ? `${API}/images/${String(chemin).split(/[\\/]/).pop()}` : null),
  async analyser({ fichier, lat, lon, zoneId, zoneNom, detections, date, temperature }) {
    const f = new FormData();
    f.append("image", fichier, fichier.name || "photo.jpg");
    f.append("lat", lat);
    f.append("lon", lon);
    if (zoneId) f.append("zone_id", zoneId);
    if (zoneNom) f.append("zone_nom", zoneNom);
    if (detections) f.append("detections", JSON.stringify(detections));
    if (date) f.append("date", date);
    if (temperature != null) f.append("temperature_eau", temperature);
    return req(`${API}/analyse`, { method: "POST", body: f });
  },
};

export const agents = {
  mission: (corps) => post(`${N8N}/pg-mission`, corps),
  memoire: (question) => post(`${N8N}/pg-memoire`, { question }),
  pollution: (corps = { source: "satellite" }) => post(`${N8N}/pg-pollution`, corps),
  checkup: (rapport = true) => post(`${N8N}/pg-checkup`, { rapport }),
  experiences: (corps) => post(`${N8N}/pg-experiences`, corps),
};

/* ---------- niveaux ---------- */
// Gravité de l'API (couleur ou Transformer) → niveau de la plateforme
export const NIVEAUX = {
  pos: { label: "Posidonie · santé à évaluer", color: "#0b6b3a" },
  cym: { label: "Cymodocée · santé à évaluer", color: "#7fd14a" },
  sain: { label: "Herbier sain", color: "#1f9d63" },
  min: { label: "Très peu infecté", color: "#2a9bd0" },
  moy: { label: "Moyennement infecté", color: "#e0971a" },
  tres: { label: "Infection critique", color: "#e0604b" },
  nu: { label: "Herbier disparu", color: "#a0825a" },
  hist: { label: "Ancienne zone à visiter", color: "#7d8f95" },
};

export function niveauZone(z) {
  const d = z.dernier_passage;
  if (!d) return "hist";
  if (d.couverture < 0.03) return "nu";
  if (!d.sante_evaluee) return d.part_cymodocee > 0.5 ? "cym" : "pos";   // découverte : espèce connue, santé pas encore
  const inf = d.infection_pire;
  if (inf === "infection critique") return "tres";
  if (inf === "moyennement infecté") return "moy";
  if (inf === "très peu infecté") return "min";
  return "sain";   // YOLO état : toutes les herbes saines
}

/* Zone de l'API → « site » au format des composants carte / jumeau d'Amal */
export function zoneVersSite(z) {
  const n = niveauZone(z);
  const d = z.dernier_passage;
  const status = ["sain", "pos", "cym"].includes(n) ? "healthy" : n === "nu" || n === "hist" ? "dead_matte" : "infected";
  return {
    id: `Z-${z.id}`,
    pg_id: z.id,
    name: z.nom,
    status,
    niveau: n,
    niveau_label: NIVEAUX[n].label,
    color: NIVEAUX[n].color,
    lat: z.lat,
    lon: z.lon,
    depth_m: 8,
    surf_ha: d ? Math.max(0.6, d.couverture * 3) : 1.2,
    confidence: 0.9,
    species: d && d.part_cymodocee > 0.5 ? "cymodocee" : "posidonie",
    infection_cause: n === "tres" || n === "moy" ? NIVEAUX[n].label : "",
    notes: z.origine === "historique" ? "Ancienne zone d'herbier (mémoire)" : "",
    detected_by: "Drone + YOLO + Transformer",
    evolution_pct: d?.evolution_pct ?? null,
  };
}

const SEV = { critique: "critique", haute: "haute", moyenne: "moyenne", info: "basse" };
const TYPE_FR = {
  rejet_detecte: "Rejet de phosphogypse détecté",
  zone_a_proteger: "Zone à protéger",
  zone_tres_infectee: "Infection critique",
  degradation: "Dégradation",
  amelioration: "Amélioration",
  stress_thermique: "Stress thermique",
};
export const typeAlerte = (t) => TYPE_FR[t] || t;

/* Alerte de l'API → format « alerte » des composants d'Amal */
export function alerteVersAlert(a) {
  return {
    id: `A-${a.id}`,
    pg_id: a.id,
    sev: SEV[a.gravite] || "moyenne",
    type: typeAlerte(a.type),
    src: "Agents IA",
    lat: a.lat,
    lon: a.lon,
    surf: a.type === "rejet_detecte" ? 6 : 1.5,
    conf: 0.9,
    boat: a.statut === "bateau_envoye",
    t: a.t,
    statut: a.statut,
  };
}

/* ---------- coordonnées ---------- */
export function dms(v, pos, neg) {
  const h = v >= 0 ? pos : neg;
  v = Math.abs(v);
  const d = Math.floor(v), m = Math.floor((v - d) * 60), s = ((v - d) * 60 - m) * 60;
  return `${d}°${String(m).padStart(2, "0")}′${s.toFixed(1).padStart(4, "0")}″ ${h}`;
}

export const fmt = (v, d = 0) => Number(v).toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });
export const distM = (a, b) => Math.hypot((a.lon - b.lon) * 92439, (a.lat - b.lat) * 110922);

export const espece = (d) => (!d || d.couverture < 0.03 ? "aucune" : d.part_cymodocee > 0.5 ? "Cymodocea nodosa" : "Posidonia oceanica");

/* Étiquette affichée sur la carte GPS pour une zone */
export function etiquetteZone(z) {
  const n = niveauZone(z), d = z.dernier_passage;
  let detail = "";
  if (n === "pos" || n === "cym") detail = espece(d);
  else if (n === "hist") detail = "ancienne zone, à visiter";
  else if (n === "nu") detail = "herbier disparu";
  else {
    const pcts = (d?.infection_details || []).map((t) => Number(String(t).match(/(\d+) %/)?.[1])).filter((x) => !Number.isNaN(x));
    const pct = pcts.length ? Math.max(...pcts) : null;
    detail = NIVEAUX[n].label + (pct != null && n !== "sain" ? ` · ${pct} %` : "");
    if (d?.evolution_pct != null && d.n_passages > 1 && Math.abs(d.evolution_pct) >= 1)
      detail += ` · évol. ${d.evolution_pct > 0 ? "+" : ""}${Math.round(d.evolution_pct)} %`;
  }
  return { titre: z.nom, detail, color: NIVEAUX[n].color };
}
