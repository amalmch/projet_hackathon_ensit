/* Les 4 scénarios de la plateforme. Chaque étape passe par les VRAIS agents n8n et la VRAIE API d'analyse :
   la plateforme ne fait que piloter l'animation du drone et des bateaux, et montrer ce que les agents décident. */
import { agents, pg, distM } from "./api/pg.js";
import { BASE, EMISSAIRE, ZONES_ANCIENNES, ZONES_SUIVIES, photoDemo, photoPourZone } from "./demoData.js";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function attendre(fn, ms = 20000, pas = 700) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await pause(pas);
  }
  return null;
}

/* Une mission de l'agent Mission (n8n). Si n8n ne répond pas, on crée la mission localement pour que la démo continue. */
async function demanderMission(ctx, corps, secours) {
  const avant = Math.max(0, ...((await pg.missions().catch(() => [])) || []).map((m) => m.id));
  const active = await pg.missionActive().catch(() => null);
  if (active) await pg.statutMission(active.id, "annulee").catch(() => {});
  let n8nOk = true;
  await agents.mission(corps).catch(() => (n8nOk = false));
  const m = n8nOk
    ? await attendre(async () => (await pg.missions()).find((x) => x.id > avant && (!corps.type || x.type === corps.type || corps.type === "zone")), 15000)
    : null;
  if (m) return m;
  if (!secours) return null;
  ctx.say("Plateforme", "Agent Mission injoignable (n8n arrêté ?) : mission créée localement pour continuer la démonstration.");
  const pts = typeof secours === "function" ? await secours() : secours;
  return pts.length ? pg.missions().then(() => fetch("/pg/missions", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: corps.type || "zone", raison: "mission locale (secours)", points: pts }),
  }).then((r) => r.json())) : null;
}

async function analyserIci(ctx, point, cle, opts = {}) {
  await ctx.plonger(`Analyse · ${point.nom}`);
  const { fichier, detections } = await photoDemo(cle);
  const r = await pg.analyser({ fichier, lat: point.lat, lon: point.lon, zoneId: point.zone_id, zoneNom: point.nom, detections, ...opts });
  await ctx.refresh();
  ctx.selectZone(r.zone.id);
  await ctx.remonter();
  return r;
}

async function suivreMission(ctx, m, choisirPhoto, avancement) {
  await pg.statutMission(m.id, "en_cours");
  const res = [];
  for (const [i, p] of m.points.entries()) {
    avancement(0.15 + (0.75 * i) / m.points.length);
    await ctx.voler(p.lat, p.lon, `Mission #${m.id} · vers ${p.nom}`);
    const cle = choisirPhoto(p);
    if (cle) res.push(await analyserIci(ctx, p, cle));
  }
  await pg.statutMission(m.id, "terminee");
  return res;
}

