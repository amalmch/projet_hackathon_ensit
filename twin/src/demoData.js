/* Données de démonstration : vraies images du split TEST de mergeddata, avec les détections du YOLO11s de Chaima
   (public/demo/detections.json). Les positions sont des points en mer du golfe de Gabès (vérifiés sur le relief). */

export const BASE = { lat: 33.893, lon: 10.11, nom: "Base · port de Gabès" };
export const EMISSAIRE = { lat: 33.93, lon: 10.112, nom: "Émissaire du GCT" };

// p1 = photo d'il y a 30 jours (mémoire), p2 = photo du prochain passage
export const ZONES_SUIVIES = [
  { nom: "Ghannouch Nord", lat: 33.982, lon: 10.128, p1: "ghannouch_nord_2", p2: "ghannouch_nord_1" },
  { nom: "Ghannouch Sud", lat: 33.94, lon: 10.128, p1: "ghannouch_sud_1", p2: "ghannouch_sud_2" },
  { nom: "Chott Essalam", lat: 33.958, lon: 10.14, p1: "chott_2", p2: "chott_1" },
  { nom: "Port de Gabès", lat: 33.905, lon: 10.122, p1: "port_1", p2: "port_2" },
  { nom: "Kettana", lat: 33.871, lon: 10.138, p1: "kettana_1", p2: "kettana_2" },
];

export const ZONES_ANCIENNES = [
  { nom: "Ancien herbier Sud (carte 1990)", lat: 33.86, lon: 10.16, photo: "zarrat", note: "Carte des herbiers de 1990" },
  { nom: "Ancien herbier Teboulbou (carte 1990)", lat: 33.885, lon: 10.15, photo: "teboulbou", note: "Carte des herbiers de 1990" },
];

let DETS = null;
export async function photoDemo(cle) {
  if (!DETS) DETS = await (await fetch("/demo/detections.json")).json();
  const blob = await (await fetch(`/demo/${cle}.jpg`)).blob();
  return { fichier: new File([blob], `${cle}.jpg`, { type: "image/jpeg" }), detections: DETS[cle] || [] };
}

export function photoPourZone(nom, passage = "p2") {
  const z = ZONES_SUIVIES.find((x) => x.nom === nom);
  if (z) return z[passage];
  const a = ZONES_ANCIENNES.find((x) => x.nom === nom);
  return a ? a.photo : null;
}
