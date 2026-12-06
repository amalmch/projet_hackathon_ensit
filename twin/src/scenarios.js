/* Les 4 scénarios. Chaque étape passe par les VRAIS agents n8n et la VRAIE API d'analyse : la plateforme anime le drone
   et les bateaux et montre ce que les agents décident. Les dates sont simulées (J-31, J-30, aujourd'hui) pour raconter
   30 jours en quelques minutes ; c'est écrit dans le journal. */
import { agents, pg } from "./api/pg.js";
import {
  BASE, HERBIERS, PATROUILLE_POLLUTION, PORT_BATEAUX, POINTS_VIDES, ZONES_ANCIENNES, ilYa, photoDemo, photoPourZone,
} from "./demoData.js";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const dist = (a, b) => Math.hypot((a.lon - b.lon) * 92439, (a.lat - b.lat) * 110922);

async function attendre(fn, ms = 20000, pas = 700) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await pause(pas);
  }
  return null;
}

export function cercle(lat, lon, rayonM, n = 48) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    pts.push([lat + (rayonM * Math.sin(a)) / 110922, lon + (rayonM * Math.cos(a)) / 92439]);
  }
  return pts;
}

/* Tournée du plus proche voisin depuis la base (comme l'agent Mission). */
function ordonner(points, depart = BASE) {
  const reste = [...points], out = [];
  let pos = depart;
  while (reste.length) {
    reste.sort((a, b) => dist(pos, a) - dist(pos, b));
    pos = reste.shift();
    out.push(pos);
  }
  return out;
}

/* Mission par l'agent Mission (n8n) ; si n8n ne répond pas, mission locale pour que la démo continue. */
async function missionAgent(ctx, corps, points, { remplacer = false } = {}) {
  const avant = Math.max(0, ...((await pg.missions().catch(() => [])) || []).map((m) => m.id));
  const active = await pg.missionActive().catch(() => null);
  if (active) await pg.statutMission(active.id, "annulee").catch(() => {});
  let ok = true;
  await agents.mission(corps).catch(() => (ok = false));
  const m = ok ? await attendre(async () => (await pg.missions()).find((x) => x.id > avant), 12000) : null;
  if (m && m.points.length && !remplacer) return m;
  if (m && remplacer) {
    // L'agent a planifié sa partie (ex. anciennes zones de 1990) : on l'intègre à la patrouille complète
    await pg.statutMission(m.id, "annulee").catch(() => {});
    const r = await fetch("/pg/missions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: corps.type || "zone", raison: `patrouille complète (dont ${m.points.length} point(s) de l'agent Mission)`, points }),
    });
    return r.json();
  }
  if (!points?.length) return m;
  ctx.say("Plateforme", ok ? "L'agent Mission n'a rien proposé : mission préparée par la plateforme." : "Agent Mission injoignable (n8n arrêté ?) : mission préparée par la plateforme.");
  const r = await fetch("/pg/missions", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: corps.type || "zone", raison: "mission préparée par la plateforme", points }),
  });
  return r.json();
}

/* ======================================================================================= 1 · EXPLORATION
   Le drone patrouille en zigzag, détecte la PRÉSENCE d'herbier, puis l'ESPÈCE (YOLO : posidonie ou cymodocée).
   Pas encore de santé : les zones apparaissent sur la carte avec leur espèce. */