export const SCENARIOS = [
  {
    titre: "Exploration",
    texte: "L'agent Mémoire retrouve les anciennes zones d'herbier (carte de 1990) ; le drone va les voir et détecte les deux espèces.",
    async run(ctx, avancement) {
      const m = await demanderMission(ctx, { type: "exploration" }, async () => {
        const zs = await pg.zones();
        return zs.filter((z) => !z.dernier_passage).map((z) => ({ zone_id: z.id, nom: z.nom, lat: z.lat, lon: z.lon, action: "explorer" }));
      });
      if (!m) return ctx.say("Mission", "Aucune ancienne zone à explorer : lancez « Préparer la démo » d'abord.");
      const res = await suivreMission(ctx, m, (p) => photoPourZone(p.nom) || "zarrat", avancement);
      for (const r of res) {
        if (r.analyse.couverture_totale < 0.03)
          await pg.ecrireJournal("Mémoire", `${r.zone.nom} : l'herbier de 1990 a disparu (fond nu). Zone classée « à restaurer » : boutures ou récifs, après avis de l'INSTM.`, "decision");
        else
          await pg.ecrireJournal("Mémoire", `${r.zone.nom} : herbier retrouvé (${Math.round(r.analyse.couverture_totale * 100)} % de couverture). Ajouté au suivi de 30 jours.`, "decision");
      }
      await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
    },
  },
  {
    titre: "Analyse de santé",
    texte: "YOLO (espèce + état), puis Transformer de gravité sur les herbes infectées, température, et analyse rédigée par l'agent.",
    async run(ctx, avancement) {
      const zs = await pg.zones();
      const cible = zs.find((z) => z.nom === "Port de Gabès") || zs.find((z) => z.dernier_passage);
      if (!cible) return ctx.say("Mission", "Aucune zone en mémoire : lancez « Préparer la démo » d'abord.");
      ctx.selectZone(cible.id);
      const m = await demanderMission(ctx, { type: "zone", zone_ids: [cible.id] },
        [{ zone_id: cible.id, nom: cible.nom, lat: cible.lat, lon: cible.lon, action: "analyser" }]);
      await suivreMission(ctx, m, (p) => photoPourZone(p.nom) || "port_2", avancement);
      avancement(0.92);
      await attendre(async () => (await pg.journal(10)).find((j) => j.agent === "Analyse" && j.niveau === "ia"), 12000);
      await ctx.refresh();
      await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
    },
  },
  {
    titre: "Phosphogypse",
    texte: "Satellite → drone qui confirme → alerte à l'usine → bateau à rideau devant l'herbier sain → retour à un état non critique.",
    async run(ctx, avancement) {
      // Niveau 1 : l'agent Pollution lit le satellite ; en cas de suspicion il demande une mission de confirmation
      const avant = Math.max(0, ...((await pg.missions()) || []).map((x) => x.id));
      const active = await pg.missionActive().catch(() => null);
      if (active) await pg.statutMission(active.id, "annulee");
      const sat = await pg.satellite().catch(() => null);
      if (sat?.suspicion) ctx.setPlume({ lat: sat.lat + 0.004, lon: sat.lon + 0.008, r: 1300 });
      let n8nOk = true;
      await agents.pollution({ source: "satellite" }).catch(() => (n8nOk = false));
      let m = n8nOk ? await attendre(async () => (await pg.missions()).find((x) => x.id > avant && x.type === "confirmation"), 15000) : null;
      if (!m) m = await demanderMission(ctx, { type: "confirmation", lat: EMISSAIRE.lat, lon: EMISSAIRE.lon, nom: "Suspicion de rejet" },
        [{ nom: "Suspicion de rejet (satellite)", lat: EMISSAIRE.lat, lon: EMISSAIRE.lon, action: "confirmer_rejet" }]);
      if (!m) return;
      const pt = m.points[0];
      avancement(0.25);
      // Niveau 2 : le drone confirme sur place
      await pg.statutMission(m.id, "en_cours");
      await ctx.voler(pt.lat, pt.lon, "Confirmation du rejet");
      await ctx.plonger("Prélèvement et photo du panache");
      await pause(1200);
      await pg.rejet(pt.lat, pt.lon, "drone");
      await pg.statutMission(m.id, "terminee");
      await ctx.remonter();
      avancement(0.45);
      // l'agent Alertes choisit le bateau : on attend sa décision
      const bateau = await attendre(async () => (await pg.bateaux()).find((b) => b.statut === "en_route"), 15000);
      await ctx.refresh();
      if (!bateau) {
        ctx.say("Alertes", "Aucun bateau envoyé : aucun herbier sain ou très peu atteint à moins de 2 km (ou agent Alertes injoignable).");
        await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
        return;
      }
      const cible = bateau.cible;
      // Rideau posé entre le rejet et l'herbier : on se place aux 2/3 du chemin
      const pose = { lat: pt.lat + (cible.lat - pt.lat) * 0.6, lon: pt.lon + (cible.lon - pt.lon) * 0.6 };
      await ctx.naviguer(bateau, pose.lat, pose.lon);
      const nx = -(cible.lat - pt.lat), ny = cible.lon - pt.lon, k = (0.35 / Math.hypot(nx, ny)) * 0.01;
      ctx.setCurtains([[[pose.lat - ny * k, pose.lon - nx * k], [pose.lat + ny * k, pose.lon + nx * k]]]);
      await pg.majBateau(bateau.id, { statut: "rideau_pose", lat: pose.lat, lon: pose.lon });
      await pg.ecrireJournal("Bateaux", `${bateau.nom} : rideau anti-turbidité posé entre le panache et l'herbier « ${cible.zone} ».`, "decision");
      avancement(0.75);
      await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
      await pause(1500);
      // +7 jours : le check-up confirme que l'herbier protégé est resté stable
      await pg.cloreRejets("rideau efficace : herbier stable au check-up de J+7");
      await pg.ecrireJournal("Check-up", `J+7 : « ${cible.zone} » stable, l'eau s'est éclaircie. Zone revenue à un état non critique ; rideau retiré.`, "decision");
      ctx.setPlume(null);
      ctx.setCurtains([]);
      await ctx.naviguer({ ...bateau, lat: pose.lat, lon: pose.lon }, 33.897, 10.115);
      await pg.majBateau(bateau.id, { statut: "au_port", lat: 33.897, lon: 10.115 });
      await ctx.refresh();
    },
  },
  {
    titre: "Check-up 30 jours",
    texte: "L'agent Check-up repère les zones à revisiter ; le drone compare chaque zone avec sa dernière photo (évolution en %).",
    async run(ctx, avancement) {
      let n8nOk = true;
      const avant = Math.max(0, ...((await pg.missions()) || []).map((m) => m.id));
      const active = await pg.missionActive().catch(() => null);
      if (active) await pg.statutMission(active.id, "annulee");
      await agents.checkup(true).catch(() => (n8nOk = false));
      let m = n8nOk ? await attendre(async () => (await pg.missions()).find((x) => x.id > avant && x.type === "checkup"), 15000) : null;
      if (!m) m = await demanderMission(ctx, { type: "checkup" }, async () => {
        const dus = await fetch("/pg/checkups/a-faire").then((r) => r.json());
        return dus.map((z) => ({ zone_id: z.id, nom: z.nom, lat: z.lat, lon: z.lon, action: "analyser" }));
      });
      if (!m) return ctx.say("Check-up", "Aucune zone à revisiter aujourd'hui.");
      const res = await suivreMission(ctx, m, (p) => photoPourZone(p.nom, "p2"), avancement);
      const lignes = res.filter((r) => r.comparaison).map((r) => `${r.zone.nom} ${r.comparaison.evolution_pct > 0 ? "+" : ""}${r.comparaison.evolution_pct} % (${r.comparaison.tendance})`);
      if (lignes.length) await pg.ecrireJournal("Check-up", "Comparaison avec la dernière photo : " + lignes.join(" · "), "decision");
      await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
    },
  },
];

