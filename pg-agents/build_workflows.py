"""Génère les 7 workflows n8n des agents PosidoniaGuard (fichiers importables dans n8n/workflows/).

    python build_workflows.py            → n8n/workflows/*.json

Aucun secret dans les workflows : les clés restent dans le .env de l'API d'analyse.
Pour changer l'adresse de l'API ou de n8n, modifier le nœud « Config » de chaque workflow (ou API/N8N ci-dessous).
"""
from __future__ import annotations

import json
import uuid
from pathlib import Path

API = "http://127.0.0.1:8100"   # pas « localhost » : sous Windows, Node le résout en ::1 (IPv6) alors que l'API écoute en IPv4
N8N = "http://127.0.0.1:5678"
RUNNER = "http://127.0.0.1:8200"
OUT = Path(__file__).parent / "n8n" / "workflows"
NS = uuid.UUID("6f1c2b6e-1f3a-4c55-9d1e-7a1b2c3d4e5f")


def uid(*k):
    return str(uuid.uuid5(NS, "/".join(map(str, k))))


class WF:
    def __init__(self, name, slug):
        self.name, self.slug, self.nodes, self.conn = name, slug, [], {}

    def add(self, name, type_, ver, params, x, y, **extra):
        n = {"parameters": params, "id": uid(self.slug, name), "name": name, "type": type_, "typeVersion": ver,
             "position": [x, y]}
        n.update(extra)
        self.nodes.append(n)
        return name

    def link(self, a, b, out=0, inp=0):
        m = self.conn.setdefault(a, {"main": []})["main"]
        while len(m) <= out:
            m.append([])
        m[out].append({"node": b, "type": "main", "index": inp})

    def chain(self, *names):
        for a, b in zip(names, names[1:]):
            self.link(a, b)

    def save(self, fname, notes=""):
        # identifiant fixe : réimporter met à jour le même workflow (pas de doublon) et permet
        # de le publier en ligne de commande (n8n 2.x : publish:workflow --id=...)
        wid = "pgAgent" + fname.split("_")[0] + fname.split("_")[-1].split(".")[0][:7].capitalize()
        wid = (wid + "0000000000000000")[:16]
        wf = {"id": wid, "name": self.name, "nodes": self.nodes, "connections": self.conn, "active": False,
              "settings": {"executionOrder": "v1", "saveManualExecutions": True},
              "pinData": {}, "meta": {"templateCredsSetupCompleted": True}, "tags": []}
        if notes:
            self.add("Note", "n8n-nodes-base.stickyNote", 1, {"content": notes, "height": 260, "width": 420},
                     -620, -120)
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / fname).write_text(json.dumps(wf, ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------- briques
def webhook(w, path, x=-400, y=0, respond_node=False):
    p = {"httpMethod": "POST", "path": path, "options": {}}
    if respond_node:
        p["responseMode"] = "responseNode"
    return w.add(f"Webhook {path}", "n8n-nodes-base.webhook", 2, p, x, y, webhookId=uid(w.slug, "wh", path))


def schedule(w, name, rule, x=-400, y=200):
    return w.add(name, "n8n-nodes-base.scheduleTrigger", 1.2, {"rule": {"interval": [rule]}}, x, y)


def config(w, x=-180, y=100, **more):
    vals = {"api": API, "n8n": N8N, **more}
    code = ("// Adresses des services : à modifier ici si besoin (aucun secret).\n"
            f"const conf = {json.dumps(vals, ensure_ascii=False)};\n"
            "const entree = $input.first().json;\n"
            "// Webhook : les données sont dans body ; déclencheur horaire : objet vide.\n"
            "return [{ json: { ...conf, entree: entree.body ?? {}, declencheur: entree.body ? 'webhook' : 'horaire' } }];")
    return w.add("Config", "n8n-nodes-base.code", 2, {"jsCode": code}, x, y)


def code(w, name, js, x, y, mode=None):
    p = {"jsCode": js}
    if mode:
        p["mode"] = mode
    return w.add(name, "n8n-nodes-base.code", 2, p, x, y)


def http(w, name, method, url, body_expr=None, x=0, y=0, timeout=60000, un_par_un=False):
    p = {"method": method, "url": url, "options": {"timeout": timeout}}
    if un_par_un:   # un entraînement à la fois (une seule carte graphique)
        p["options"]["batching"] = {"batch": {"batchSize": 1, "batchInterval": 0}}
    if body_expr:
        p.update({"sendBody": True, "specifyBody": "json", "jsonBody": body_expr})
    return w.add(name, "n8n-nodes-base.httpRequest", 4.2, p, x, y)


def cond(left, op, right=None, typ="string"):
    c = {"id": str(uuid.uuid4()), "leftValue": left, "operator": {"type": typ, "operation": op}}
    if right is not None:
        c["rightValue"] = right
    if op in ("true", "false", "exists", "notExists", "empty", "notEmpty"):
        c["operator"]["singleValue"] = True
    return c


def cond_block(conds):
    return {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"}, "conditions": conds,
            "combinator": "and"}


def if_(w, name, left, op, right=None, typ="string", x=0, y=0):
    return w.add(name, "n8n-nodes-base.if", 2, {"conditions": cond_block([cond(left, op, right, typ)]), "options": {}}, x, y)


def switch(w, name, left, cases, x, y):
    rules = [{"conditions": cond_block([cond(left, "equals", v)]), "renameOutput": True, "outputKey": label}
             for label, v in cases]
    return w.add(name, "n8n-nodes-base.switch", 3,
                 {"rules": {"values": rules}, "options": {"fallbackOutput": "extra", "renameFallbackOutput": "Autres"}}, x, y)


C = "$('Config').first().json"
REDIGER = lambda agent, prompt, secours: (
    "={{ JSON.stringify({ agent: '" + agent + "', prompt: " + prompt + ", secours: " + secours + " }) }}")
NOTIF = lambda dest, texte, agent: (
    "={{ JSON.stringify({ destinataire: " + dest + ", agent: '" + agent + "', texte: " + texte + " }) }}")
HTTP_JS = """const C = $('Config').first().json;
const get = (p) => this.helpers.httpRequest({ method: 'GET', url: C.api + p, json: true });
"""

# =============================================================== 1. Mémoire
w = WF("PG · Agent Mémoire (questions sur les herbiers)", "memoire")
wh = webhook(w, "pg-memoire", respond_node=True)
cf = config(w)
lire = code(w, "Lire la mémoire", HTTP_JS + r"""
const [zones, alertes, missions, journal] = await Promise.all([
  get('/zones'), get('/alertes'), get('/missions?limite=5'), get('/agents/journal?limite=15')]);
const enCours = alertes.filter(a => !String(a.statut).startsWith('clos'));
const q = (C.entree.question || 'Quel est l’état des herbiers et où faut-il envoyer le drone en priorité ?').slice(0, 600);
const fiche = zones.map(z => {
  const d = z.dernier_passage;
  return `- ${z.nom} (${z.lat.toFixed(5)}, ${z.lon.toFixed(5)}, origine ${z.origine}) : ` + (d
    ? `couverture ${(d.couverture*100).toFixed(0)} %, nécrose ${(d.necrose*100).toFixed(0)} %, évolution ${d.evolution_pct ?? '—'} %, dernier passage ${d.t.slice(0,10)}`
    : 'jamais visitée');
}).join('\n');
const al = enCours.map(a => `- [${a.type}, ${a.statut}] ${a.message}`).join('\n') || '- aucune';
const prompt = `Question de l'équipe : ${q}\n\nMémoire des zones :\n${fiche || '- aucune zone'}\n\nAlertes en cours :\n${al}\n\n` +
  `Dernières missions : ${missions.map(m => `#${m.id} ${m.type} (${m.statut})`).join(', ') || 'aucune'}.\n` +
  `Réponds en 5 phrases maximum, avec des noms de zones et des chiffres tirés de ces données.`;
const prio = zones.filter(z => !z.dernier_passage).map(z => z.nom);
const secours = `${zones.length} zone(s) en mémoire, ${enCours.length} alerte(s) en cours` +
  (enCours.length ? ` (${enCours.map(a => a.type).join(', ')})` : '') + '.' +
  (prio.length ? ` Zones jamais visitées : ${prio.join(', ')}.` : '');
return [{ json: { question: q, prompt, secours, n_zones: zones.length, n_alertes: enCours.length } }];""", 40, 100)
ia = http(w, "Répondre (LLM)", "POST", f"={{{{ {C}.api }}}}/ia/rediger",
          REDIGER("Mémoire", "$json.prompt", "$json.secours"), 260, 100)
rep = w.add("Réponse", "n8n-nodes-base.respondToWebhook", 1.1,
            {"respondWith": "json", "responseBody": "={{ JSON.stringify({ question: $('Lire la mémoire').first().json.question, reponse: $json.texte, source: $json.source }) }}",
             "options": {}}, 480, 100)
w.chain(wh, cf, lire, ia, rep)
w.save("01_agent_memoire.json", "## Agent Mémoire\nRépond aux questions de l'équipe à partir de la mémoire (zones, passages, alertes, missions).\n\nPOST /webhook/pg-memoire  {\"question\": \"…\"}\n→ {reponse, source}. La plateforme peut l'afficher dans une boîte « Demander aux agents ».")

# =============================================================== 2. Mission
w = WF("PG · Agent Mission (planifie le drone)", "mission")
wh = webhook(w, "pg-mission")
sc = schedule(w, "Chaque matin 6 h", {"field": "cronExpression", "expression": "0 6 * * *"})
cf = config(w, base_lat=33.8960, base_lon=10.1120, max_points=8)
w.link(wh, cf); w.link(sc, cf)
plan = code(w, "Planifier la tournée", HTTP_JS + r"""
const e = C.entree;
const type = e.type || 'auto';                 // auto | exploration | checkup | confirmation | zone
const [zones, dus, alertes, active] = await Promise.all([
  get('/zones'), get('/checkups/a-faire'), get('/alertes'), get('/missions/active')]);
if (active && type !== 'confirmation') {
  return [{ json: { points: [], type, raison: `Mission #${active.id} déjà en cours : rien de nouveau.` } }];
}
const cand = new Map();
const ajoute = (z, prio, action, motif) => {
  const k = z.id ?? `${z.lat},${z.lon}`;
  const old = cand.get(k);
  if (!old || old.prio < prio) cand.set(k, { zone_id: z.id ?? null, nom: z.nom || 'Point signalé', lat: z.lat, lon: z.lon, prio, action, motif });
};
if (type === 'confirmation' && e.lat != null) ajoute({ lat: +e.lat, lon: +e.lon, nom: e.nom || 'Suspicion de rejet' }, 100, 'confirmer_rejet', e.raison || 'suspicion de rejet');
const crit = new Set(alertes.filter(a => !String(a.statut).startsWith('clos') && ['zone_tres_infectee', 'degradation', 'zone_a_proteger'].includes(a.type)).map(a => a.zone_id));
for (const z of zones) {
  if (type === 'zone' && !(e.zone_ids || []).includes(z.id)) continue;
  if (type === 'zone') { ajoute(z, 90, 'analyser', 'demande de l’équipe'); continue; }
  if (['auto', 'checkup'].includes(type) && crit.has(z.id)) ajoute(z, 80, 'analyser', 'zone sous alerte');
  if (['auto', 'exploration'].includes(type) && !z.dernier_passage) ajoute(z, 60, 'explorer', z.origine === 'historique' ? 'ancienne zone d’herbier jamais revue' : 'jamais visitée');
}
if (['auto', 'checkup'].includes(type)) for (const z of dus) if (z.jours_depuis_dernier_passage != null) ajoute(z, 40, 'analyser', `check-up (${z.jours_depuis_dernier_passage} jours)`);
// Ordre : priorité d'abord, puis plus proche voisin depuis la base (moins de batterie, moins de temps).
const d = (a, b) => Math.hypot((a.lat - b.lat) * 111.3, (a.lon - b.lon) * 111.3 * Math.cos(a.lat * Math.PI / 180));
let restants = [...cand.values()].sort((a, b) => b.prio - a.prio).slice(0, C.max_points);
const urgents = restants.filter(p => p.prio >= 80), autres = restants.filter(p => p.prio < 80);
const ordre = []; let pos = { lat: C.base_lat, lon: C.base_lon };
for (const groupe of [urgents, autres]) {
  const g = [...groupe];
  while (g.length) { g.sort((a, b) => d(pos, a) - d(pos, b)); const p = g.shift(); ordre.push(p); pos = p; }
}
let km = 0; pos = { lat: C.base_lat, lon: C.base_lon };
for (const p of ordre) { km += d(pos, p); pos = p; }
km += d(pos, { lat: C.base_lat, lon: C.base_lon });
const raison = ordre.length ? `${ordre.length} point(s), ${km.toFixed(1)} km aller-retour : ` + ordre.map(p => `${p.nom} (${p.motif})`).join(' → ') : 'Aucune zone à visiter.';
return [{ json: { type, points: ordre, km: +km.toFixed(2), raison } }];""", 40, 100)
besoin = if_(w, "Mission nécessaire ?", "={{ $json.points.length }}", "gt", 0, "number", 260, 100)
cree = http(w, "Créer la mission", "POST", f"={{{{ {C}.api }}}}/missions",
            "={{ JSON.stringify({ type: $json.type, raison: $json.raison, points: $json.points }) }}", 480, 0)
brief = http(w, "Brief pour le pilote (LLM)", "POST", f"={{{{ {C}.api }}}}/ia/rediger",
             REDIGER("Mission", "'Rédige un brief de mission de 3 phrases pour le pilote du drone sous-marin. Mission : ' + $('Planifier la tournée').first().json.raison + '. Rappelle de remonter en surface pour le GPS à chaque point.'",
                     "'Mission ' + $json.id + ' : ' + $('Planifier la tournée').first().json.raison"), 700, 0)
envoi = http(w, "Prévenir le drone", "POST", f"={{{{ {C}.api }}}}/notifier",
             NOTIF("'drone'", "'Nouvelle mission #' + $('Créer la mission').first().json.id + '\\n' + $json.texte + '\\n\\nPoints : ' + $('Planifier la tournée').first().json.points.map((p, i) => `${i+1}. ${p.nom} https://maps.google.com/?q=${p.lat},${p.lon}`).join('\\n')", "Mission"), 920, 0)
rien = http(w, "Journal : rien à faire", "POST", f"={{{{ {C}.api }}}}/agents/journal",
            "={{ JSON.stringify({ agent: 'Mission', message: $json.raison }) }}", 480, 220)
w.chain(cf, plan, besoin)
w.link(besoin, cree, 0); w.link(besoin, rien, 1)
w.chain(cree, brief, envoi)
w.save("02_agent_mission.json", "## Agent Mission\nChoisit où envoyer le drone : point de rejet à confirmer (priorité 100), zones sous alerte (80), anciennes zones jamais revues (60), check-ups de 30 jours (40). Trie par priorité puis par plus proche voisin depuis la base.\n\nPOST /webhook/pg-mission  {\"type\": \"auto|exploration|checkup|confirmation|zone\", \"lat\", \"lon\", \"zone_ids\"}\nLe téléphone lit la mission sur GET /missions/active.")

# =============================================================== 3. Analyse
w = WF("PG · Agent Analyse (après chaque passage du drone)", "analyse")
wh = webhook(w, "pg-analyse")
cf = config(w)
prep = code(w, "Lire le résultat", r"""const C = $('Config').first().json;
const r = C.entree;                         // résultat complet de POST /analyse, envoyé par l'API
const a = r.analyse || {}, inf = a.infection || {}, comp = r.comparaison || {};
const sp = a.especes || {};
const det = (inf.details || []).map(d => d.affichage || `${d.niveau} · ${(d.ratio_tissu_abime*100).toFixed(0)} %`);
const faits = [
  `Zone : ${r.zone?.nom} (${(+r.lat).toFixed(5)}, ${(+r.lon).toFixed(5)})`,
  `Posidonie ${((sp.posidonie?.couverture||0)*100).toFixed(0)} %, cymodocée ${((sp.cymodocee?.couverture||0)*100).toFixed(0)} %, fond nu ${((a.fond_nu||0)*100).toFixed(0)} %`,
  `Herbes infectées analysées par le Transformer : ${inf.n_infectees || 0}` + (det.length ? ` (${det.join(' ; ')})` : ''),
  `Évolution depuis le dernier passage : ${comp.evolution_pct != null ? comp.evolution_pct + ' % (' + comp.tendance + ')' : 'premier passage'}`,
  `Température de l'eau : ${r.temperature_eau != null ? r.temperature_eau.toFixed(1) + ' °C' : 'inconnue'}`,
  `Panache blanchâtre probable : ${a.panache_probable ? 'oui' : 'non'}`,
  `Alertes créées : ${(r.alertes || []).map(x => x.type).join(', ') || 'aucune'}`];
const suite = [];
if (inf.pire_niveau === 'infection critique') suite.push('expertise INSTM et transplantation (pas d’arrachage)');
if (comp.tendance === 'dégradation') suite.push('check-up rapproché dans 15 jours');
if (a.panache_probable) suite.push('alerte à l’usine et protection des herbiers sains voisins');
if (comp.recolonisation_cymodocee) suite.push('suivre la recolonisation par la cymodocée');
return [{ json: { zone: r.zone, alertes: r.alertes || [], faits, suite,
  prompt: 'Rédige une analyse de 4 phrases pour la plateforme à partir de ces mesures :\n' + faits.join('\n') +
          (suite.length ? '\nSuites prévues : ' + suite.join(' ; ') : '') + '\nTermine par la recommandation principale.',
  secours: r.resume || faits.join('. ') } }];""", 40, 100)
ia = http(w, "Rédiger l'analyse (LLM)", "POST", f"={{{{ {C}.api }}}}/ia/rediger",
          REDIGER("Analyse", "$json.prompt", "$json.secours"), 260, 100)
alerte = if_(w, "Des alertes ?", "={{ $('Lire le résultat').first().json.alertes.length }}", "gt", 0, "number", 480, 100)
fwd = http(w, "Transmettre à l'agent Alertes", "POST", f"={{{{ {C}.n8n }}}}/webhook/pg-alertes",
           "={{ JSON.stringify({ origine: 'analyse', alertes: $('Lire le résultat').first().json.alertes }) }}", 700, 0)
eq = http(w, "Informer l'équipe", "POST", f"={{{{ {C}.api }}}}/notifier",
          NOTIF("'equipe'", "'Analyse · ' + $('Lire le résultat').first().json.zone.nom + '\\n' + $('Rédiger l\\'analyse (LLM)').first().json.texte", "Analyse"), 700, 220)
w.chain(wh, cf, prep, ia, alerte)
w.link(alerte, fwd, 0); w.link(alerte, eq, 0); w.link(alerte, eq, 1)
w.save("03_agent_analyse.json", "## Agent Analyse\nDéclenché par l'API après chaque POST /analyse (variable PG_N8N_URL). Résume YOLO + Transformer + température + évolution, informe l'équipe et passe les alertes à l'agent Alertes.")

# =============================================================== 4. Pollution
w = WF("PG · Agent Pollution (phosphogypse : satellite, bouée)", "pollution")
wh = webhook(w, "pg-pollution")
sc = schedule(w, "Toutes les 6 heures", {"field": "hours", "hoursInterval": 6})
cf = config(w, emissaire_lat=33.9300, emissaire_lon=10.1120)
w.link(wh, cf); w.link(sc, cf)
mes = code(w, "Mesurer", HTTP_JS + r"""
const e = C.entree;
if (e.source === 'bouee') {
  const r = await this.helpers.httpRequest({ method: 'POST', url: C.api + '/bouee', body: e, json: true });
  return [{ json: { source: 'bouée ESP32', lat: e.lat, lon: e.lon, suspicion: r.suspicion,
    detail: `pH ${e.ph ?? '—'}, turbidité ${e.turbidite_ntu ?? '—'} NTU` } }];
}
const lat = e.lat ?? C.emissaire_lat, lon = e.lon ?? C.emissaire_lon;
const s = await get(`/satellite/turbidite?lat=${lat}&lon=${lon}`);
if (!s.disponible) return [{ json: { source: 'Sentinel-2', lat, lon, suspicion: false, detail: 'image indisponible : ' + s.erreur } }];
return [{ json: { source: s.mode === 'demo' ? 'Sentinel-2 (démo)' : 'Sentinel-2', lat, lon, suspicion: s.suspicion,
  detail: `eau ${s.rapport} fois plus trouble que la référence au large (seuil ${s.seuil})` } }];""", 40, 100)
sus = if_(w, "Suspicion de rejet ?", "={{ $json.suspicion }}", "true", None, "boolean", 260, 100)
drone = http(w, "Envoyer le drone confirmer", "POST", f"={{{{ {C}.n8n }}}}/webhook/pg-mission",
             "={{ JSON.stringify({ type: 'confirmation', lat: $json.lat, lon: $json.lon, nom: 'Suspicion de rejet (' + $json.source + ')', raison: $json.detail }) }}", 480, 0)
inf = http(w, "Prévenir l'équipe", "POST", f"={{{{ {C}.api }}}}/notifier",
           NOTIF("'equipe'", "'Suspicion de rejet de phosphogypse (' + $('Mesurer').first().json.source + ') : ' + $('Mesurer').first().json.detail + '. Le drone part confirmer. L’usine ne sera alertée qu’après confirmation (preuve image).'", "Pollution"), 700, 0)
ras = http(w, "Journal : RAS", "POST", f"={{{{ {C}.api }}}}/agents/journal",
           "={{ JSON.stringify({ agent: 'Pollution', message: 'RAS · ' + $json.source + ' : ' + $json.detail }) }}", 480, 220)
w.chain(cf, mes, sus)
w.link(sus, drone, 0); w.link(sus, ras, 1); w.link(drone, inf)
w.save("04_agent_pollution.json", "## Agent Pollution\nNiveau 1 : Sentinel-2 (Copernicus) toutes les 6 h. Niveau 3 : bouée ESP32 (POST /webhook/pg-pollution {source:'bouee', lat, lon, ph, turbidite_ntu}).\nUne suspicion ne déclenche PAS l'alerte à l'usine : elle envoie le drone (niveau 2) confirmer. La confirmation (panache sur l'image) crée l'alerte « rejet détecté ».")

# =============================================================== 5. Alertes
w = WF("PG · Agent Alertes (usine, bateaux à rideaux, INSTM)", "alertes")
wh = webhook(w, "pg-alertes")
cf = config(w)
tri = code(w, "Trier les alertes", HTTP_JS + r"""
const [bateaux, zones] = await Promise.all([get('/bateaux'), get('/zones')]);
const libres = bateaux.filter(b => b.statut === 'au_port' || b.statut === 'disponible');
const out = [];
// Rejets d'abord : le premier bateau libre va contenir le panache, les suivants protègent les herbiers
const liste = (C.entree.alertes || []).slice().sort((a, b) => (a.type === 'rejet_detecte' ? 0 : 1) - (b.type === 'rejet_detecte' ? 0 : 1));
for (const a of liste) {
  if (a.statut && a.statut !== 'ouverte') continue;              // déjà traitée
  const z = zones.find(z => z.id === a.zone_id);
  const grav = z?.dernier_passage?.gravite ?? null;               // null = sain
  const etat = { 'très peu': 'très peu infecté', 'moyen': 'moyennement infecté', 'beaucoup': 'en infection critique' }[grav] || 'sain';
  // Rideau devant un herbier seulement s'il est sain ou très peu atteint : ailleurs il ne sauverait pas l'herbier.
  const rideau = a.type === 'rejet_detecte' || (a.type === 'zone_a_proteger' && (grav === null || grav === 'très peu'));
  let bateau = null;
  if (rideau && libres.length) {
    const d = (b) => Math.hypot(b.lat - a.lat, (b.lon - a.lon) * Math.cos(a.lat * Math.PI / 180));
    libres.sort((x, y) => d(x) - d(y));
    bateau = libres.shift();
  }
  out.push({ json: { ...a, zone_nom: z?.nom || 'panache de phosphogypse', gravite_zone: grav, etat_zone: etat,
    rideau_autorise: rideau, bateau, carte: `https://maps.google.com/?q=${a.lat},${a.lon}` } });
}
return out;""", 40, 100)
sw = switch(w, "Type d'alerte", "={{ $json.type }}",
            [("Rejet", "rejet_detecte"), ("Zone à protéger", "zone_a_proteger"), ("Infection critique", "zone_tres_infectee")], 260, 100)
# rejet → usine + autorités
usine = http(w, "Alerter l'usine GCT", "POST", f"={{{{ {C}.api }}}}/notifier",
             NOTIF("'usine'", "'⚠️ Rejet détecté près de l’émissaire, le ' + $json.t + '.\\n' + $json.message + '\\nPosition : ' + $json.carte + '\\nMerci de vérifier vos rejets. Preuve horodatée et image conservées.'", "Alertes"), 520, -160)
auto = http(w, "Alerter les autorités", "POST", f"={{{{ {C}.api }}}}/notifier",
            NOTIF("'autorites'", "'Rejet de phosphogypse détecté (' + $('Trier les alertes').item.json.message + '). Position : ' + $('Trier les alertes').item.json.carte", "Alertes"), 740, -160)
okb = if_(w, "Bateau libre pour contenir ?", "={{ $('Trier les alertes').item.json.bateau !== null }}", "true", None, "boolean", 960, -160)
batr = http(w, "Envoyer le bateau (confinement)", "POST", f"={{{{ {C}.api }}}}/bateaux/{{{{ $('Trier les alertes').item.json.bateau.id }}}}",
            "={{ JSON.stringify({ statut: 'en_route', cible: { alerte_id: $('Trier les alertes').item.json.id, zone: 'panache de phosphogypse', confinement: true, lat: $('Trier les alertes').item.json.lat, lon: $('Trier les alertes').item.json.lon } }) }}", 1180, -240)
eqr = http(w, "Prévenir l'équipage (confinement)", "POST", f"={{{{ {C}.api }}}}/notifier",
           NOTIF("'bateaux'", "$('Trier les alertes').item.json.bateau.nom + ' : déployer le rideau anti-turbidité AUTOUR du panache de phosphogypse pour le contenir.\\nPosition : ' + $('Trier les alertes').item.json.carte", "Alertes"), 1400, -240)
st1b = http(w, "Statut : bateau envoyé (rejet)", "POST", f"={{{{ {C}.api }}}}/alertes/{{{{ $('Trier les alertes').item.json.id }}}}/statut",
            "={{ JSON.stringify({ statut: 'bateau_envoye', note: 'usine et autorités prévenues ; ' + $('Trier les alertes').item.json.bateau.id + ' contient le panache' }) }}", 1620, -240)
st1 = http(w, "Statut : notifiée", "POST", f"={{{{ {C}.api }}}}/alertes/{{{{ $('Trier les alertes').item.json.id }}}}/statut",
           "={{ JSON.stringify({ statut: 'notifiee', note: 'usine et autorités prévenues ; aucun bateau libre' }) }}", 1180, -80)
# zone à protéger → bateau
ok = if_(w, "Rideau autorisé ?", "={{ $json.rideau_autorise && $json.bateau !== null }}", "true", None, "boolean", 520, 60)
bat = http(w, "Envoyer le bateau", "POST", f"={{{{ {C}.api }}}}/bateaux/{{{{ $json.bateau.id }}}}",
           "={{ JSON.stringify({ statut: 'en_route', cible: { alerte_id: $json.id, zone: $json.zone_nom, lat: $json.lat, lon: $json.lon } }) }}", 740, 0)
equip = http(w, "Prévenir l'équipage", "POST", f"={{{{ {C}.api }}}}/notifier",
             NOTIF("'bateaux'", "$('Trier les alertes').item.json.bateau.nom + ' : poser le rideau anti-turbidité entre le rejet et l’herbier « ' + $('Trier les alertes').item.json.zone_nom + ' » (herbier ' + $('Trier les alertes').item.json.etat_zone + ').\\nPosition : ' + $('Trier les alertes').item.json.carte", "Alertes"), 960, 0)
st2 = http(w, "Statut : bateau envoyé", "POST", f"={{{{ {C}.api }}}}/alertes/{{{{ $('Trier les alertes').item.json.id }}}}/statut",
           "={{ JSON.stringify({ statut: 'bateau_envoye', note: $('Trier les alertes').item.json.bateau.id }) }}", 1180, 0)
nobat = http(w, "Pas de rideau : prévenir l'équipe", "POST", f"={{{{ {C}.api }}}}/notifier",
             NOTIF("'equipe'", "'Zone « ' + $json.zone_nom + ' » menacée par un rejet, mais ' + ($json.bateau ? 'l’herbier est déjà ' + $json.etat_zone + ' : le rideau ne le sauverait pas, check-up rapproché.' : 'aucun bateau libre : intervention manuelle nécessaire.')", "Alertes"), 740, 160)
# infection critique → INSTM
dem = http(w, "Rédiger la demande d'expertise (LLM)", "POST", f"={{{{ {C}.api }}}}/ia/rediger",
           REDIGER("Alertes", "'Rédige une demande d’expertise courte et polie à l’INSTM pour cette zone d’herbier : ' + $json.message + ' Position ' + $json.lat + ', ' + $json.lon + '. Demande une visite de biologistes et, si confirmé, un plan de transplantation de boutures saines. Rappelle que la posidonie est protégée.'",
                   "'Demande d’expertise : ' + $json.message + ' Position ' + $json.carte + '. Visite de biologistes souhaitée, puis transplantation de boutures si confirmé.'"), 520, 320)
instm = http(w, "Envoyer à l'INSTM", "POST", f"={{{{ {C}.api }}}}/notifier",
             NOTIF("'instm'", "$json.texte + '\\n' + $('Trier les alertes').item.json.carte", "Alertes"), 740, 320)
st3 = http(w, "Statut : expertise demandée", "POST", f"={{{{ {C}.api }}}}/alertes/{{{{ $('Trier les alertes').item.json.id }}}}/statut",
           "={{ JSON.stringify({ statut: 'expertise_demandee' }) }}", 960, 320)
# autres → équipe
autre = http(w, "Informer l'équipe", "POST", f"={{{{ {C}.api }}}}/notifier",
             NOTIF("'equipe'", "'[' + $json.type + '] ' + $json.message + '\\nAction : ' + $json.action", "Alertes"), 520, 480)
st4 = http(w, "Statut : notifiée (autres)", "POST", f"={{{{ {C}.api }}}}/alertes/{{{{ $('Trier les alertes').item.json.id }}}}/statut",
           "={{ JSON.stringify({ statut: 'notifiee' }) }}", 740, 480)
w.chain(wh, cf, tri, sw)
w.link(sw, usine, 0); w.chain(usine, auto, okb); w.link(okb, batr, 0); w.link(okb, st1, 1); w.chain(batr, eqr, st1b)
w.link(sw, ok, 1); w.link(ok, bat, 0); w.link(ok, nobat, 1); w.chain(bat, equip, st2)
w.link(sw, dem, 2); w.chain(dem, instm, st3)
w.link(sw, autre, 3); w.link(autre, st4)
w.save("05_agent_alertes.json", "## Agent Alertes\nRejet détecté → usine GCT + autorités (preuve horodatée) + bateau libre le plus proche qui contient le panache avec son rideau.\nZone à protéger → bateau libre le plus proche, SEULEMENT si l'herbier est sain ou très peu atteint ; sinon l'équipe est prévenue.\nInfection critique → demande d'expertise rédigée par le LLM, envoyée à l'INSTM (transplantation, jamais d'arrachage).\nAutres (dégradation, stress thermique, amélioration) → équipe.")

# =============================================================== 6. Check-up
w = WF("PG · Agent Check-up (30 jours et rapport mensuel)", "checkup")
wh = webhook(w, "pg-checkup")
sc = schedule(w, "Chaque jour 7 h", {"field": "cronExpression", "expression": "0 7 * * *"})
cf = config(w)
w.link(wh, cf); w.link(sc, cf)
bil = code(w, "Faire le bilan", HTTP_JS + r"""
const [zones, dus] = await Promise.all([get('/zones'), get('/checkups/a-faire')]);
const vis = zones.filter(z => z.dernier_passage);
const lignes = vis.map(z => `- ${z.nom} : couverture ${(z.dernier_passage.couverture*100).toFixed(0)} %, nécrose ${(z.dernier_passage.necrose*100).toFixed(0)} %, ` +
  `évolution ${z.dernier_passage.evolution_pct ?? '—'} % (${z.dernier_passage.tendance ?? 'premier passage'})`);
const pire = vis.filter(z => z.dernier_passage.tendance === 'dégradation').map(z => z.nom);
const mieux = vis.filter(z => z.dernier_passage.tendance === 'amélioration').map(z => z.nom);
const rapport = C.entree.rapport === true || new Date().getDate() === 1;   // rapport le 1er du mois ou sur demande
return [{ json: { dus: dus.map(z => z.id), noms_dus: dus.map(z => z.nom), rapport,
  prompt: `Rédige le rapport mensuel de santé des herbiers (6 phrases maximum) pour l'équipe et les partenaires.\nZones suivies :\n${lignes.join('\n') || '- aucune'}\n` +
          `Zones en dégradation : ${pire.join(', ') || 'aucune'}. En amélioration : ${mieux.join(', ') || 'aucune'}. Check-ups à faire : ${dus.length}.`,
  secours: `Rapport mensuel : ${vis.length} zone(s) suivie(s). Dégradation : ${pire.join(', ') || 'aucune'}. Amélioration : ${mieux.join(', ') || 'aucune'}. Check-ups à faire : ${dus.length}.` } }];""", 40, 100)
due = if_(w, "Check-ups à faire ?", "={{ $json.dus.length }}", "gt", 0, "number", 260, 0)
mis = http(w, "Demander une mission check-up", "POST", f"={{{{ {C}.n8n }}}}/webhook/pg-mission",
           "={{ JSON.stringify({ type: 'checkup' }) }}", 480, -60)
rap = if_(w, "Jour du rapport ?", "={{ $json.rapport }}", "true", None, "boolean", 260, 220)
red = http(w, "Rédiger le rapport (LLM)", "POST", f"={{{{ {C}.api }}}}/ia/rediger",
           REDIGER("Check-up", "$json.prompt", "$json.secours"), 480, 220)
env_ = http(w, "Envoyer le rapport", "POST", f"={{{{ {C}.api }}}}/notifier",
            NOTIF("'equipe'", "'📊 Rapport mensuel\\n' + $json.texte", "Check-up"), 700, 220)

w.link(cf, bil); w.link(bil, due); w.link(bil, rap)
w.link(due, mis, 0); w.link(rap, red, 0); w.link(red, env_)
w.save("06_agent_checkup.json", "## Agent Check-up\nChaque jour : zones sans passage depuis 30 jours → demande une tournée à l'agent Mission. Le drone compare ensuite avec la photo précédente (évolution en %).\nLe 1er du mois (ou POST /webhook/pg-checkup {\"rapport\": true}) : rapport mensuel rédigé par le LLM.")

# =============================================================== 7. Expériences (P6)
w = WF("PG · Agent Expériences (P6 : baselines, ablation, graines)", "experiences")
wh = webhook(w, "pg-experiences")
man = w.add("Lancer à la main", "n8n-nodes-base.manualTrigger", 1, {}, -400, 200)
cf = config(w, runner=RUNNER)
w.link(wh, cf); w.link(man, cf)
pl = code(w, "Plan d'expériences", r"""const C = $('Config').first().json, e = C.entree;
const configs = e.configs || ['yolo11n_baseline', 'yolo11s_baseline', 'rtdetr_l_baseline', 'yolo11n_sans_augmentation'];
const seeds = e.seeds || [0, 1, 2];               // le cahier demande 3 à 5 graines
const campagne = e.campagne || ('p6-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, ''));
const demo = e.demo ?? (C.declencheur !== 'webhook');   // lancement manuel = démonstration rapide
const out = [];
for (const config of configs) for (const seed of seeds) out.push({ json: { campagne, config, seed, demo } });
return out;""", 40, 100)
run = http(w, "Entraîner (runner)", "POST", f"={{{{ {C}.runner }}}}/lancer",
           "={{ JSON.stringify({ config: $json.config, seed: $json.seed, demo: $json.demo }) }}", 260, 100, timeout=14400000, un_par_un=True)
sav = http(w, "Enregistrer le résultat", "POST", f"={{{{ {C}.api }}}}/experiences",
           "={{ JSON.stringify({ campagne: $('Plan d\\'expériences').item.json.campagne, config: $json.config, seed: $json.seed, statut: $json.statut, metriques: $json.metriques || { erreur: $json.erreur } }) }}", 480, 100)
syn = code(w, "Synthèse (moyenne ± écart-type)", HTTP_JS + r"""
const campagne = $('Plan d\'expériences').first().json.campagne;
const lignes = await get('/experiences/synthese?campagne=' + encodeURIComponent(campagne));
const t = lignes.map(l => `${l.config} : mAP50 ${l.map50} ± ${l.map50_ecart_type}, mAP50-95 ${l.map50_95} ± ${l.map50_95_ecart_type} (${l.n_graines} graines)`);
return [{ json: { campagne, lignes, tableau: t.join('\n'),
  prompt: 'Voici les résultats (moyenne ± écart-type sur plusieurs graines) de nos expériences de détection posidonie/cymodocée sur mergeddata :\n' + t.join('\n') +
          '\nCommente en 4 phrases : meilleure configuration, effet de l’ablation, et si les écarts sont significatifs au regard des écarts-types.',
  secours: 'Résultats de la campagne ' + campagne + ' :\n' + t.join('\n') } }];""", 700, 100, mode="runOnceForAllItems")
com = http(w, "Commenter (LLM)", "POST", f"={{{{ {C}.api }}}}/ia/rediger",
           REDIGER("Expériences", "$json.prompt", "$json.secours"), 920, 100)
fin = http(w, "Envoyer le tableau", "POST", f"={{{{ {C}.api }}}}/notifier",
           NOTIF("'equipe'", "'🧪 Campagne ' + $('Synthèse (moyenne ± écart-type)').first().json.campagne + '\\n' + $('Synthèse (moyenne ± écart-type)').first().json.tableau + '\\n\\n' + $json.texte", "Expériences"), 1140, 100)
w.chain(cf, pl, run, sav, syn, com, fin)
w.save("07_agent_experiences.json", "## Agent Expériences (P6)\nLance chaque configuration × chaque graine sur le runner (pg_experiences/runner.py, machine d'entraînement), enregistre les métriques, calcule moyenne ± écart-type, fait commenter par le LLM et envoie le tableau.\nPOST /webhook/pg-experiences {\"configs\": [...], \"seeds\": [0,1,2], \"demo\": false}\n« Lancer à la main » = démonstration rapide (métriques simulées).")

print("Workflows écrits dans", OUT)
for f in sorted(OUT.glob("*.json")):
    print(" ", f.name)
