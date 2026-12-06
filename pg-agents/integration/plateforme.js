/* PosidoniaGuard · branchement de la plateforme (Amal) sur l'API d'analyse et les agents n8n.

   Dans la page de la plateforme, avant le script principal :
     <script src="plateforme.js"></script>
   puis, par exemple :
     PG.demarrer({ api: 'http://localhost:8100', n8n: 'http://localhost:5678/webhook' }, etat => {
       // etat = { zones, alertes, journal, missions, mission_active, bateaux, maj }
       // → remplacer S.zones, S.alerts, S.boats, S.log de la page par ces données, puis renderSide()
     });

   Toutes les lectures passent par l'API (port 8100). Les actions « agents » passent par les webhooks n8n.
*/
(function () {
  const PG = {
    conf: { api: 'http://localhost:8100', n8n: 'http://localhost:5678/webhook', periode_ms: 3000 },

    async get(chemin) {
      const r = await fetch(PG.conf.api + chemin);
      if (!r.ok) throw new Error(`${chemin} → ${r.status}`);
      return r.json();
    },
    async post(url, corps) {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps || {}) });
      if (!r.ok) throw new Error(`${url} → ${r.status}`);
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    },

    /* ---------- lectures (API) ---------- */
    zones: () => PG.get('/zones'),                       // [{id, nom, lat, lon, origine, dernier_passage:{couverture, necrose, gravite, evolution_pct, tendance, image_annotee}}]
    historique: id => PG.get(`/zones/${id}/historique`), // {zone, passages:[{t, analyse, comparaison, image_annotee}]}
    alertes: () => PG.get('/alertes'),                   // [{id, type, gravite, zone_id, lat, lon, t, message, action, statut}]
    journal: (n = 40) => PG.get(`/agents/journal?limite=${n}`), // [{t, agent, niveau, message}]
    missions: () => PG.get('/missions'),
    missionActive: () => PG.get('/missions/active'),
    bateaux: () => PG.get('/bateaux'),                   // [{id, nom, lat, lon, statut, cible}]
    image: chemin => PG.conf.api + '/images/' + String(chemin).split(/[\\/]/).pop(),
    satellite: () => PG.get('/satellite/turbidite'),

    /* ---------- actions (agents n8n) ---------- */
    planifierMission: (type = 'auto', extra = {}) => PG.post(PG.conf.n8n + '/pg-mission', { type, ...extra }),
    envoyerDroneSur: zoneIds => PG.post(PG.conf.n8n + '/pg-mission', { type: 'zone', zone_ids: zoneIds }),
    demanderAuxAgents: question => PG.post(PG.conf.n8n + '/pg-memoire', { question }),   // → {reponse, source}
    verifierPollution: () => PG.post(PG.conf.n8n + '/pg-pollution', { source: 'satellite' }),
    rapportMensuel: () => PG.post(PG.conf.n8n + '/pg-checkup', { rapport: true }),
    lancerExperiences: (configs, seeds = [0, 1, 2], demo = true) => PG.post(PG.conf.n8n + '/pg-experiences', { configs, seeds, demo }),

    /* ---------- actions directes (API) ---------- */
    signalerRejet: (lat, lon, source = 'operateur') => PG.post(PG.conf.api + '/rejets', { lat, lon, source }),
    changerStatutAlerte: (id, statut, note = '') => PG.post(PG.conf.api + `/alertes/${id}/statut`, { statut, note }),
    majBateau: (id, statut, extra = {}) => PG.post(PG.conf.api + `/bateaux/${id}`, { statut, ...extra }),
    async analyserImage(fichier, lat, lon, detections = null, zoneNom = null) {
      const f = new FormData();
      f.append('image', fichier); f.append('lat', lat); f.append('lon', lon);
      if (detections) f.append('detections', JSON.stringify(detections));
      if (zoneNom) f.append('zone_nom', zoneNom);
      const r = await fetch(PG.conf.api + '/analyse', { method: 'POST', body: f });
      if (!r.ok) throw new Error('analyse → ' + r.status);
      return r.json();
    },

    /* ---------- correspondance avec les niveaux de la plateforme ---------- */
    // gravite de l'API (couleur) : null | 'très peu' | 'moyen' | 'beaucoup'
    niveauPlateforme(z) {
      const d = z.dernier_passage;
      if (!d) return 'hist';
      if (d.couverture < 0.03) return 'nu';
      return { 'très peu': 'min', 'moyen': 'moy', 'beaucoup': 'tres' }[d.gravite] || 'sain';
    },

    /* ---------- rafraîchissement automatique ---------- */
    async lireTout() {
      const [zones, alertes, journal, missions, mission_active, bateaux] = await Promise.all([
        PG.zones(), PG.alertes(), PG.journal(), PG.missions(), PG.missionActive(), PG.bateaux()]);
      return { zones, alertes, journal, missions, mission_active, bateaux, maj: new Date() };
    },
    demarrer(conf, rappel) {
      Object.assign(PG.conf, conf || {});
      let enCours = false;
      const tour = async () => {
        if (enCours) return; enCours = true;
        try { rappel(await PG.lireTout()); } catch (e) { console.warn('PosidoniaGuard : API injoignable', e.message); rappel(null, e); }
        enCours = false;
      };
      tour();
      return setInterval(tour, PG.conf.periode_ms);
    }
  };
  window.PG = PG;
})();