/* « Préparer la démo » : mémoire de départ = passages d'il y a 31 jours + anciennes zones de 1990. */
export async function preparerDemo(ctx) {
  await pg.reinitialiser();
  const date = new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 19) + "+00:00";
  for (const z of ZONES_SUIVIES) {
    const { fichier, detections } = await photoDemo(z.p1);
    await pg.analyser({ fichier, lat: z.lat, lon: z.lon, zoneNom: z.nom, detections, date });
  }
  for (const z of ZONES_ANCIENNES) await pg.ajouterZone({ nom: z.nom, lat: z.lat, lon: z.lon, origine: "historique", note: z.note });
  await pg.ecrireJournal("Mémoire", `Mémoire chargée : ${ZONES_SUIVIES.length} zones suivies (dernier passage il y a 31 jours) et ${ZONES_ANCIENNES.length} anciennes zones de la carte de 1990.`);
  ctx.setPlume(null);
  ctx.setCurtains([]);
  await ctx.refresh();
}

export { distM };

/* « Envoyer le drone » depuis la fiche d'une zone : mission de l'agent Mission, vol, analyse, retour. */
export async function envoyerSur(ctx, zone, avancement = () => {}) {
  const m = await demanderMission(ctx, { type: "zone", zone_ids: [zone.id] },
    [{ zone_id: zone.id, nom: zone.nom, lat: zone.lat, lon: zone.lon, action: "analyser" }]);
  if (!m) return;
  await suivreMission(ctx, m, (p) => photoPourZone(p.nom, zone.dernier_passage ? "p2" : "p1") || photoPourZone(p.nom), avancement);
  await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
}

export async function retourBase(ctx) {
  await ctx.voler(BASE.lat, BASE.lon, "Retour à la base");
}