async function exploration(ctx, av) {
  const zones = await pg.zones();
  const connues = new Set(zones.map((z) => z.nom));
  const anciennes = zones.filter((z) => z.origine === "historique" && !z.dernier_passage);
  const cibles = [
    ...HERBIERS.filter((h) => !connues.has(h.nom)).map((h) => ({ ...h, type: "herbier" })),
    ...POINTS_VIDES.map((p) => ({ ...p, type: "vide" })),
    ...anciennes.map((z) => ({ nom: z.nom, lat: z.lat, lon: z.lon, zone_id: z.id, type: "ancienne" })),
  ];
  if (!cibles.length) return ctx.say("Mission", "Tout le secteur a déjà été exploré. « Réinitialiser la démo » pour recommencer.");
  const route = ordonner(cibles);
  const m = await missionAgent(ctx, { type: "exploration" }, route.map((p) => ({ zone_id: p.zone_id ?? null, nom: p.nom, lat: p.lat, lon: p.lon, action: "explorer" })), { remplacer: true });
  await pg.statutMission(m.id, "en_cours").catch(() => {});
  ctx.setRoute([[BASE.lat, BASE.lon], ...route.map((p) => [p.lat, p.lon])]);
  ctx.say("Mission", `Exploration : patrouille de ${route.length} points pour chercher les herbiers (dont ${anciennes.length} anciennes zones de la carte de 1990).`);
  const date = ilYa(31);
  let trouves = 0;
  for (const [i, p] of route.entries()) {
    av(0.08 + (0.85 * i) / route.length);
    await ctx.voler(p.lat, p.lon, `Exploration ${i + 1}/${route.length} · ${p.nom}`);
    await ctx.plonger("Caméra : recherche d'herbier");
    const cle = p.type === "vide" ? "eau_claire" : photoPourZone(p.nom, "decouverte") || "teboulbou";
    const { fichier, detections } = await photoDemo(cle);
    ctx.setPhoto({ url: `/demo/${cle}.jpg`, titre: p.nom, dets: detections });
    await pause(700);
    if (!detections.length && p.type === "vide") {
      await pg.ecrireJournal("Analyse", `${p.nom} : aucun herbier détecté (sable, eau libre).`);
    } else {
      // Exploration : boîtes du YOLO espèce, SANS état → pas encore de Transformer
      const sansEtat = detections.map(({ etat, ...d }) => d);
      const r = await pg.analyser({ fichier, lat: p.lat, lon: p.lon, zoneId: p.zone_id, zoneNom: p.nom, detections: sansEtat, date });
      const sp = r.analyse.especes;
      if (r.analyse.couverture_totale < 0.03) {
        await pg.ecrireJournal("Mémoire", `${r.zone.nom} : l'herbier de 1990 a disparu (fond nu). Zone « à restaurer », à étudier avec l'INSTM.`, "decision");
      } else {
        trouves++;
        const nomSp = sp.cymodocee.couverture > sp.posidonie.couverture ? "Cymodocea nodosa (cymodocée)" : "Posidonia oceanica (posidonie)";
        await pg.ecrireJournal("Analyse", `Herbier détecté à ${r.zone.nom} : ${nomSp}, ${Math.round(r.analyse.couverture_totale * 100)} % de couverture. Santé à évaluer.`, "decision");
      }
      await ctx.refresh();
    }
    await ctx.remonter();
  }
  await pg.statutMission(m.id, "terminee").catch(() => {});
  await pg.ecrireJournal("Mémoire", `Exploration terminée (date simulée : J-31) : ${trouves} herbier(s) trouvé(s) et mémorisé(s).`, "decision");
  ctx.setRoute([]);
  await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
}

/* ======================================================================================= 2 · ANALYSE DE SANTÉ
   Pour chaque herbier découvert : YOLO état (sain / infecté), puis Transformer de gravité sur les herbes infectées.
   La zone est marquée sur la carte avec son niveau et son pourcentage. */
