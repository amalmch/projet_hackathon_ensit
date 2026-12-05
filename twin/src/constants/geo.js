import constants from "../../../shared/geo_constants.json";

export const GEO_CONSTANTS = constants;

export const BBOX = constants.bbox;
export const ORIGIN = constants.origin;
export const PROJECTION = constants.projection;
export const TERRAIN_CONFIG = constants.terrain;
export const LOOK_CONFIG = constants.look;
export const DRONE_CONFIG = constants.drone;

/**
 * Convert WGS84 GPS coordinates to Babylon.js scene coordinates.
 * Exact formula shared with Chaima's Python code via shared/geo_constants.json:
 *   x = (lon - 10.15) * 92439
 *   z = (lat - 33.95) * 110922
 *   y = alt_m
 */
export function gpsToScene(lat, lon, altM = 0) {
  return {
    x: (lon - ORIGIN.lon) * PROJECTION.scaleX,
    y: Number(altM) || 0,
    z: (lat - ORIGIN.lat) * PROJECTION.scaleZ,
  };
}

/**
 * Convert Babylon.js scene coordinates back to WGS84 GPS coordinates.
 */
export function sceneToGps(x, y, z) {
  return {
    lat: z / PROJECTION.scaleZ + ORIGIN.lat,
    lon: x / PROJECTION.scaleX + ORIGIN.lon,
    alt_m: y,
  };
}

/**
 * Radius in meters for an alert ring from area in hectares:
 * r = sqrt(surf * 10000 / pi)
 */
export function alertRadiusMeters(surfHa) {
  const safeSurf = Math.max(Number(surfHa) || 0.05, 0.05);
  return Math.sqrt((safeSurf * 10000) / Math.PI);
}
