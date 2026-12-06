/* Données de démonstration : vraies images du split TEST de mergeddata, avec les détections du YOLO11s de Chaima
   (public/demo/detections.json, calculées par le modèle sur ces images). Positions : points en mer du golfe de Gabès,
   vérifiés sur le relief du jumeau. */

export const BASE = { lat: 33.893, lon: 10.11, nom: "Base · port de Gabès" };
export const PORT_BATEAUX = { lat: 33.897, lon: 10.115 };

/* Herbiers que le drone va DÉCOUVRIR (scénario 1), évaluer (scénario 2) puis revisiter (scénario 4).
   decouverte = photo de l'exploration et de l'analyse de santé · checkup = photo du passage 30 jours plus tard. */
export const HERBIERS = [
  { nom: "Ghannouch Nord", lat: 33.982, lon: 10.128, decouverte: "ghannouch_nord_2", checkup: "ghannouch_nord_1" },
  { nom: "Chott Essalam", lat: 33.958, lon: 10.14, decouverte: "chott_2", checkup: "chott_1" },
  { nom: "Herbier de cymodocée Est", lat: 33.95, lon: 10.165, decouverte: "chott_analyse", checkup: "chott_analyse" },
  { nom: "Ghannouch Sud", lat: 33.94, lon: 10.128, decouverte: "ghannouch_sud_1", checkup: "ghannouch_sud_2" },
  { nom: "Port de Gabès", lat: 33.905, lon: 10.122, decouverte: "port_1", checkup: "port_2" },
  { nom: "Kettana", lat: 33.871, lon: 10.138, decouverte: "kettana_1", checkup: "kettana_2" },
];

/* Points de patrouille sans herbier (le drone y passe et ne trouve que du sable / de l'eau). */
export const POINTS_VIDES = [
  { nom: "Fond sableux Nord-Est", lat: 33.968, lon: 10.15 },
  { nom: "Large de Gabès", lat: 33.905, lon: 10.16 },
];

/* Mémoire de départ : anciennes zones de la carte des herbiers de 1990 (agent Mémoire). */
export const ZONES_ANCIENNES = [
  { nom: "Ancien herbier Sud (carte 1990)", lat: 33.86, lon: 10.16, photo: "zarrat", note: "Carte des herbiers de 1990" },
  { nom: "Ancien herbier Teboulbou (carte 1990)", lat: 33.885, lon: 10.15, photo: "teboulbou", note: "Carte des herbiers de 1990" },
];

/* Patrouille anti-pollution : au large, LOIN des herbiers. Le panache est trouvé au dernier point. */
export const PATROUILLE_POLLUTION = [
  { nom: "Patrouille · large de Gabès", lat: 33.905, lon: 10.16, photo: "eau_claire" },
  { nom: "Patrouille · chenal Est", lat: 33.915, lon: 10.182, photo: "eau_claire" },
  { nom: "Patrouille · panache", lat: 33.925, lon: 10.172, photo: "panache_simule" },
];

let DETS = null;
export async function photoDemo(cle) {
  if (!DETS) DETS = await (await fetch("/demo/detections.json")).json();
  const blob = await (await fetch(`/demo/${cle}.jpg`)).blob();
  return { fichier: new File([blob], `${cle}.jpg`, { type: "image/jpeg" }), detections: DETS[cle] || [], url: `/demo/${cle}.jpg` };
}

export function herbier(nom) {
  return HERBIERS.find((h) => h.nom === nom) || null;
}

/* Photo à utiliser pour une zone lors d'un passage : « decouverte » ou « checkup ». */
export function photoPourZone(nom, passage = "decouverte") {
  const h = herbier(nom);
  if (h) return h[passage];
  const a = ZONES_ANCIENNES.find((x) => x.nom === nom);
  return a ? a.photo : null;
}

/* Dates simulées pour raconter 30 jours en 5 minutes (affichées comme telles dans la plateforme). */
export const ilYa = (jours) => new Date(Date.now() - jours * 864e5).toISOString().slice(0, 19) + "+00:00";