async function sante(ctx, av) {
  const zones = (await pg.zones()).filter((z) => z.dernier_passage && z.dernier_passage.couverture >= 0.03 && !z.dernier_passage.sante_evaluee);
  if (!zones.length) return ctx.say("Analyse", "Aucun herbier à évaluer : lancez d'abord l'exploration.");
  const route = ordonner(zones.map((z) => ({ ...z, zone_id: z.id })));
  const m = await missionAgent(ctx, { type: "zone", zone_ids: route.map((z) => z.id) }, route.map((z) => ({ zone_id: z.id, nom: z.nom, lat: z.lat, lon: z.lon, action: "analyser" })));
  await pg.statutMission(m.id, "en_cours").catch(() => {});
  ctx.setRoute([[BASE.lat, BASE.lon], ...route.map((p) => [p.lat, p.lon])]);
  const date = ilYa(30);
  for (const [i, z] of route.entries()) {
    av(0.08 + (0.85 * i) / route.length);
    await ctx.voler(z.lat, z.lon, `Analyse de santé · ${z.nom}`);
    await ctx.plonger("YOLO état + Transformer de gravité");
    const cle = photoPourZone(z.nom, "decouverte");
    if (!cle) { await ctx.remonter(); continue; }
    const { fichier, detections } = await photoDemo(cle);
    ctx.setPhoto({ url: `/demo/${cle}.jpg`, titre: z.nom, dets: detections });
    const r = await pg.analyser({ fichier, lat: z.lat, lon: z.lon, zoneId: z.id, detections, date });
    const inf = r.analyse.infection;
    const det = (inf?.details || []).map((d) => d.affichage).filter(Boolean);
    await pg.ecrireJournal("Analyse", `${z.nom} : ${inf?.n_infectees ? `${inf.n_infectees} herbe(s) infectée(s) → Transformer : ${det.join(" ; ")}` : "herbes saines (YOLO état)"}. Eau ${r.temperature_eau != null ? r.temperature_eau.toFixed(1) + " °C" : "—"}.`, "decision");
    await ctx.refresh();
    ctx.selectZone(r.zone.id);
    await ctx.remonter();
  }
  await pg.statutMission(m.id, "terminee").catch(() => {});
  await pg.ecrireJournal("Analyse", "Analyse de santé terminée (date simulée : J-30). Les zones sont marquées sur la carte avec leur niveau.", "decision");
  ctx.setRoute([]);
  await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
}

/* ======================================================================================= 3 · PHOSPHOGYPSE
   Le drone patrouille au large, LOIN des herbiers, et photographie l'eau. Le détecteur de panache (eau blanchâtre
   ET lisse) trouve le rejet → l'agent Alertes prévient l'usine et les autorités et envoie le bateau le plus proche,
   qui pose son rideau anti-turbidité AUTOUR du panache. On voit le panache se réduire jusqu'à disparaître. */
