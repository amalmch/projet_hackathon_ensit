import { ORIGIN, PROJECTION } from "../constants/geo.js";

/**
 * Convert a camera pixel detection (px, py) to WGS84 (lat, lon)
 * using drone GPS, altitude, heading (cap_deg), camera FOV, and gimbal pitch.
 */
export function pixelToGps({
  px,
  py,
  imgWidth = 512,
  imgHeight = 512,
  droneLat,
  droneLon,
  altM,
  capDeg,
  fovHDeg = 66.0,
  fovVDeg = 52.0,
  gimbalPitchDeg = -90.0,
  targetPlaneAltM = 0.0,
}) {
  const heightAbovePlane = Math.max(Number(altM) - Number(targetPlaneAltM), 0.5);

  const nx = (px - imgWidth / 2) / (imgWidth / 2);
  const ny = (imgHeight / 2 - py) / (imgHeight / 2);

  const tanH = Math.tan(((fovHDeg * Math.PI) / 180) / 2);
  const tanV = Math.tan(((fovVDeg * Math.PI) / 180) / 2);

  const rayRight = nx * tanH;
  const rayUpCam = ny * tanV;
  const rayFwdCam = 1.0;

  const pitchRad = (gimbalPitchDeg * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);

  const worldHorizFwd = rayFwdCam * cosP - rayUpCam * sinP;
  let worldVert = rayFwdCam * sinP + rayUpCam * cosP;
  if (worldVert >= -0.05) worldVert = -0.05;

  const t = heightAbovePlane / -worldVert;
  const localFwdM = worldHorizFwd * t;
  const localRightM = rayRight * t;

  const hdgRad = (capDeg * Math.PI) / 180;
  const sinH = Math.sin(hdgRad);
  const cosH = Math.cos(hdgRad);

  const dxEastM = localFwdM * sinH + localRightM * cosH;
  const dzNorthM = localFwdM * cosH - localRightM * sinH;

  const droneX = (droneLon - ORIGIN.lon) * PROJECTION.scaleX;
  const droneZ = (droneLat - ORIGIN.lat) * PROJECTION.scaleZ;

  return {
    lat: Number(((droneZ + dzNorthM) / PROJECTION.scaleZ + ORIGIN.lat).toFixed(6)),
    lon: Number(((droneX + dxEastM) / PROJECTION.scaleX + ORIGIN.lon).toFixed(6)),
  };
}