async function phosphogypse(ctx, av) {
  const zones = await pg.zones();
  const pts = PATROUILLE_POLLUTION;
  const prochesHerbier = pts.filter((p) => zones.some((z) => dist(z, p) < 2000));
  if (prochesHerbier.length) ctx.say("Pollution", "Attention : un point de patrouille est à moins de 2 km d'un herbier.");
  const m = await missionAgent(ctx, { type: "confirmation", lat: pts[0].lat, lon: pts[0].lon, nom: "Patrouille anti-pollution" },
    pts.map((p) => ({ nom: p.nom, lat: p.lat, lon: p.lon, action: "controler_eau" })), { remplacer: true });
  await pg.statutMission(m.id, "en_cours").catch(() => {});
  ctx.setRoute([[BASE.lat, BASE.lon], ...pts.map((p) => [p.lat, p.lon])]);
  let trouve = null;
  for (const [i, p] of pts.entries()) {
    av(0.06 + (0.3 * i) / pts.length);
    await ctx.voler(p.lat, p.lon, `Patrouille anti-pollution · ${p.nom}`);
    await ctx.plonger("Photo de l'eau");
    const { fichier } = await photoDemo(p.photo);
    ctx.setPhoto({ url: `/demo/${p.photo}.jpg`, titre: p.photo === "panache_simule" ? "Eau blanchâtre et lisse (photo simulée)" : "Eau claire", dets: [] });
    const r = await pg.pollutionImage({ fichier, lat: p.lat, lon: p.lon, source: "drone" });
    ctx.setPhoto((ph) => ph && { ...ph, legende: r.panache
      ? `panache détecté · ${Math.round(r.ratio_panache * 100)} % de l'eau blanchâtre et lisse`
      : `eau normale · ${Math.round((r.ratio_panache || 0) * 100)} % (seuil ${Math.round((r.seuil || 0.25) * 100)} %)` });
    await ctx.remonter();
    if (r.panache) {
      trouve = { ...p, ratio: r.ratio_panache };
      break;
    }
  }
  await pg.statutMission(m.id, "terminee").catch(() => {});
  ctx.setRoute([]);
  if (!trouve) {
    await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
    return ctx.say("Pollution", "Patrouille terminée : aucune pollution détectée.");
  }
  let rayon = 900;
  ctx.setPlume({ lat: trouve.lat, lon: trouve.lon, r: rayon });
  await pg.ecrireJournal("Pollution", `Panache de phosphogypse détecté par le drone (${Math.round(trouve.ratio * 100)} % de l'eau blanchâtre et lisse) au large, loin des herbiers. Alerte transmise.`, "decision");
  await ctx.refresh();
  av(0.45);
  // L'agent Alertes : usine + autorités + bateau le plus proche pour contenir le panache
  const bateau = await attendre(async () => (await pg.bateaux()).find((b) => b.statut === "en_route"), 15000);
  let b = bateau;
  if (!b) {
    ctx.say("Plateforme", "Agent Alertes injoignable : le bateau B-01 est envoyé par la plateforme.");
    b = (await pg.bateaux())[0];
    await pg.majBateau(b.id, { statut: "en_route", cible: { zone: "panache de phosphogypse", confinement: true, lat: trouve.lat, lon: trouve.lon } });
  }
  await ctx.refresh();
  ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
  // Le bateau va au bord du panache
  const bord = { lat: trouve.lat - (rayon + 150) / 110922, lon: trouve.lon };
  await ctx.naviguer(b, bord.lat, bord.lon);
  av(0.65);
  // Il déploie le rideau autour du panache (on le voit se fermer)
  const ring = cercle(trouve.lat, trouve.lon, rayon + 120);
  for (let k = 6; k <= ring.length; k += 6) {
    ctx.setCurtains([ring.slice(0, k)]);
    await ctx.deplacerBateau(b.id, ring[Math.min(k, ring.length - 1)]);
    await pause(140);
  }
  ctx.setCurtains([ring]);
  await pg.majBateau(b.id, { statut: "rideau_pose", lat: bord.lat, lon: bord.lon });
  await pg.ecrireJournal("Bateaux", `${b.nom} : rideau anti-turbidité fermé autour du panache (${Math.round((rayon + 120) * 2)} m de diamètre). Le gypse ne peut plus dériver vers les herbiers.`, "decision");
  await ctx.refresh();
  av(0.8);
  // Les jours passent : le panache, confiné, se dépose et se réduit
  for (let j = 1; j <= 7; j++) {
    rayon = Math.max(0, 900 * (1 - j / 7));
    ctx.setPlume(rayon > 40 ? { lat: trouve.lat, lon: trouve.lon, r: rayon } : null);
    ctx.say("Check-up", `J+${j} : panache contenu, ${rayon > 40 ? `encore ${Math.round(rayon)} m de rayon` : "eau redevenue claire"}.`);
    await pause(900);
  }
  await pg.cloreRejets("panache contenu par le rideau, eau redevenue claire à J+7");
  await pg.ecrireJournal("Check-up", "J+7 : l'eau est redevenue claire, zone revenue à un état non critique. Rideau retiré.", "decision");
  ctx.setCurtains([]);
  ctx.setPlume(null);
  await ctx.naviguer({ ...b, lat: bord.lat, lon: bord.lon }, PORT_BATEAUX.lat, PORT_BATEAUX.lon);
  await pg.majBateau(b.id, { statut: "au_port", lat: PORT_BATEAUX.lat, lon: PORT_BATEAUX.lon });
  await ctx.refresh();
}

/* ======================================================================================= 4 · CHECK-UP 30 JOURS
   Le drone repasse sur les zones JAUNES et ROUGES (moyennement infectées ou critiques) et compare avec la photo d'il y a 30 jours. */
async function checkup(ctx, av) {
  const zones = await pg.zones();
  const { niveauZone } = await import("./api/pg.js");
  const cibles = zones.filter((z) => ["moy", "tres"].includes(niveauZone(z)));
  if (!cibles.length) return ctx.say("Check-up", "Aucune zone jaune ou rouge à revisiter. Lancez d'abord l'analyse de santé.");
  agents.checkup(false).catch(() => {});
  const route = ordonner(cibles.map((z) => ({ ...z, zone_id: z.id })));
  const m = await missionAgent(ctx, { type: "zone", zone_ids: route.map((z) => z.id) }, route.map((z) => ({ zone_id: z.id, nom: z.nom, lat: z.lat, lon: z.lon, action: "checkup" })));
  await pg.statutMission(m.id, "en_cours").catch(() => {});
  ctx.setRoute([[BASE.lat, BASE.lon], ...route.map((p) => [p.lat, p.lon])]);
  await pg.ecrireJournal("Check-up", `30 jours plus tard : ${route.length} zone(s) jaune(s) ou rouge(s) à revisiter : ${route.map((z) => z.nom).join(", ")}.`, "decision");
  const lignes = [];
  for (const [i, z] of route.entries()) {
    av(0.08 + (0.85 * i) / route.length);
    await ctx.voler(z.lat, z.lon, `Check-up · ${z.nom}`);
    await ctx.plonger("Nouvelle photo, comparaison avec J-30");
    const cle = photoPourZone(z.nom, "checkup");
    if (!cle) { await ctx.remonter(); continue; }
    const { fichier, detections } = await photoDemo(cle);
    ctx.setPhoto({ url: `/demo/${cle}.jpg`, titre: `${z.nom} · aujourd'hui`, dets: detections });
    const r = await pg.analyser({ fichier, lat: z.lat, lon: z.lon, zoneId: z.id, detections });
    if (r.comparaison) lignes.push(`${z.nom} ${r.comparaison.evolution_pct > 0 ? "+" : ""}${r.comparaison.evolution_pct} % (${r.comparaison.tendance})`);
    await ctx.refresh();
    ctx.selectZone(r.zone.id);
    await ctx.remonter();
  }
  await pg.statutMission(m.id, "terminee").catch(() => {});
  if (lignes.length) await pg.ecrireJournal("Check-up", "Comparaison avec la photo d'il y a 30 jours : " + lignes.join(" · "), "decision");
  ctx.setRoute([]);
  await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
}

export const SCENARIOS = [
  { titre: "Exploration", texte: "Patrouille : le drone détecte la présence d'herbier, puis l'espèce (Posidonia oceanica ou Cymodocea nodosa).", run: exploration },
  { titre: "Analyse de santé", texte: "Sur chaque herbier trouvé : YOLO sain / infecté, puis Transformer de gravité. Zone marquée sur la carte avec sa note.", run: sante },
  { titre: "Phosphogypse", texte: "Patrouille au large, loin des herbiers : panache détecté → alerte usine → bateau qui l'entoure de son rideau.", run: phosphogypse },
  { titre: "Check-up 30 jours", texte: "Le drone repasse sur les zones jaunes et rouges et compare avec la photo d'il y a 30 jours.", run: checkup },
];

/* « Préparer la démo » : mémoire de départ = anciennes zones de la carte de 1990 seulement. */
export async function preparerDemo(ctx) {
  await pg.reinitialiser();
  for (const z of ZONES_ANCIENNES) await pg.ajouterZone({ nom: z.nom, lat: z.lat, lon: z.lon, origine: "historique", note: z.note });
  await pg.ecrireJournal("Mémoire", `Mémoire chargée : ${ZONES_ANCIENNES.length} anciennes zones d'herbier (carte de 1990). Le secteur reste à explorer.`);
  ctx.setPlume(null);
  ctx.setCurtains([]);
  ctx.setRoute([]);
  ctx.setPhoto(null);
  await ctx.refresh();
}

/* « Envoyer le drone » depuis la fiche d'une zone. */
export async function envoyerSur(ctx, zone, av = () => {}) {
  const m = await missionAgent(ctx, { type: "zone", zone_ids: [zone.id] }, [{ zone_id: zone.id, nom: zone.nom, lat: zone.lat, lon: zone.lon, action: "analyser" }]);
  await pg.statutMission(m.id, "en_cours").catch(() => {});
  av(0.3);
  await ctx.voler(zone.lat, zone.lon, `Vers ${zone.nom}`);
  await ctx.plonger(`Analyse · ${zone.nom}`);
  const cle = photoPourZone(zone.nom, zone.dernier_passage?.sante_evaluee ? "checkup" : "decouverte");
  if (cle) {
    const { fichier, detections } = await photoDemo(cle);
    ctx.setPhoto({ url: `/demo/${cle}.jpg`, titre: zone.nom, dets: detections });
    const r = await pg.analyser({ fichier, lat: zone.lat, lon: zone.lon, zoneId: zone.id, detections });
    await ctx.refresh();
    ctx.selectZone(r.zone.id);
  }
  await ctx.remonter();
  await pg.statutMission(m.id, "terminee").catch(() => {});
  await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
}

export async function retourBase(ctx) {
  await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
}
