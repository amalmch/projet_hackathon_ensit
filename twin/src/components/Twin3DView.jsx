import React, { useEffect, useRef, useState } from "react";
import {
  ArcRotateCamera, Color3, Color4, DefaultRenderingPipeline, DirectionalLight, DynamicTexture,
  Effect, Engine, HemisphericLight, ImageProcessingConfiguration, Matrix, MeshBuilder,
  ParticleSystem, PointLight, Quaternion, Scene, SceneLoader, ShaderMaterial, SpotLight, StandardMaterial, Texture,
  TransformNode, Vector2, Vector3, VertexData, VertexBuffer, Mesh,
} from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import { DRONE_CONFIG, LOOK_CONFIG, TERRAIN_CONFIG, alertRadiusMeters, gpsToScene, sceneToGps } from "../constants/geo.js";
import { Compass, Crosshair, Eye, Layers, Leaf, Play, Route, Square, Thermometer, Waves } from "lucide-react";

const { sin, cos, exp, hypot, min, max, atan2, PI } = Math;
const GCT_LL = [33.914, 10.124]; // Groupe chimique tunisien outfall (same point as the "Plantes GCT" preset)
let _gct;
const gct = () => _gct || (_gct = gpsToScene(GCT_LL[0], GCT_LL[1], 0));

/* ---------- Domain tables ---------- */
const SEV = { critique: [0.96, 0.22, 0.22], haute: [0.94, 0.27, 0.27], moyenne: [0.96, 0.62, 0.04], basse: [0.22, 0.74, 0.97] };
const KINDS = {
  plastic: { label: "Déchets plastiques", c: [0.98, 0.86, 0.2] },
  oil: { label: "Nappe d'hydrocarbures", c: [0.66, 0.35, 0.95] },
  algae: { label: "Efflorescence d'algues", c: [0.35, 0.95, 0.4] },
  plume: { label: "Panache phosphogypse", c: [0.75, 0.97, 0.92] },
  scar: { label: "Cicatrice de chalutage", c: [0.9, 0.55, 0.3] },
  ship: { label: "Navire détecté", c: [0.95, 0.95, 0.95] },
  other: { label: "Anomalie", c: [0.96, 0.62, 0.04] },
};
const kindOf = (a) => {
  const s = (a.type || "").toLowerCase();
  if (/plast|déchet|dechet|macro/.test(s)) return "plastic";
  if (/hydro|nappe|huile|p[ée]trol/.test(s)) return "oil";
  if (/algue|efflor|karenia/.test(s)) return "algae";
  if (/panache|phosphogyps|rejet|acide/.test(s)) return "plume";
  if (/chalut|cicatrice/.test(s)) return "scar";
  if (/navire|bateau/.test(s)) return "ship";
  return "other";
};
// Healthy = green, contaminated = beige, dead matte = darker beige-brown
const PLANT = {
  healthy: { c: [0.08, 0.8, 0.3], h: 26, n: 420 },
  infected: { c: [0.86, 0.76, 0.54], h: 19, n: 320 },
  dead_matte: { c: [0.6, 0.5, 0.34], h: 7, n: 220 },
  disinfected: { c: [0.14, 0.84, 0.86], h: 25, n: 400 },
};
const isContaminated = (st) => st === "infected" || st === "dead_matte";
const SPECIES = {
  posidonie: { label: "Posidonie", c: [0.05, 0.5, 0.22], h: 26, w: 0.12, bunch: 6, blades: 9, rho: 2.6 },
  cymodocee: { label: "Cymodocée", c: [0.52, 0.86, 0.3], h: 11, w: 0.05, bunch: 5, blades: 4, rho: 1.8 },
};
const TINT = { infected: [[0.86, 0.76, 0.54], 0.88], dead_matte: [[0.6, 0.5, 0.34], 0.92], disinfected: [[0.14, 0.84, 0.86], 0.35] };
const STATUS_FR = { healthy: "Sain", infected: "Contaminé", dead_matte: "Matte morte", disinfected: "Traité" };
// Colour of a site everywhere in the 3D view: green when healthy (species shade), beige when contaminated
const siteColor = (s) => (s.status === "healthy" ? SPECIES[s.species].c : PLANT[s.status]?.c || PLANT.infected.c);
const hash = (id) => { let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const frac = (v) => v - Math.floor(v);
// Uses site.species / site.species_conf from the backend (model output) when present, otherwise a deterministic simulation
const speciesOf = (s) => { const t = String(s.species || "").toLowerCase(); if (/cymo/.test(t)) return "cymodocee"; if (/posi/.test(t)) return "posidonie"; return hash(s.id) % 10 < 6 ? "posidonie" : "cymodocee"; };
const confOf = (s) => s.species_conf ?? 0.86 + (hash(s.id + "c") % 13) / 100;
const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;

/* ---------- Simulated sensor suite (overridden by telemetry.drone.sensors when the backend sends it) ---------- */
function sense(p, al, t) {
  const g = gct();
  const pl = exp(-hypot(p.x - g.x, p.z - g.z) / 1400);
  const near = { plastic: 0, oil: 0, algae: 0, plume: 0 };
  for (const a of al) {
    const k = exp(-hypot(p.x - a.x, p.z - a.z) / (a.r * 1.5 + 90));
    if (a.kind in near && k > near[a.kind]) near[a.kind] = k;
  }
  const plume = min(1, pl + near.plume);
  const depthF = 1 - min(0.35, max(0, -p.y) / 260);
  return {
    temp_c: 23.4 + 0.5 * sin(t * 0.15) + (8.6 * pl + 2.5 * near.algae + 1.5 * near.oil) * depthF,
    ph: 8.12 - 0.85 * plume - 0.2 * near.algae,
    turb: 1.1 + 36 * plume + 10 * near.algae,
    phos: 0.02 + 1.3 * plume + 0.4 * near.algae,
    hc: near.oil * 4.8,
    plast: near.plastic * 38,
  };
}
const tempLevel = (t) => (t >= 30 ? ["Critique", "#ef4444"] : t >= 28 ? ["Stress thermique", "#f97316"] : t >= 26 ? ["Attention", "#f59e0b"] : ["Tolérable", "#34d399"]);

/* ---------- Seagrass blade shader: thin-instanced, swaying, fogged ---------- */
Effect.ShadersStore.bladeVertexShader = `precision highp float;
attribute vec3 position; attribute vec2 uv; attribute vec4 instanceColor;
attribute vec4 world0; attribute vec4 world1; attribute vec4 world2; attribute vec4 world3;
uniform mat4 viewProjection; uniform mat4 view; uniform float time;
varying vec2 vUv; varying vec4 vCol; varying float vDist;
void main(){
  mat4 w = mat4(world0, world1, world2, world3);
  vec3 p = position; float k = uv.y * uv.y;
  vec4 o = w * vec4(0.,0.,0.,1.); float ph = o.x*0.05 + o.z*0.043;
  p.z += k*(0.42 + 0.12*sin(time*1.3+ph));
  vec4 wp = w * vec4(p,1.);
  vDist = length((view*wp).xyz); vUv = uv; vCol = instanceColor;
  gl_Position = viewProjection * wp;
}`;
Effect.ShadersStore.bladeFragmentShader = `precision highp float;
varying vec2 vUv; varying vec4 vCol; varying float vDist;
uniform vec3 fogColor; uniform float fogDensity;
void main(){
  vec3 c = vCol.rgb * (0.3 + 0.95*vUv.y) * (0.92 + 0.08*sin(vUv.y*40.0)) + vec3(0.04,0.1,0.05)*smoothstep(0.7,1.0,vUv.y);
  float f = clamp(1.0 - exp(-fogDensity*fogDensity*vDist*vDist), 0.0, 1.0);
  gl_FragColor = vec4(mix(c, fogColor, f), 1.0);
}`;

function makeBladeMesh(scene) {
  const N = 5, pos = [], uv = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const y = i / N, w = 0.5 * (1 - y * 0.8);
    pos.push(-w, y, 0, w, y, 0); uv.push(0, y, 1, y);
    if (i < N) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const m = new Mesh("blade", scene), vd = new VertexData();
  vd.positions = pos; vd.uvs = uv; vd.indices = idx; vd.applyToMesh(m);
  m.alwaysSelectAsActiveMesh = true;
  return m;
}

const dotTexture = (scene, soft = 1) => {
  const t = new DynamicTexture("dot", 64, scene, false), g = t.getContext().createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(soft * 0.5, "rgba(255,255,255,0.5)"); g.addColorStop(1, "rgba(255,255,255,0)");
  t.getContext().fillStyle = g; t.getContext().fillRect(0, 0, 64, 64); t.update(); t.hasAlpha = true;
  return t;
};

const noiseBump = (scene) => {
  const t = new DynamicTexture("bump", 256, scene, true), c = t.getContext();
  c.fillStyle = "rgb(128,128,255)"; c.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 260; i++) {
    const x = Math.random() * 256, y = Math.random() * 256, r = 14 + Math.random() * 30;
    for (const [ox, oy] of [[0, 0], [256, 0], [-256, 0], [0, 256], [0, -256]]) {
      const g = c.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      g.addColorStop(0, `rgba(${110 + Math.random() * 36},${110 + Math.random() * 36},255,0.35)`); g.addColorStop(1, "rgba(128,128,255,0)");
      c.fillStyle = g; c.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
    }
  }
  t.update(); t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
  return t;
};
const sandTexture = (scene) => {
  const t = new DynamicTexture("sand", 512, scene, true), c = t.getContext();
  c.fillStyle = "#dcd4bc"; c.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 5000; i++) { c.fillStyle = Math.random() < 0.5 ? "rgba(255,255,255,0.12)" : "rgba(90,80,60,0.10)"; c.fillRect(Math.random() * 512, Math.random() * 512, 1 + Math.random() * 2, 1 + Math.random() * 2); }
  c.lineWidth = 3;
  for (let y = 0; y < 512; y += 32) { c.strokeStyle = "rgba(255,255,255,0.10)"; c.beginPath(); for (let x = 0; x <= 512; x += 8) c.lineTo(x, y + Math.sin((x / 512) * Math.PI * 6 + y) * 6); c.stroke(); }
  t.update(); t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE; t.anisotropicFilteringLevel = 8;
  return t;
};
const smooth = (u) => u * u * (3 - 2 * u);
const ring = (cx, y, cz, r, n = 64) => Array.from({ length: n + 1 }, (_, i) => new Vector3(cx + cos((i / n) * PI * 2) * r, y, cz + sin((i / n) * PI * 2) * r));

/* Mission keyframes relative to the target (x,z in m; y absolute, or g = metres above the seabed) */
const MISSION = [
  { t: 0, x: -2400, y: 150, z: 1700, ph: "Approche aérienne" },
  { t: 10, x: -650, y: 85, z: 500, ph: "Surveillance aérienne" },
  { t: 16, x: -140, y: 25, z: 90, ph: "Descente vers la surface" },
  { t: 21, x: -70, y: -14, z: 40, ph: "Plongée" },
  { t: 26, x: -45, g: 25, z: 25, ph: "Inspection de l'herbier", sc: 1 },
  { t: 34, x: 70, g: 25, z: 55, sc: 1 },
  { t: 42, x: 60, g: 25, z: -60, sc: 1 },
  { t: 48, x: -20, g: 24, z: -20, ph: "Pollution détectée", sc: 1 },
  { t: 52, x: -20, g: 24, z: -20, ph: "Validation opérateur", val: 1 },
  { t: 57, x: -100, g: 22, z: -90, ph: "Épandage ciblé", sp: 1 },
  { t: 63, x: 100, g: 22, z: -90, sp: 1 },
  { t: 66, x: 100, g: 22, z: -40, sp: 1 },
  { t: 72, x: -100, g: 22, z: -40, sp: 1 },
  { t: 74, x: -100, g: 22, z: -40, ph: "Vérification" },
  { t: 84, x: 0, y: 80, z: 0, ph: "Retour" },
];
const RET = MISSION.length - 2;
// Depth used in underwater mode: real depth if the drone reports one, else ~12 m above the seabed, never above -3 m
const uwDepth = (seabed, altM) => (Number(altM) < 0 ? max(seabed + 3, Number(altM)) : max(seabed + 4, min(seabed + 12, -3)));

export default function Twin3DView({ telemetry, trail, alerts, posidoniaSites, missions, focusTarget, wsConnected }) {
  const canvasRef = useRef(null);
  const R = useRef({ uwMode: true, zoom: 1, al: [], sites: [], dets: [], seen: new Set(), mission: { on: false }, patrol: { on: false }, detected: new Map() }).current;
  const reticles = useRef([]);

  const [terrainReady, setTerrainReady] = useState(false);
  const [follow, setFollow] = useState(true);
  const [fps, setFps] = useState(60);
  const [uw, setUw] = useState(false);
  const [showMeadows, setShowMeadows] = useState(true);
  const [showScan, setShowScan] = useState(true);
  const [cover, setCover] = useState(null);
  const [geo, setGeo] = useState([]);
  const [uwMode, setUwMode] = useState(true);
  const [sensors, setSensors] = useState(null);
  const [dets, setDets] = useState([]);
  const [log, setLog] = useState([]);
  const [phase, setPhase] = useState("");
  const [missionOn, setMissionOn] = useState(false);
  const [awaiting, setAwaiting] = useState(false);
  const [nozzle, setNozzle] = useState("off");
  const [patrolOn, setPatrolOn] = useState(false);
  const [patrolInfo, setPatrolInfo] = useState(null);
  const [inv, setInv] = useState(null);
  const [localGeo, setLocalGeo] = useState(null);

  useEffect(() => { R.follow = follow; }, [follow]);
  useEffect(() => { R.tele = telemetry?.drone; }, [telemetry]);
  useEffect(() => { R.uwMode = uwMode; R.zone = null; }, [uwMode]);
  useEffect(() => { R.showScan = showScan;[R.markDisc, R.heatDisc].forEach((m) => m?.setEnabled(showScan)); }, [showScan]);

  /* ================= Scene ================= */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new Engine(canvas, true, { antialias: true, powerPreference: "high-performance", stencil: false });
    engine.setHardwareScalingLevel(window.devicePixelRatio > 1 ? 1 / Math.min(window.devicePixelRatio, 1.5) : 1);
    const scene = new Scene(engine);
    R.scene = scene; scene.skipPointerMovePicking = true;
    scene.fogMode = Scene.FOGMODE_EXP2;
    scene.shadowsEnabled = false;

    const camera = new ArcRotateCamera("cam", -PI / 3, 1.12, 540, new Vector3(0, 60, 0), scene);
    camera.attachControl(canvas, true);
    camera.minZ = 2; camera.maxZ = 60000; camera.wheelDeltaPercentage = 0.02;
    camera.upperBetaLimit = PI - 0.12; camera.lowerRadiusLimit = 40; camera.upperRadiusLimit = 26000;
    R.camera = camera;

    // Golden-hour light
    const hemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), scene);
    hemi.diffuse = new Color3(0.8, 0.9, 1); hemi.groundColor = new Color3(0.3, 0.45, 0.5);
    const sunDir = new Vector3(-0.7, -0.3, -0.55).normalize();
    const sun = new DirectionalLight("sun", sunDir, scene);
    sun.diffuse = new Color3(1, 0.76, 0.5);

    // Sky dome with a graded horizon + sun disc
    const skyTex = new DynamicTexture("skyTex", { width: 4, height: 512 }, scene, false);
    const sc = skyTex.getContext(), gr = sc.createLinearGradient(0, 0, 0, 512);
    [[0, "#04122a"], [0.3, "#0f3a63"], [0.43, "#4f86a8"], [0.485, "#f2b57c"], [0.5, "#ffe0b0"], [0.515, "#2a4a58"], [1, "#04141c"]].forEach(([o, c]) => gr.addColorStop(o, c));
    sc.fillStyle = gr; sc.fillRect(0, 0, 4, 512); skyTex.update();
    const sky = MeshBuilder.CreateSphere("sky", { diameter: 44000, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);
    const skyMat = new StandardMaterial("skyMat", scene);
    skyMat.disableLighting = true; skyMat.emissiveTexture = skyTex; skyMat.fogEnabled = false;
    sky.material = skyMat; sky.infiniteDistance = true;
    const sunDisc = MeshBuilder.CreateDisc("sunDisc", { radius: 900, tessellation: 32 }, scene);
    sunDisc.position = sunDir.scale(-19000); sunDisc.billboardMode = Mesh.BILLBOARDMODE_ALL;
    const sdm = new StandardMaterial("sdm", scene);
    sdm.disableLighting = true; sdm.emissiveColor = new Color3(3, 2.3, 1.5); sdm.fogEnabled = false;
    sunDisc.material = sdm;

    // Water: single cheap material, no reflection/refraction passes
    const water = MeshBuilder.CreateGround("water", { width: TERRAIN_CONFIG.width, height: TERRAIN_CONFIG.height, subdivisions: 1 }, scene);
    water.position.y = TERRAIN_CONFIG.seaLevelY; water.isPickable = false;
    const wm = new StandardMaterial("waterMat", scene);
    wm.diffuseColor = new Color3(0.1, 0.6, 0.7); wm.emissiveColor = new Color3(0.05, 0.32, 0.4); wm.specularColor = new Color3(1, 0.95, 0.85); wm.specularPower = 90;
    wm.alpha = 0.5; wm.backFaceCulling = false; wm.bumpTexture = noiseBump(scene); wm.bumpTexture.uScale = wm.bumpTexture.vScale = 160;
    water.material = wm; R.waterBump = wm.bumpTexture;

    // Seabed: heightmap low-passed (removes the diamond hatch), coloured by depth
    const tm = new StandardMaterial("seabedMat", scene);
    tm.specularColor = new Color3(0.03, 0.03, 0.03); tm.emissiveColor = new Color3(0.16, 0.2, 0.2); tm.diffuseTexture = sandTexture(scene); tm.diffuseTexture.uScale = tm.diffuseTexture.vScale = 300;
    const img = new Image();
    img.onload = () => {
      const c1 = document.createElement("canvas"), c2 = document.createElement("canvas");
      c1.width = c1.height = 64; c2.width = c2.height = 256;
      const x1 = c1.getContext("2d"), x2 = c2.getContext("2d");
      x1.imageSmoothingQuality = x2.imageSmoothingQuality = "high";
      x1.drawImage(img, 0, 0, 64, 64); x2.drawImage(c1, 0, 0, 256, 256);
      MeshBuilder.CreateGroundFromHeightMap("terrain", c2.toDataURL(), {
        width: TERRAIN_CONFIG.width, height: TERRAIN_CONFIG.height, subdivisions: min(TERRAIN_CONFIG.subdivisions, 256),
        minHeight: TERRAIN_CONFIG.minHeight, maxHeight: TERRAIN_CONFIG.maxHeight,
        onReady: (g) => {
          const P = g.getVerticesData(VertexBuffer.PositionKind), col = new Float32Array((P.length / 3) * 4);
          for (let i = 0; i < P.length / 3; i++) {
            const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
            const n = 0.5 + 0.5 * sin(x * 0.0021 + 1.3) * sin(z * 0.0017 + 0.4), n2 = 0.5 + 0.5 * sin(x * 0.0063) * cos(z * 0.0051);
            const dpt = max(0, min(1, -y / 120)), k = Math.pow(dpt, 0.9);
            let r = y > 0 ? 0.88 : 0.95 + (0.1 - 0.95) * k, gg = y > 0 ? 0.8 : 0.9 + (0.45 - 0.9) * k, b = y > 0 ? 0.6 : 0.74 + (0.5 - 0.74) * k;
            if (y <= 0 && dpt > 0.04 && dpt < 0.6) { const m = 0.35 * n2; r += (0.1 - r) * m; gg += (0.4 - gg) * m; b += (0.22 - b) * m; }
            const v = 0.88 + 0.24 * n; col.set([r * v, gg * v, b * v, 1], i * 4);
          }
          g.setVerticesData(VertexBuffer.ColorKind, col);
          g.material = tm; g.freezeWorldMatrix(); g.isPickable = false; R.terrain = g; setTerrainReady(true);
        },
      }, scene);
    };
    img.src = "/assets/heightmap.png";

    // Cinematic grade
    const pipe = new DefaultRenderingPipeline("pipe", true, scene, [camera]);
    pipe.samples = 4; pipe.bloomEnabled = true; pipe.bloomThreshold = 0.92; pipe.bloomWeight = 0.3; pipe.bloomKernel = 24; pipe.bloomScale = 0.5;
    const ip = pipe.imageProcessing;
    ip.toneMappingEnabled = true; ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = 1.4; ip.contrast = 1.04; ip.vignetteEnabled = true; ip.vignetteWeight = 1.1; ip.vignetteColor = new Color4(0, 0, 0, 0);

    // Seagrass material + mesh (thin instances)
    const bm = new ShaderMaterial("bladeMat", scene, { vertex: "blade", fragment: "blade" }, {
      attributes: ["position", "uv", "instanceColor", "world0", "world1", "world2", "world3"],
      uniforms: ["viewProjection", "view", "time", "fogColor", "fogDensity"],
    });
    bm.backFaceCulling = false;
    R.bladeMat = bm; R.blades = makeBladeMesh(scene); R.blades.material = bm; R.blades.isPickable = false;
    const shaftTex = new DynamicTexture("shaft", { width: 64, height: 256 }, scene, true), sx = shaftTex.getContext();
    for (let y = 0; y < 256; y++) { const g = sx.createLinearGradient(0, 0, 64, 0), a = (1 - y / 256) * 0.55; g.addColorStop(0, "rgba(255,255,255,0)"); g.addColorStop(0.5, `rgba(255,255,255,${a})`); g.addColorStop(1, "rgba(255,255,255,0)"); sx.fillStyle = g; sx.fillRect(0, y, 64, 1); }
    shaftTex.update(); shaftTex.hasAlpha = true;
    const shm = new StandardMaterial("shaftMat", scene);
    shm.diffuseTexture = shaftTex; shm.useAlphaFromDiffuseTexture = true; shm.disableLighting = true; shm.emissiveColor = new Color3(0.6, 0.95, 1);
    shm.alphaMode = Engine.ALPHA_ADD; shm.backFaceCulling = false; shm.fogEnabled = false; shm.alpha = 0.25;
    R.shafts = new TransformNode("shafts", scene);
    for (let i = 0; i < 8; i++) { const pl = MeshBuilder.CreatePlane("sh" + i, { width: 50 + (i % 4) * 25, height: 420 }, scene); pl.material = shm; pl.billboardMode = Mesh.BILLBOARDMODE_Y; pl.position.set(cos(i * 2.4) * (60 + i * 28), -200, sin(i * 2.4) * (60 + i * 28)); pl.parent = R.shafts; pl.isPickable = false; }
    R.shafts.setEnabled(false);
    R.pool = Array.from({ length: 8 }, (_, i) => {
      const tex = new DynamicTexture("lt" + i, { width: 512, height: 150 }, scene, true), pm = new StandardMaterial("pm" + i, scene);
      pm.disableLighting = true; pm.fogEnabled = false; pm.emissiveTexture = tex; pm.backFaceCulling = false;
      const pl = MeshBuilder.CreatePlane("ml" + i, { width: 150, height: 44 }, scene);
      pl.material = pm; pl.billboardMode = Mesh.BILLBOARDMODE_ALL; pl.isVisible = false; pl.isPickable = false;
      return { pl, tex, key: "" };
    });

    // Drone: user's GLB if it is a real model, otherwise a procedural quadcopter
    const root = new TransformNode("droneRoot", scene);
    root.scaling.setAll(DRONE_CONFIG.scale); root.position.set(0, 60, 0);
    R.wm = wm; R.drone = root; R.target = new Vector3(0, 60, 0); R.rotors = [];
    // Procedural underwater ROV: yellow hull, front glass dome with camera + LED ring, top handle,
    // ducted thrusters (2 horizontal, 2 vertical) with spinning propellers, skids and a front gripper.
    const buildProcedural = () => {
      const yellow = new StandardMaterial("rovYellow", scene);
      yellow.diffuseColor = new Color3(0.96, 0.72, 0.06); yellow.specularColor = new Color3(0.7, 0.62, 0.4); yellow.specularPower = 48; yellow.emissiveColor = new Color3(0.2, 0.14, 0.0);
      const ductMat = yellow.clone("rovDuct"); ductMat.backFaceCulling = false;
      const dark = new StandardMaterial("rovDark", scene); dark.diffuseColor = new Color3(0.08, 0.09, 0.1); dark.specularPower = 64; dark.emissiveColor = new Color3(0.03, 0.03, 0.035);
      const metal = new StandardMaterial("rovMetal", scene); metal.diffuseColor = new Color3(0.72, 0.74, 0.76); metal.specularColor = new Color3(1, 1, 1); metal.specularPower = 96; metal.emissiveColor = new Color3(0.12, 0.12, 0.13);
      const glass = new StandardMaterial("rovGlass", scene); glass.diffuseColor = new Color3(0.6, 0.75, 0.85); glass.specularColor = new Color3(1, 1, 1); glass.specularPower = 128; glass.alpha = 0.3; glass.backFaceCulling = false;
      const ledMat = new StandardMaterial("rovLed", scene); ledMat.disableLighting = true; ledMat.emissiveColor = new Color3(2.6, 2.6, 2.4);
      const part = (mesh, mat, x = 0, y = 0, z = 0, parent = root) => { mesh.material = mat; mesh.position.set(x, y, z); mesh.parent = parent; mesh.isPickable = false; return mesh; };

      // Hull
      const hull = part(MeshBuilder.CreateSphere("rovHull", { diameter: 1, segments: 24 }, scene), yellow);
      hull.scaling.set(0.78, 0.7, 1.05);
      const collar = part(MeshBuilder.CreateTorus("rovCollar", { diameter: 0.5, thickness: 0.07, tessellation: 32 }, scene), dark, 0, 0.04, 0.43);
      collar.rotation.x = PI / 2;
      // Camera dome + lens + LED ring
      const dome = part(MeshBuilder.CreateSphere("rovDome", { diameter: 0.5, segments: 20, slice: 0.5 }, scene), glass, 0, 0.04, 0.45);
      dome.rotation.x = PI / 2;
      const lens = part(MeshBuilder.CreateCylinder("rovLens", { height: 0.12, diameter: 0.16, tessellation: 20 }, scene), dark, 0, 0.04, 0.5);
      lens.rotation.x = PI / 2;
      const ledRing = part(MeshBuilder.CreateTorus("rovLedRing", { diameter: 0.17, thickness: 0.025, tessellation: 24 }, scene), ledMat, 0, 0.04, 0.565);
      ledRing.rotation.x = PI / 2;
      // Top carrying handle (arched tube)
      const handlePath = Array.from({ length: 17 }, (_, i) => { const a = (i / 16) * PI; return new Vector3(0, 0.22 + sin(a) * 0.32, cos(a) * 0.42); });
      part(MeshBuilder.CreateTube("rovHandle", { path: handlePath, radius: 0.028, tessellation: 10 }, scene), metal);

      // Ducted thruster: local +Z is the thrust axis
      const thruster = (name, x, y, z, vertical, r = 0.25, len = 0.32) => {
        const node = new TransformNode(name, scene); node.parent = root; node.position.set(x, y, z);
        if (vertical) node.rotation.x = PI / 2;
        const duct = part(MeshBuilder.CreateCylinder(name + "Duct", { height: len, diameter: r * 2, tessellation: 32, cap: Mesh.NO_CAP }, scene), ductMat, 0, 0, 0, node);
        duct.rotation.x = PI / 2;
        [-len / 2, len / 2].forEach((zz, k) => { const rim = part(MeshBuilder.CreateTorus(name + "Rim" + k, { diameter: r * 2, thickness: 0.045, tessellation: 32 }, scene), yellow, 0, 0, zz, node); rim.rotation.x = PI / 2; });
        part(MeshBuilder.CreateBox(name + "GuardH", { width: r * 2, height: 0.025, depth: 0.025 }, scene), yellow, 0, 0, len / 2, node);
        part(MeshBuilder.CreateBox(name + "GuardV", { width: 0.025, height: r * 2, depth: 0.025 }, scene), yellow, 0, 0, len / 2, node);
        const hub = part(MeshBuilder.CreateSphere(name + "Hub", { diameter: 0.13, segments: 12 }, scene), yellow, 0, 0, 0.02, node); hub.scaling.z = 1.8;
        const prop = new TransformNode(name + "Prop", scene); prop.parent = node;
        for (let b = 0; b < 3; b++) {
          const pivot = new TransformNode(name + "Piv" + b, scene); pivot.parent = prop; pivot.rotation.z = (b / 3) * PI * 2;
          const blade = part(MeshBuilder.CreateBox(name + "Blade" + b, { width: 0.08, height: r * 0.85, depth: 0.012 }, scene), dark, 0, r * 0.45, 0, pivot);
          blade.rotation.y = 0.55;
        }
        R.rotors.push(prop);
        return node;
      };
      // Side horizontal thrusters + lower vertical thrusters, with mounting struts
      thruster("thrL", -0.66, 0.08, -0.05, false); thruster("thrR", 0.66, 0.08, -0.05, false);
      thruster("thrVL", -0.46, -0.38, -0.32, true, 0.21, 0.26); thruster("thrVR", 0.46, -0.38, -0.32, true, 0.21, 0.26);
      [-1, 1].forEach((sx) => {
        part(MeshBuilder.CreateBox("strut" + sx, { width: 0.3, height: 0.07, depth: 0.1 }, scene), dark, sx * 0.43, 0.08, -0.05);
        part(MeshBuilder.CreateBox("strutV" + sx, { width: 0.18, height: 0.08, depth: 0.08 }, scene), dark, sx * 0.3, -0.3, -0.3);
        // Skid rails
        part(MeshBuilder.CreateBox("skid" + sx, { width: 0.07, height: 0.06, depth: 1.0 }, scene), dark, sx * 0.24, -0.46, 0.02);
        part(MeshBuilder.CreateBox("skidLeg" + sx, { width: 0.05, height: 0.16, depth: 0.05 }, scene), dark, sx * 0.24, -0.38, 0.3);
        part(MeshBuilder.CreateBox("skidLegB" + sx, { width: 0.05, height: 0.16, depth: 0.05 }, scene), dark, sx * 0.24, -0.38, -0.25);
        // Front work lights
        const lamp = part(MeshBuilder.CreateSphere("rovLamp" + sx, { diameter: 0.08, segments: 8 }, scene), ledMat, sx * 0.24, -0.16, 0.46);
        lamp.scaling.z = 0.5;
      });
      part(MeshBuilder.CreateBox("skidCross", { width: 0.55, height: 0.05, depth: 0.06 }, scene), dark, 0, -0.46, 0.4);
      // Front gripper (sampling arm)
      const arm = part(MeshBuilder.CreateCylinder("rovArm", { height: 0.36, diameter: 0.07, tessellation: 12 }, scene), metal, 0, -0.42, 0.42);
      arm.rotation.x = PI / 2.6;
      [-1, 1].forEach((sx) => {
        const claw = part(MeshBuilder.CreateBox("claw" + sx, { width: 0.05, height: 0.05, depth: 0.16 }, scene), yellow, sx * 0.05, -0.53, 0.62);
        claw.rotation.y = -sx * 0.25; R.claws = [...(R.claws || []), claw];
      });
    };
    SceneLoader.ImportMeshAsync("", "/models/", "drone.glb", scene)
      .then((r) => {
        const v = r.meshes.reduce((s, m) => s + (m.getTotalVertices?.() || 0), 0);
        if (v < 100) { r.meshes.forEach((m) => m.dispose()); buildProcedural(); return; }
        // Real model (e.g. a downloaded ROV .glb): normalise to ~1.6 units long, centre it, play its animations
        const top = r.meshes[0];
        const { min: mn, max: mx } = top.getHierarchyBoundingVectors(true);
        const size = mx.subtract(mn), k = 1.6 / Math.max(size.x, size.y, size.z, 1e-6);
        top.scaling.scaleInPlace(k);
        top.position.subtractInPlace(mn.add(mx).scale(0.5 * k));
        top.parent = root;
        r.animationGroups?.forEach((g) => g.start(true));
      })
      .catch(buildProcedural);

    const halo = MeshBuilder.CreateDisc("halo", { radius: 1, tessellation: 32 }, scene), hm = new StandardMaterial("hm", scene);
    hm.disableLighting = true; hm.fogEnabled = false; hm.emissiveColor = new Color3(0.3, 1, 0.9); hm.diffuseTexture = dotTexture(scene, 0.2);
    hm.useAlphaFromDiffuseTexture = true; hm.alpha = 0.8; halo.material = hm; halo.billboardMode = Mesh.BILLBOARDMODE_ALL; halo.renderingGroupId = 1; R.halo = halo;
    // Scan cone, headlamp, nozzle emitter
    const scanCone = MeshBuilder.CreateCylinder("scan", { height: 2.8, diameterTop: 0.25, diameterBottom: 2.4, tessellation: 24 }, scene);
    scanCone.position.set(0, -1.55, 0.2); scanCone.parent = root; scanCone.isVisible = false;
    const scm = new StandardMaterial("scm", scene); scm.emissiveColor = new Color3(0.08, 0.7, 0.6); scm.alpha = 0.2; scm.backFaceCulling = false; scm.disableLighting = true;
    scanCone.material = scm; R.scan = scanCone; R.scanMat = scm;
    const lamp = new SpotLight("lamp", new Vector3(0, -0.3, 0.3), new Vector3(0, -1, 0.15), 1.1, 2, scene);
    lamp.diffuse = new Color3(0.6, 0.95, 1); lamp.range = 500; lamp.intensity = 0; lamp.parent = root; R.lamp = lamp;
    const glow = new PointLight("glow", new Vector3(0, 0.6, 0), scene);
    glow.diffuse = new Color3(0.5, 0.95, 1); glow.range = 220; glow.intensity = 0; glow.parent = root; R.glow = glow;
    const nz = MeshBuilder.CreateBox("nozzle", { size: 0.05 }, scene); nz.parent = root; nz.position.set(0, -0.4, 0); nz.isVisible = false;

    // Particles
    const dot = dotTexture(scene);
    const mk = (name, cap, tex = dot) => { const p = new ParticleSystem(name, cap, scene); p.particleTexture = tex; p.blendMode = ParticleSystem.BLENDMODE_ADD; return p; };
    const spray = mk("spray", 900); spray.emitter = nz;
    Object.assign(spray, { minLifeTime: 0.7, maxLifeTime: 1.5, minSize: 3, maxSize: 9, minEmitPower: 25, maxEmitPower: 55, emitRate: 0, gravity: new Vector3(0, -8, 0) });
    spray.direction1 = new Vector3(-0.25, -1, -0.25); spray.direction2 = new Vector3(0.25, -1, 0.25);
    spray.color1 = new Color4(0.8, 0.45, 1, 0.9); spray.color2 = new Color4(0.3, 0.9, 1, 0.8); spray.colorDead = new Color4(0.4, 0.3, 1, 0);
    spray.start(); R.spray = spray;
    const snow = mk("snow", 700); snow.emitter = new Vector3();
    Object.assign(snow, { minLifeTime: 6, maxLifeTime: 11, minSize: 0.7, maxSize: 2, emitRate: 0, minEmitPower: 0.2, maxEmitPower: 1.5 });
    snow.createBoxEmitter(new Vector3(0.03, 0.06, 0.03), new Vector3(-0.03, 0.02, -0.03), new Vector3(-220, -90, -220), new Vector3(220, 90, 220));
    snow.color1 = new Color4(0.7, 0.95, 1, 0.35); snow.color2 = new Color4(0.5, 0.8, 0.9, 0.2); snow.colorDead = new Color4(0, 0, 0, 0);
    snow.start(); R.snow = snow;
    const splash = mk("splash", 400); splash.emitter = new Vector3(); R.splashPos = splash.emitter;
    Object.assign(splash, { minLifeTime: 0.8, maxLifeTime: 1.8, minSize: 4, maxSize: 14, emitRate: 0, manualEmitCount: 0, gravity: new Vector3(0, -45, 0), minEmitPower: 25, maxEmitPower: 60 });
    splash.direction1 = new Vector3(-0.6, 1, -0.6); splash.direction2 = new Vector3(0.6, 1.4, 0.6);
    splash.color1 = new Color4(1, 1, 1, 0.9); splash.color2 = new Color4(0.7, 0.9, 1, 0.8); splash.colorDead = new Color4(1, 1, 1, 0);
    splash.start(); R.splash = splash;
    // Thruster bubbles while the ROV is under water
    const bubbles = mk("bubbles", 500); bubbles.emitter = new Vector3(); R.bubblePos = bubbles.emitter;
    bubbles.createBoxEmitter(new Vector3(-0.15, 0.6, -0.15), new Vector3(0.15, 1, 0.15), new Vector3(-2, -0.5, -2), new Vector3(2, 0.5, 2));
    Object.assign(bubbles, { minLifeTime: 1.5, maxLifeTime: 3.5, minSize: 0.3, maxSize: 1.2, emitRate: 0, minEmitPower: 2, maxEmitPower: 5, gravity: new Vector3(0, 4, 0) });
    bubbles.color1 = new Color4(0.85, 0.97, 1, 0.55); bubbles.color2 = new Color4(0.7, 0.9, 1, 0.35); bubbles.colorDead = new Color4(1, 1, 1, 0);
    bubbles.start(); R.bubbles = bubbles;
    R.dot = dot;

    R.alertsGroup = new TransformNode("alerts", scene);
    R.missionsGroup = new TransformNode("missions", scene);
    R.pSystems = [];

    /* ---- Mission director ---- */
    const seabedAt = (x, z) => { const h = R.terrain?.getHeightAtCoordinates(x, z); return Number.isFinite(h) ? h : -40; };

    /* ---- Inventory patrol: the ROV swims from meadow to meadow, close to the seabed, until every site is scanned ---- */
    const PATROL_CRUISE = 16, PATROL_SCAN = 7, PATROL_DWELL = 1.6;
    const startPatrol = () => {
      if (R.mission.on) stopMission();
      let pending = R.sites.filter((s) => !R.detected.has(s.id));
      if (!pending.length) { R.detected.clear(); pending = R.sites.slice(); }
      // Nearest-neighbour tour starting from the drone
      const order = []; let cx = R.drone.position.x, cz = R.drone.position.z;
      while (pending.length) {
        let bi = 0, bd = Infinity;
        pending.forEach((s, i) => { const d = hypot(s.x - cx, s.z - cz); if (d < bd) { bd = d; bi = i; } });
        const s = pending.splice(bi, 1)[0]; order.push(s.id); cx = s.x; cz = s.z;
      }
      Object.assign(R.patrol, { on: true, order, idx: 0, dwell: 0, scan: false });
      setFollow(true); setPatrolOn(true); setPatrolInfo({ i: 0, n: order.length });
    };
    const stopPatrol = () => { R.patrol.on = false; R.patrol.scan = false; setPatrolOn(false); setPatrolInfo(null); };
    R.startPatrol = startPatrol; R.stopPatrol = stopPatrol;

    const stepPatrol = (dt) => {
      const P = R.patrol, dp = R.drone.position;
      let s = null;
      while (P.idx < P.order.length && !(s = R.sites.find((x) => x.id === P.order[P.idx]))) P.idx++;
      if (!s) { stopPatrol(); setPhase(""); return; }
      const dx = s.x - dp.x, dz = s.z - dp.z, dh = hypot(dx, dz);
      // Swim speed grows with distance so long coastal transits stay watchable
      const v = max(6, min(260, dh * 0.8));
      if (dh > 0.5) { const st = min(dh, v * dt); dp.x += (dx / dh) * st; dp.z += (dz / dh) * st; }
      const gHere = seabedAt(dp.x, dp.z);
      const cruiseY = max(gHere + 4, min(gHere + PATROL_CRUISE, -3));
      const wantY = dh < 40 ? max(s.y + 3, min(s.y + PATROL_SCAN, -2)) : cruiseY;
      dp.y += Math.sign(wantY - dp.y) * min(Math.abs(wantY - dp.y), max(8, Math.abs(wantY - dp.y) * 1.5) * dt);
      if (dh > 0.5) R.drone.rotation.y += ((atan2(dx, dz) - R.drone.rotation.y + PI * 3) % (PI * 2) - PI) * min(1, dt * 4);
      R.target.copyFrom(dp);
      P.scan = dh < 10;
      if (P.scan && Math.abs(wantY - dp.y) < 3) {
        P.dwell += dt;
        if (P.dwell >= PATROL_DWELL) {
          R.detected.set(s.id, { status: s.status, species: s.species });
          P.idx++; P.dwell = 0;
          setPatrolInfo({ i: P.idx, n: P.order.length });
          if (P.idx >= P.order.length) { stopPatrol(); setPhase("Inventaire terminé"); return; }
        }
      }
      const lbl = P.scan ? `Scan herbier #${s.id}` : dp.y > 0 ? "Plongée" : "Nage vers l'herbier suivant";
      setPhase((old) => (old === lbl ? old : lbl));
    };

    const startMission = () => {
      if (R.patrol.on) stopPatrol();
      const site = R.sites.find((s) => s.status === "infected") || R.sites[0];
      const T = site ? { x: site.x, z: site.z } : { x: gct().x, z: gct().z };
      const seabed = (x, z) => { const h = R.terrain?.getHeightAtCoordinates(x, z); return Number.isFinite(h) ? h : -40; };
      const ks = MISSION.map((k) => { const x = T.x + k.x, z = T.z + k.z; return { ...k, X: x, Z: z, Y: k.g != null ? seabed(x, z) + k.g : k.y }; });
      Object.assign(R.mission, { on: true, t: 0, ks, hold: false, validated: false, spray: false, last: null });
      if (R.uwMode) R.mission.t = 20.5;
      R.seen.clear(); setLog([]); setFollow(true); setMissionOn(true);
    };
    const stopMission = () => { R.mission.on = false; R.mission.spray = false; setMissionOn(false); setAwaiting(false); setPhase(""); };
    R.startMission = startMission; R.stopMission = stopMission;

    const stepMission = (dt) => {
      const m = R.mission;
      if (m.hold) return;
      m.t += dt;
      const ks = m.ks, end = ks[ks.length - 1].t;
      if (m.t >= end) return stopMission();
      let i = 0; while (i < ks.length - 2 && m.t >= ks[i + 1].t) i++;
      const a = ks[i], b = ks[i + 1], u = smooth((m.t - a.t) / (b.t - a.t));
      const p = new Vector3(a.X + (b.X - a.X) * u, a.Y + (b.Y - a.Y) * u, a.Z + (b.Z - a.Z) * u);
      const d = p.subtract(R.drone.position);
      if (hypot(d.x, d.z) > 0.05) R.drone.rotation.y += ((atan2(d.x, d.z) - R.drone.rotation.y + PI * 3) % (PI * 2) - PI) * 0.05;
      R.drone.position.copyFrom(p); R.target.copyFrom(p);
      const lbl = ks.slice(0, i + 1).reverse().find((k) => k.ph)?.ph;
      setPhase((old) => (old === lbl ? old : lbl));
      m.spray = !!a.sp && !!b.sp ? true : !!a.sp;
      m.scan = !!a.sc;
      if (b.val && !m.validated && m.t >= b.t - 0.05) { m.hold = true; setAwaiting(true); }
    };
    R.decide = (ok) => {
      const m = R.mission; m.validated = true; m.hold = false; setAwaiting(false);
      if (ok) { m.t += 0.1; } else { m.t = m.ks[RET].t; m.spray = false; }
    };

    /* ---- Render loop ---- */
    const V1 = new Vector3(), V2 = new Vector3(), Q1 = new Quaternion(), M1 = new Matrix();
    let frames = 0, lastTick = performance.now(), uwK = 0, prevY = 60, senseAcc = 0, clock = 0, pitch = 0, roll = 0, prevYaw = 0;
    const prevPos = new Vector3(0, 60, 0);
    const aeroFog = new Color3(0.62, 0.74, 0.82), uwFog = new Color3(0.08, 0.5, 0.62), tmpFog = new Color3();
    engine.runRenderLoop(() => {
      const dt = min(engine.getDeltaTime() / 1000, 0.05), t = performance.now() / 1000;
      clock += dt; senseAcc += dt;
      if (R.mission.on) stepMission(dt);
      else if (R.patrol.on) stepPatrol(dt);
      else R.drone.position = Vector3.Lerp(R.drone.position, R.target, 0.14);
      const dp = R.drone.position;
      R.waterBump.uOffset = t * 0.004; R.waterBump.vOffset = t * 0.003;
      R.halo.position.copyFrom(dp); R.halo.scaling.setAll(max(6, Vector3.Distance(camera.position, dp) * 0.03));

      // Swimming motion: propellers spin with speed, nose dips when moving forward, banks in turns, gentle sway at rest
      const vx = (dp.x - prevPos.x) / max(dt, 1e-3), vy = (dp.y - prevPos.y) / max(dt, 1e-3), vz = (dp.z - prevPos.z) / max(dt, 1e-3);
      prevPos.copyFrom(dp);
      const yaw = R.drone.rotation.y, fwd = vx * sin(yaw) + vz * cos(yaw), speed = hypot(vx, vz);
      const yawRate = (((yaw - prevYaw + PI * 3) % (PI * 2)) - PI) / max(dt, 1e-3); prevYaw = yaw;
      const under = dp.y < 0;
      pitch += (max(-0.3, min(0.3, fwd * 0.01 - vy * 0.004)) - pitch) * min(1, dt * 3);
      roll += (max(-0.35, min(0.35, -yawRate * 0.25)) - roll) * min(1, dt * 3);
      R.drone.rotation.x = pitch + (under ? sin(t * 0.9) * 0.03 : 0);
      R.drone.rotation.z = roll + (under ? sin(t * 0.7 + 1) * 0.04 : 0);
      const spin = (0.25 + min(1.6, speed * 0.02 + Math.abs(vy) * 0.03)) * dt * 30;
      R.rotors.forEach((r, i) => (r.rotation.z += (i % 2 ? 1 : -1) * spin));
      if (R.claws) { const o = R.patrol.scan || R.mission.scan ? 0.25 + 0.2 * sin(t * 3) : 0.25; R.claws.forEach((c, i) => (c.rotation.y = (i ? -1 : 1) * o)); }
      R.bubblePos.copyFrom(dp); R.bubbles.emitRate = under ? 18 + min(160, speed * 2) : 0;
      if (prevY > 0 && dp.y <= 0 || prevY <= 0 && dp.y > 0) { R.splashPos.set(dp.x, 0.5, dp.z); R.splash.manualEmitCount = 160; }
      prevY = dp.y;

      // Camera
      const m = R.mission, auto = m.on || R.patrol.on;
      if (R.follow) {
        camera.target = Vector3.Lerp(camera.target, dp, 0.12);
        const wantR = (under ? 120 : (auto ? 260 : 300)) * (R.zoom || 1), wantB = under ? 1.42 : 1.12;
        if (auto) { camera.alpha += dt * 0.07; camera.radius += (wantR - camera.radius) * 0.012; camera.beta += (wantB - camera.beta) * 0.012; }
        else if ((under ? "u" : "a") !== R.zone) { R.zone = under ? "u" : "a"; camera.radius = wantR; camera.beta = wantB; }
      }

      if (R.follow && dp.y < -2) {
        const minB = Math.acos(max(-1, min(1, (-4 - dp.y) / camera.radius)));
        if (camera.beta < minB) camera.beta += (minB - camera.beta) * 0.1;
      }
      R.wm.alpha += ((dp.y < 0 && camera.position.y > -1.5 ? 0.1 : 0.5) - R.wm.alpha) * 0.1;
      // Atmosphere: ease between air and water
      const camUw = camera.position.y < -1.5;
      uwK += ((camUw ? 1 : 0) - uwK) * min(1, dt * 3);
      scene.fogDensity = LOOK_CONFIG.fogDensity + (0.0011 - LOOK_CONFIG.fogDensity) * uwK;
      Color3.LerpToRef(aeroFog, uwFog, uwK, tmpFog); scene.fogColor = tmpFog; scene.clearColor.set(tmpFog.r, tmpFog.g, tmpFog.b, 1);
      sun.intensity = 1.6 - 0.8 * uwK; hemi.intensity = 1.3 - 0.3 * uwK;
      ip.vignetteWeight = 1.1 + uwK * 0.6;
      bm.setFloat("time", t); bm.setFloat("fogDensity", scene.fogDensity); bm.setColor3("fogColor", tmpFog);
      if (camUw !== R.uw) { R.uw = camUw; setUw(camUw); snow.emitRate = camUw ? 300 : 0; R.shafts.setEnabled(camUw); }
      if (camUw) { snow.emitter.copyFrom(camera.position); R.shafts.position.x += (dp.x - R.shafts.position.x) * 0.02; R.shafts.position.z += (dp.z - R.shafts.position.z) * 0.02; }

      // Floating plastic + fish schools (matrices refreshed every other frame)
      if (frames % 2 === 0) {
        if (R.deb?.mesh) {
          R.deb.items.forEach((o, i) => {
            V1.set(o.s * 2.2, o.s * 0.25, o.s * 1.4); Quaternion.FromEulerAnglesToRef(sin(t + o.ph) * 0.3, o.ph + t * 0.1, cos(t * 0.8 + o.ph) * 0.3, Q1); V2.set(o.x, 0.8 + sin(t * 1.3 + o.ph) * 0.5, o.z);
            Matrix.ComposeToRef(V1, Q1, V2, M1); R.deb.mesh.thinInstanceSetMatrixAt(i, M1, false);
          });
          R.deb.mesh.thinInstanceBufferUpdated("matrix");
        }
        if (R.fish && (camUw || dp.y < 0)) {
          R.fish.items.forEach((f, i) => {
            const th = f.a + f.sp * t;
            V2.set(f.cx + cos(th) * f.r, f.cy + sin(t * 0.9 + f.ph) * 3, f.cz + sin(th) * f.r);
            Quaternion.FromEulerAnglesToRef(0, -th - PI / 2, sin(t * 6 + f.ph) * 0.15, Q1); V1.set(f.len, f.len * 0.32, f.len * 0.18);
            Matrix.ComposeToRef(V1, Q1, V2, M1); R.fish.mesh.thinInstanceSetMatrixAt(i, M1, false);
          });
          R.fish.mesh.thinInstanceBufferUpdated("matrix");
        }
      }

      // Sensors + AI detections (5 Hz)
      if (senseAcc > 0.3) {
        senseAcc = 0;
        const sim = sense(dp, R.al, t), tel = R.tele?.sensors;
        setSensors(tel ? { ...sim, ...tel } : sim);
        const spraying = m.on ? m.spray : R.patrol.on ? false : !!R.tele?.spraying;
        // Detection inventory: any meadow the ROV passes over (under water) is recorded with its status
        if (dp.y < 8) R.sites.forEach((s) => { if (!R.detected.has(s.id) && hypot(dp.x - s.x, dp.z - s.z) < s.r + 40 && Math.abs(dp.y - s.y) < 60) R.detected.set(s.id, { status: s.status, species: s.species }); });
        let dH = 0, dC = 0, nH = 0, nC = 0, nD = 0;
        R.sites.forEach((s) => { const c = isContaminated(s.status), d = R.detected.has(s.id); if (c) nC++; else if (s.status === "healthy") nH++; if (d) { nD++; if (c) dC++; else if (s.status === "healthy") dH++; } });
        const ik = `${R.sites.length}|${nD}|${dH}|${dC}|${nH}|${nC}`;
        if (ik !== R.ik) { R.ik = ik; setInv({ n: R.sites.length, det: nD, dH, dC, nH, nC }); R.buildPillars?.(); }
        { const g = sceneToGps(dp.x, dp.y, dp.z); setLocalGeo({ lat: g.lat, lon: g.lon, alt: dp.y }); }
        const insideHealthy = R.sites.some((s) => s.status === "healthy" && hypot(dp.x - s.x, dp.z - s.z) < s.r + 12);
        const open = spraying && !insideHealthy, ns = open ? "open" : spraying ? "blocked" : "off";
        if (ns !== R.ns) { R.ns = ns; setNozzle(ns); }
        spray.emitRate = open ? 500 : 0;
        const inspect = dp.y < 8 && !open;
        scanCone.isVisible = inspect; lamp.intensity = dp.y < 8 ? 3 : 0; R.glow.intensity = dp.y < 8 ? 2.2 : 0;
        const nearAll = R.sites.map((s) => ({ s, d: hypot(dp.x - s.x, dp.z - s.z) })).filter((o) => o.d < 650).sort((a, b) => a.d - b.d), near = R.showScan === false ? [] : nearAll.slice(0, 8);
        R.pool.forEach((pp, i) => {
          const o = near[i]; if (!o) { pp.pl.isVisible = false; return; }
          const s = o.s, key = s.id + s.status + s.species + s.T.toFixed(1);
          pp.pl.position.set(s.x, s.y + 60, s.z); pp.pl.isVisible = true;
          if (key !== pp.key) {
            pp.key = key; const c = pp.tex.getContext(), sp = SPECIES[s.species], sc = siteColor(s);
            c.fillStyle = "rgba(5,16,22,0.88)"; c.fillRect(0, 0, 512, 150); c.strokeStyle = css(sc); c.lineWidth = 5; c.strokeRect(3, 3, 506, 144);
            c.fillStyle = css(sp.c.map((v) => min(1, v * 1.3 + 0.15))); c.font = "bold 44px sans-serif"; c.fillText(`${sp.label} · ${Math.round(s.conf * 100)} %`, 18, 52);
            c.fillStyle = tempLevel(s.T)[1]; c.font = "bold 36px sans-serif"; c.fillText(`${STATUS_FR[s.status] || s.status} · ${s.T.toFixed(1)} °C`, 18, 96);
            c.fillStyle = "#7dd3fc"; c.font = "30px monospace"; c.fillText(`${s.lat.toFixed(5)}°N ${s.lon.toFixed(5)}°E ${s.depth != null ? "-" + Math.abs(s.depth) + " m" : ""}`, 18, 134); pp.tex.update();
          }
        });
        let cp = 0, cc = 0;
        R.sites.forEach((s) => { if (hypot(dp.x - s.x, dp.z - s.z) < 450) { if (s.species === "posidonie") cp += s.r * s.r; else cc += s.r * s.r; } });
        const ck = Math.round(cp) + "|" + Math.round(cc);
        if (ck !== R.ck) { R.ck = ck; setCover(cp + cc ? { p: cp / (cp + cc), c: cc / (cp + cc) } : null); }
        if (R.build && R.focus && clock - (R.lastB || 0) > 2 && hypot(dp.x - R.focus.x, dp.z - R.focus.z) > 300) { R.lastB = clock; R.build(); }
        const gk = nearAll.slice(0, 3).map((o) => o.s.id).join("|") + Math.round(clock);
        if (gk !== R.gk) { R.gk = gk; setGeo(nearAll.slice(0, 3).map(({ s, d }) => ({ id: s.id, lat: s.lat, lon: s.lon, depth: s.depth, species: s.species, status: s.status, d }))); }
        const found = [];
        const consider = (id, label, c, x, y, z, r, sev) => {
          const d = hypot(dp.x - x, dp.y - y, dp.z - z);
          if (d < 450 + r && dp.y < 130) found.push({ id, label, c, pos: new Vector3(x, y, z), d, sev });
        };
        R.al.forEach((a) => consider(a.id, KINDS[a.kind].label, KINDS[a.kind].c, a.x, a.y, a.z, a.r, a.sev));
        R.sites.forEach((s) => consider("S" + s.id, `${SPECIES[s.species].label} ${Math.round(s.conf * 100)} % · ${STATUS_FR[s.status] || s.status}`, siteColor(s), s.x, s.y, s.z, s.r));
        const T = tel?.temp_c ?? sim.temp_c;
        if (T >= 28 && dp.y < 8) found.push({ id: "HEAT", label: `Stress thermique ${T.toFixed(1)} °C`, c: [1, 0.45, 0.15], pos: dp.clone().add(new Vector3(0, -30, 0)), d: 0 });
        found.sort((a, b) => a.d - b.d); R.dets = found.slice(0, 5);
        const key = R.dets.map((d) => d.id).join("|");
        if (key !== R.detKey) { R.detKey = key; setDets(R.dets.map(({ id, label, c, d }) => ({ id, label, c, d }))); }
        const fresh = R.dets.filter((d) => !R.seen.has(d.id));
        if (fresh.length) { fresh.forEach((d) => R.seen.add(d.id)); setLog((l) => [...fresh.map((d) => ({ id: d.id + clock, msg: d.label, c: d.c })), ...l].slice(0, 6)); }
      }

      // Coast-wide beacons: visible when the camera is pulled back so every meadow of the gulf can be seen at once
      if (R.pillars) R.pillars.setEnabled(R.showScan !== false && camera.radius > 1100);
      R.pool.forEach((pp) => { if (pp.pl.isVisible) pp.pl.scaling.setAll(max(0.35, min(3, Vector3.Distance(camera.position, pp.pl.position) / 420))); });
      // Reticles follow detections on screen
      const W = engine.getRenderWidth(), H = engine.getRenderHeight(), vp = camera.viewport.toGlobal(W, H), tm2 = scene.getTransformMatrix();
      reticles.current.forEach((el, i) => {
        const d = R.dets[i]; if (!el) return;
        if (!d) { el.style.opacity = 0; return; }
        const s = Vector3.Project(d.pos, Matrix.IdentityReadOnly, tm2, vp);
        const ok = s.z > 0 && s.z < 1 && s.x > 0 && s.x < W && s.y > 0 && s.y < H;
        el.style.opacity = ok ? 1 : 0;
        if (ok) el.style.transform = `translate(${(s.x * canvas.clientWidth) / W}px,${(s.y * canvas.clientHeight) / H}px)`;
      });

      scene.render();
      frames++;
      const now = performance.now();
      if (now - lastTick >= 1000) { const f = Math.round((frames * 1000) / (now - lastTick)); setFps(f); const lv = engine.getHardwareScalingLevel(); if (f < 22 && lv < 1.4) engine.setHardwareScalingLevel(lv + 0.1); else if (f > 50 && lv > 1) engine.setHardwareScalingLevel(max(1, lv - 0.1)); frames = 0; lastTick = now; }
    });

    const onResize = () => engine.resize();
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); pipe.dispose(); scene.dispose(); engine.dispose(); };
  }, []);

  /* ================= Backend telemetry -> drone (ignored while the local mission is running) ================= */
  useEffect(() => {
    const d = telemetry?.drone;
    if (!R.scene || !d || R.mission.on || R.patrol.on) return;
    const pos = gpsToScene(d.lat, d.lon, d.alt_m);
    let y = pos.y;
    const gy = R.terrain?.getHeightAtCoordinates(pos.x, pos.z);
    // Underwater mode: always below the surface, swimming a few metres above the meadows
    if (R.uwMode) y = uwDepth(Number.isFinite(gy) ? gy : -40, d.alt_m); else if (Number.isFinite(gy)) y = max(y, gy + 22);
    R.target.set(pos.x, y, pos.z);
    R.drone.rotation.y = (d.cap_deg * PI) / 180;
  }, [telemetry, terrainReady, uwMode]);

  /* Trail */
  useEffect(() => {
    const scene = R.scene;
    if (!scene || trail.length < 2) return;
    const pts = trail.slice(-DRONE_CONFIG.trailMaxPoints).map((p) => {
      const s = gpsToScene(p.lat, p.lon, p.alt_m), g = R.terrain?.getHeightAtCoordinates(s.x, s.z);
      return new Vector3(s.x, Number.isFinite(g) ? (R.uwMode ? uwDepth(g, p.alt_m) : max(s.y, g + 22)) : s.y, s.z);
    });
    R.trail?.dispose();
    R.trail = MeshBuilder.CreateLines("trail", { points: pts }, scene);
    R.trail.color = new Color3(0.22, 0.88, 0.72);
  }, [trail, uwMode]);

  /* ================= Alerts: one visual per pollution type ================= */
  useEffect(() => {
    const scene = R.scene, g = R.alertsGroup;
    if (!scene || !g) return;
    g.getChildMeshes().forEach((m) => m.dispose());
    R.pSystems.forEach((p) => p.dispose()); R.pSystems = [];
    R.deb?.mesh.dispose(); R.deb = null;
    const mats = {}, mat = (k, c, a, em = 0.7) => (mats[k] ||= Object.assign(new StandardMaterial("am" + k, scene), { diffuseColor: new Color3(...c), emissiveColor: new Color3(...c).scale(em), alpha: a, backFaceCulling: false }));
    const items = [];
    R.al = alerts.slice(0, 40).map((a) => {
      const kind = kindOf(a), p = gpsToScene(a.lat, a.lon, 0), r = max(alertRadiusMeters(a.surf), 25), c = KINDS[kind].c;
      const gy = R.terrain?.getHeightAtCoordinates(p.x, p.z), y = Number.isFinite(gy) ? gy : -30;
      const sev = SEV[a.sev?.toLowerCase()] || SEV.moyenne;
      const beacon = MeshBuilder.CreateCylinder("ab", { height: 140, diameterTop: 8, diameterBottom: 22, tessellation: 16 }, scene);
      beacon.position.set(p.x, 70, p.z); beacon.material = mat("s" + sev, sev, 0.7); beacon.parent = g;
      const rg = MeshBuilder.CreateLines("ar", { points: ring(p.x, 3, p.z, r, 56) }, scene); rg.color = new Color3(...c); rg.parent = g;
      if (kind === "oil" || kind === "algae") {
        const d = MeshBuilder.CreateDisc("pd", { radius: r, tessellation: 48 }, scene);
        d.rotation.x = PI / 2; d.position.set(p.x, kind === "oil" ? 0.7 : -1.5, p.z); d.material = mat(kind, c, kind === "oil" ? 0.55 : 0.35, 0.8); d.parent = g;
      }
      if ((kind === "algae" || kind === "plume") && R.pSystems.length < 6) {
        const ps = new ParticleSystem("pl", 300, scene);
        ps.particleTexture = R.dot; ps.emitter = new Vector3(p.x, -2, p.z);
        ps.createBoxEmitter(new Vector3(0.1, -0.05, 0.1), new Vector3(-0.1, -0.2, -0.1), new Vector3(-r, -6, -r), new Vector3(r, 6, r));
        Object.assign(ps, { minLifeTime: 6, maxLifeTime: 11, minSize: 30, maxSize: 90, emitRate: 30, minEmitPower: 1, maxEmitPower: 4 });
        ps.color1 = new Color4(c[0], c[1], c[2], 0.22); ps.color2 = new Color4(c[0] * 0.7, c[1], c[2] * 0.8, 0.12); ps.colorDead = new Color4(0, 0, 0, 0);
        ps.blendMode = ParticleSystem.BLENDMODE_STANDARD; ps.start(); R.pSystems.push(ps);
      }
      if (kind === "scar") {
        const s = MeshBuilder.CreateBox("sc", { width: r * 2.4, height: 0.6, depth: 7 }, scene);
        s.position.set(p.x, y + 0.5, p.z); s.rotation.y = 0.5; s.material = mat("scar", [0.15, 0.1, 0.07], 1, 0.2); s.parent = g;
      }
      if (kind === "plastic") for (let i = 0; i < 45; i++) { const q = (i * 2.399) % (PI * 2), rr = r * Math.sqrt((i + 1) / 45); items.push({ x: p.x + cos(q) * rr, z: p.z + sin(q) * rr, s: 1.5 + (i % 5) * 0.5, ph: i * 1.7 }); }
      return { id: a.id, kind, x: p.x, y: kind === "scar" ? y : 0, z: p.z, r, sev: a.sev };
    });
    if (items.length) {
      items.length = min(items.length, 400);
      const dm = MeshBuilder.CreateBox("debris", { size: 1 }, scene);
      dm.material = mat("deb", [0.95, 0.9, 0.7], 1, 0.6); dm.alwaysSelectAsActiveMesh = true;
      dm.thinInstanceSetBuffer("matrix", new Float32Array(items.length * 16), 16, false);
      R.deb = { mesh: dm, items };
    }
  }, [alerts, terrainReady]);

  /* ================= Meadows streamed around the drone, rocks, fish, analysis markers ================= */
  useEffect(() => {
    const scene = R.scene;
    if (!scene || !R.blades) return;
    const sites = posidoniaSites.map((s) => {
      const p = gpsToScene(s.lat, s.lon, 0), gy = R.terrain?.getHeightAtCoordinates(p.x, p.z);
      return { id: s.id, lat: s.lat, lon: s.lon, depth: s.depth_m, status: s.status, species: speciesOf(s), conf: confOf(s), x: p.x, z: p.z, y: Number.isFinite(gy) ? gy : -Math.abs(s.depth_m || 6) * 10, r: max(alertRadiusMeters(s.surf_ha || 1), 35) };
    });
    sites.forEach((s) => (s.T = sense(s, R.al, 0).temp_c));
    R.sites = sites;
    const M = new Matrix(), Q = new Quaternion(), V1 = new Vector3(), V2 = new Vector3();

    const build = () => {
      const f = R.drone.position;
      R.focus = f.clone();
      const near = sites.map((s) => ({ s, d: hypot(f.x - s.x, f.z - s.z) })).filter((o) => o.d < 900).sort((a, b) => a.d - b.d).slice(0, 140).map((o) => o.s);

      // Leaves: Posidonia = long, wide, dense dark bunches; Cymodocea = short, thin, sparse light-green shoots
      const nb = (s) => max(8, min(18, Math.round(s.r / SPECIES[s.species].bunch)));
      const total = showMeadows ? near.reduce((n, s) => n + nb(s) * SPECIES[s.species].blades, 0) : 0;
      R.blades.isVisible = total > 0;
      if (total) {
        const mats = new Float32Array(total * 16), cols = new Float32Array(total * 4);
        let k = 0;
        near.forEach((s) => {
          const sp = SPECIES[s.species], tint = TINT[s.status], heat = max(0, min(1, (s.T - 28) / 4)), hs = hash(s.id);
          for (let i = 0, n = nb(s); i < n; i++) {
            const ca = i * 2.39996 + (hs % 7), cr = s.r * 0.9 * Math.sqrt(frac(i * 0.618 + hs * 0.001)), cx = s.x + cos(ca) * cr, cz = s.z + sin(ca) * cr;
            for (let b = 0; b < sp.blades; b++, k++) {
              const phi = (b / sp.blades) * PI * 2 + i, rho = sp.rho * (0.4 + 0.6 * frac(b * 0.37 + i * 0.11)), h = sp.h * (0.65 + 0.5 * frac(b * 0.71 + i * 0.37));
              V1.set(h * sp.w, h, h); Quaternion.FromEulerAnglesToRef(0.12 + 0.25 * frac(b * 0.53 + i), PI / 2 - phi, 0, Q);
              V2.set(cx + cos(phi) * rho, s.y, cz + sin(phi) * rho); Matrix.ComposeToRef(V1, Q, V2, M); M.copyToArray(mats, k * 16);
              let c = sp.c.slice();
              if (tint) c = c.map((x, j) => x + (tint[0][j] - x) * tint[1]);
              // Heat stress is shown by the orange temperature patch, not by recolouring leaves, so green always means healthy
              if (heat && s.status !== "healthy") c = c.map((x, j) => x * (1 - 0.15 * heat));
              const v = 0.82 + 0.3 * frac(b * 0.29 + i * 0.57);
              cols.set([c[0] * v, c[1] * v, c[2] * v, 1], k * 4);
            }
          }
        });
        R.blades.thinInstanceSetBuffer("matrix", mats, 16, true);
        R.blades.thinInstanceSetBuffer("instanceColor", cols, 4, true);
        R.blades.thinInstanceRefreshBoundingInfo(false);
      }

      // Analysis markers for every site (2 draw calls): species/status disc + temperature patch
      const disc = (name, a) => {
        let m = R[name];
        if (!m) {
          m = R[name] = MeshBuilder.CreateDisc(name, { radius: 1, tessellation: 40 }, scene);
          const mt = new StandardMaterial(name + "M", scene);
          mt.disableLighting = true; mt.diffuseColor = new Color3(1, 1, 1); mt.emissiveColor = new Color3(0, 0, 0); mt.alpha = a; mt.backFaceCulling = false;
          m.material = mt; m.alwaysSelectAsActiveMesh = true; m.isPickable = false; m.setEnabled(R.showScan !== false);
        }
        return m;
      };
      const fill = (mesh, list, rad, y, colorOf) => {
        mesh.isVisible = list.length > 0; if (!list.length) return;
        const ms = new Float32Array(list.length * 16), cs = new Float32Array(list.length * 4);
        list.forEach((s, i) => { V1.setAll(s.r * rad); Quaternion.FromEulerAnglesToRef(PI / 2, 0, 0, Q); V2.set(s.x, s.y + y, s.z); Matrix.ComposeToRef(V1, Q, V2, M); M.copyToArray(ms, i * 16); cs.set([...colorOf(s), 1], i * 4); });
        mesh.thinInstanceSetBuffer("matrix", ms, 16, true); mesh.thinInstanceSetBuffer("instanceColor", cs, 4, true); mesh.thinInstanceRefreshBoundingInfo(false);
      };
      fill(disc("markDisc", 0.4), sites, 1, 1, siteColor);
      fill(disc("heatDisc", 0.26), sites.filter((s) => s.T >= 26), 2.2, 0.6, (s) => Color3.FromHexString(tempLevel(s.T)[1]).asArray());

      // Rocks around the nearest meadows
      R.rocks?.dispose(); R.rocks = null;
      const ri = [];
      near.slice(0, 60).forEach((s) => { for (let i = 0; i < 6; i++) { const a = hash(s.id) + i * 1.9, rr = s.r * (1.1 + 1.4 * frac(i * 0.37 + hash(s.id) * 0.01)); ri.push([s.x + cos(a) * rr, s.z + sin(a) * rr, 3 + 9 * frac(i * 0.61 + hash(s.id) * 0.003)]); } });
      if (ri.length) {
        const rm = MeshBuilder.CreateIcoSphere("rocks", { radius: 0.5, subdivisions: 2 }, scene), mt = new StandardMaterial("rockMat", scene);
        mt.diffuseColor = new Color3(1, 1, 1); mt.specularColor = new Color3(0.05, 0.05, 0.05); mt.emissiveColor = new Color3(0.12, 0.12, 0.12);
        rm.material = mt; rm.alwaysSelectAsActiveMesh = true; rm.isPickable = false;
        const rms = new Float32Array(ri.length * 16), rcs = new Float32Array(ri.length * 4);
        ri.forEach(([x, z, sz], i) => {
          const g = R.terrain?.getHeightAtCoordinates(x, z); V1.set(sz * 1.5, sz * 0.8, sz * 1.2); Quaternion.FromEulerAnglesToRef(0, x, 0, Q);
          V2.set(x, (Number.isFinite(g) ? g : -30) + sz * 0.15, z); Matrix.ComposeToRef(V1, Q, V2, M); M.copyToArray(rms, i * 16);
          const v = 0.45 + 0.3 * frac(x * 0.013); rcs.set([v, v * 0.95, v * 0.85, 1], i * 4);
        });
        rm.thinInstanceSetBuffer("matrix", rms, 16, true); rm.thinInstanceSetBuffer("instanceColor", rcs, 4, true); rm.thinInstanceRefreshBoundingInfo(false); R.rocks = rm;
      }

      // Fish schools over the nearest meadows
      R.fish?.mesh.dispose(); R.fish = null;
      const fi = [];
      near.filter((s) => s.status !== "dead_matte").slice(0, 5).forEach((s, si) => { for (let i = 0; i < 26; i++) fi.push({ cx: s.x, cz: s.z, cy: s.y + 14 + (i % 5) * 4, r: s.r * 0.6 + (i % 7) * 4, a: i * 0.7 + si, sp: 0.18 + (i % 4) * 0.015, ph: i, len: 6 + (i % 3) }); });
      if (fi.length) {
        const fm = MeshBuilder.CreateSphere("fish", { diameter: 1, segments: 6 }, scene), mt = new StandardMaterial("fishMat", scene);
        mt.diffuseColor = new Color3(1, 1, 1); mt.emissiveColor = new Color3(0.35, 0.4, 0.42); mt.specularColor = new Color3(0.8, 0.8, 0.8);
        fm.material = mt; fm.alwaysSelectAsActiveMesh = true; fm.isPickable = false;
        fm.thinInstanceSetBuffer("matrix", new Float32Array(fi.length * 16), 16, false);
        const fc = new Float32Array(fi.length * 4); fi.forEach((_, i) => fc.set([0.8 + 0.2 * frac(i * 0.37), 0.84, 0.88, 1], i * 4));
        fm.thinInstanceSetBuffer("instanceColor", fc, 4, true); R.fish = { mesh: fm, items: fi };
      }
    };
    // One beacon per meadow over the whole coast (1 draw call): green = healthy, beige = contaminated.
    // Meadows not yet scanned by the ROV are dimmed; scanned ones light up.
    const buildPillars = () => {
      if (!R.pillars) {
        const pm = MeshBuilder.CreateCylinder("sitePillars", { height: 1, diameterTop: 0.6, diameterBottom: 1, tessellation: 8 }, scene), mt = new StandardMaterial("sitePillarsM", scene);
        mt.disableLighting = true; mt.diffuseColor = new Color3(1, 1, 1); mt.fogEnabled = false; mt.alpha = 0.9;
        pm.material = mt; pm.alwaysSelectAsActiveMesh = true; pm.isPickable = false; pm.setEnabled(false); R.pillars = pm;
      }
      const list = R.sites, pm = R.pillars;
      pm.isVisible = list.length > 0; if (!list.length) return;
      const ms = new Float32Array(list.length * 16), cs = new Float32Array(list.length * 4), top = 60;
      list.forEach((s, i) => {
        const h = top - s.y, det = R.detected.has(s.id), w = det ? 26 : 18;
        V1.set(w, h, w); Q.set(0, 0, 0, 1); V2.set(s.x, s.y + h / 2, s.z); Matrix.ComposeToRef(V1, Q, V2, M); M.copyToArray(ms, i * 16);
        const c = siteColor(s), k = det ? 1.25 : 0.45; cs.set([c[0] * k, c[1] * k, c[2] * k, 1], i * 4);
      });
      pm.thinInstanceSetBuffer("matrix", ms, 16, true); pm.thinInstanceSetBuffer("instanceColor", cs, 4, true); pm.thinInstanceRefreshBoundingInfo(false);
    };
    R.buildPillars = buildPillars; buildPillars();
    R.build = build; build();
  }, [posidoniaSites, showMeadows, terrainReady, alerts]);

  /* Mission polygons */
  useEffect(() => {
    const scene = R.scene, g = R.missionsGroup;
    if (!scene || !g) return;
    g.getChildMeshes().forEach((m) => m.dispose());
    missions.forEach((m, i) => {
      if (!Array.isArray(m.zone) || m.zone.length < 3) return;
      const pts = m.zone.map(([la, lo]) => { const s = gpsToScene(la, lo, 6); return new Vector3(s.x, s.y, s.z); });
      pts.push(pts[0].clone());
      const l = MeshBuilder.CreateLines("mp" + i, { points: pts }, scene);
      l.color = m.status === "completed" ? new Color3(0.22, 0.74, 0.97) : new Color3(0.7, 0.35, 1); l.parent = g;
    });
  }, [missions]);

  /* Focus request from sidebar / map */
  useEffect(() => {
    const cam = R.camera;
    if (!cam || !focusTarget) return;
    setFollow(false);
    const s = gpsToScene(focusTarget.lat, focusTarget.lon, 0), gy = R.terrain?.getHeightAtCoordinates(s.x, s.z);
    cam.target = new Vector3(s.x, Number.isFinite(gy) ? gy + 15 : -30, s.z); cam.radius = 240; cam.beta = 1.32;
  }, [focusTarget]);

  const zoom = (f) => { R.zoom = max(0.3, min(6, R.zoom * f)); R.camera.radius = max(40, R.camera.radius * f); };
  const preset = (p) => {
    const cam = R.camera; if (!cam) return;
    setFollow(false);
    if (p === "overview") { cam.target = new Vector3(0, 0, 0); cam.alpha = -PI / 3; cam.beta = PI / 3.1; cam.radius = 8500; }
    if (p === "gct") {
      const s = gct(), h = R.terrain?.getHeightAtCoordinates(s.x, s.z);
      cam.target = new Vector3(s.x, Number.isFinite(h) ? h + 15 : -48, s.z); cam.alpha = -PI / 4; cam.beta = 1.35; cam.radius = 240;
    }
    if (p === "dive") { setFollow(true); cam.target = R.drone.position.clone(); cam.beta = 1.5; cam.radius = 110; }
  };

  /* ================= HUD ================= */
  const tele = telemetry?.drone, perf = telemetry?.perf;
  // While the ROV is driven locally (mission/patrol), show its simulated position instead of the backend one
  const d = (missionOn || patrolOn) && localGeo && tele ? { ...tele, lat: localGeo.lat, lon: localGeo.lon, alt_m: localGeo.alt } : tele;
  const label = phase || d?.phase || (d?.spraying ? "Épandage ciblé" : d && d.alt_m < 0 ? "Plongée · inspection Posidonia" : "Surveillance aérienne");
  const [tl, tc] = sensors ? tempLevel(sensors.temp_c) : ["—", "#8fb0be"];
  const warn = sensors ? [
    sensors.temp_c >= 28 && "Chaleur : l'herbier supporte mal plus de ~28 °C",
    sensors.ph < 7.9 && "Eau acide (pH bas)",
    sensors.phos > 0.4 && "Phosphates élevés",
    sensors.turb > 12 && "Turbidité anormale",
    sensors.hc > 1 && "Hydrocarbures détectés",
    sensors.plast > 5 && "Plastiques détectés",
  ].filter(Boolean) : [];
  const rows = sensors ? [
    ["pH", sensors.ph.toFixed(2), sensors.ph < 7.9],
    ["Turbidité", `${sensors.turb.toFixed(1)} NTU`, sensors.turb > 12],
    ["Phosphates", `${sensors.phos.toFixed(2)} mg/L`, sensors.phos > 0.4],
    ["Hydrocarbures", `${sensors.hc.toFixed(1)} ppm`, sensors.hc > 1],
    ["Plastiques", `${Math.round(sensors.plast)} /m³`, sensors.plast > 5],
  ] : [];
  const tPct = sensors ? max(0, min(100, ((sensors.temp_c - 20) / 14) * 100)) : 0;

  return (
    <div className="pg3d">
      <style>{CSS}</style>
      <canvas ref={canvasRef} className="twin-canvas" />
      <div className={`pg3d-bar top ${missionOn ? "on" : ""}`} />
      <div className={`pg3d-bar bottom ${missionOn ? "on" : ""}`} />
      {[0, 1, 2, 3, 4].map((i) => <div key={i} ref={(el) => (reticles.current[i] = el)} className="pg3d-ret" style={{ "--c": dets[i] ? css(dets[i].c) : "#fff" }}><span>{dets[i]?.label}</span></div>)}

      <div className="hud-overlay">
        <div className="hud-card">
          <div className="hud-title"><span>{uw ? "Sous l'eau" : "En vol"}</span><span style={{ color: wsConnected ? "#10b981" : "#f59e0b" }}>{fps} FPS</span></div>
          <div className="telemetry-grid">
            <div><div className="metric-label">Latitude</div><div className="metric-val">{d ? d.lat.toFixed(5) : "—"}</div></div>
            <div><div className="metric-label">Longitude</div><div className="metric-val">{d ? d.lon.toFixed(5) : "—"}</div></div>
            <div><div className="metric-label">Altitude / prof.</div><div className="metric-val" style={{ color: d && d.alt_m < 0 ? "#38bdf8" : undefined }}>{d ? `${d.alt_m.toFixed(1)} m · ${Math.round(d.cap_deg)}°` : "—"}</div></div>
            <div><div className="metric-label">Vitesse</div><div className="metric-val">{d ? `${d.vitesse_ms.toFixed(1)} m/s` : "—"}</div></div>
          </div>
        </div>
        <div className="hud-card">
          <div className="hud-title"><span>Carte embarquée</span></div>
          <div className="perf-grid">
            {[["Latence", perf && `${perf.latence_ms} ms`], ["FPS IA", perf?.fps], ["RAM", perf && `${perf.ram_mo} Mo`], ["Puissance", perf && `${perf.puissance_w} W`], ["Énergie/img", perf && `${perf.energie_j_par_image} J`], ["Modèle", perf && `${perf.taille_modele_mo} Mo`]].map(([a, b]) => (
              <div key={a}><div className="metric-label">{a}</div><div className="metric-val">{b ?? "—"}</div></div>
            ))}
          </div>
        </div>
        <div className="hud-card">
          <div className="hud-actions">
            <button className={`btn ${uwMode ? "btn-primary" : ""}`} onClick={() => setUwMode((v) => !v)}><Waves size={13} />Mode sous-marin</button>
            <button className={`btn ${follow ? "btn-primary" : ""}`} onClick={() => setFollow((v) => !v)}><Crosshair size={13} />{follow ? "Suivi drone" : "Suivre le drone"}</button>
            <button className="btn" onClick={() => zoom(0.55)}>Proche</button>
            <button className="btn" onClick={() => zoom(1.8)}>Loin</button>
            <button className={`btn ${showScan ? "btn-primary" : ""}`} onClick={() => setShowScan((v) => !v)}><Thermometer size={13} />Analyse</button>
            <button className="btn" onClick={() => preset("dive")}><Waves size={13} />Plongée</button>
            <button className="btn" onClick={() => preset("overview")}><Eye size={13} />Golfe</button>
            <button className="btn" onClick={() => preset("gct")}><Compass size={13} />Plantes GCT</button>
            <button className={`btn ${showMeadows ? "btn-primary" : ""}`} onClick={() => setShowMeadows((v) => !v)}><Layers size={13} />Herbiers</button>
          </div>
        </div>
      </div>

      <div className="pg3d-right">
        <div className="hud-card">
          <div className="hud-title"><span>Capteurs du drone</span><Thermometer size={14} /></div>
          <div className="pg3d-temp">
            <div className="metric-val" style={{ fontSize: 26, color: tc }}>{sensors ? sensors.temp_c.toFixed(1) : "—"}<small> °C</small></div>
            <div style={{ color: tc, fontSize: 12, fontWeight: 600 }}>{tl}</div>
          </div>
          <div className="pg3d-gauge"><i style={{ left: `${tPct}%`, background: tc }} /><b style={{ left: "42.8%" }} /><b style={{ left: "57%" }} /></div>
          <div className="muted-line" style={{ fontSize: 10, marginTop: 3 }}>Repères : 26 °C attention · 28 °C stress · 30 °C critique</div>
          <div className="pg3d-rows">{rows.map(([a, b, bad]) => <div key={a} className={bad ? "bad" : ""}><span>{a}</span><b>{b}</b></div>)}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>{warn.map((w) => <div key={w} className="pg3d-warn">{w}</div>)}</div>
          <div className="muted-line" style={{ fontSize: 10, marginTop: 4 }}>{R.tele?.sensors ? "Mesures du drone" : "Valeurs simulées"}</div>
        </div>
        <div className="hud-card">
          <div className="hud-title"><span>Inventaire des herbiers</span><Leaf size={13} /></div>
          <div className="pg3d-inv">
            <b>{inv ? inv.det : 0}</b><span> / {inv ? inv.n : posidoniaSites.length} détectés</span>
          </div>
          <div className="pg3d-sp" style={{ marginTop: 4 }}>
            <div className="bar"><u style={{ width: `${inv && inv.n ? (inv.det / inv.n) * 100 : 0}%`, background: "#34d399" }} /></div>
          </div>
          <div className="pg3d-rows">
            <div><span><i className="pg3d-sw" style={{ background: css(PLANT.healthy.c) }} />Sains (protégés)</span><b>{inv ? `${inv.dH} / ${inv.nH}` : "—"}</b></div>
            <div><span><i className="pg3d-sw" style={{ background: css(PLANT.infected.c) }} />Contaminés</span><b>{inv ? `${inv.dC} / ${inv.nC}` : "—"}</b></div>
          </div>
          <div className="muted-line" style={{ fontSize: 10, marginTop: 4 }}>
            {inv && inv.n && inv.det === inv.n ? "Inventaire complet · tous les herbiers sont localisés." : "Lancez la patrouille pour scanner tous les herbiers. Vue « Golfe » : balises sur toute la côte (vert = sain, beige = contaminé)."}
          </div>
        </div>
        <div className="hud-card">
          <div className="hud-title"><span>Classification des herbiers</span></div>
          {["posidonie", "cymodocee"].map((k) => {
            const v = cover ? (k === "posidonie" ? cover.p : cover.c) : 0; return (
              <div key={k} className="pg3d-sp"><span><i style={{ background: css(SPECIES[k].c) }} />{SPECIES[k].label}</span><b>{cover ? `${Math.round(v * 100)} %` : "—"}</b><div className="bar"><u style={{ width: `${v * 100}%`, background: css(SPECIES[k].c) }} /></div></div>
            );
          })}
          <div className="muted-line" style={{ fontSize: 10 }}>Indice de couverture à moins de 450 m · {posidoniaSites.some((x) => x.species) ? "classes du modèle" : "classes simulées"}</div>
        </div>
        <div className="hud-card">
          <div className="hud-title"><span>Géolocalisation</span><Crosshair size={13} /></div>
          <div className="pg3d-geo"><b>Drone</b><span>{d ? `${d.lat.toFixed(5)}°N ${d.lon.toFixed(5)}°E` : "—"}</span></div>
          {geo.length === 0 && <div className="muted-line">Aucun herbier à moins de 650 m.</div>}
          {geo.map((g) => (
            <div key={g.id} className="pg3d-geo">
              <b style={{ color: css(SPECIES[g.species].c) }}>{SPECIES[g.species].label} #{g.id}</b>
              <span>{g.lat.toFixed(5)}°N {g.lon.toFixed(5)}°E</span>
              <em>{g.depth != null ? `-${Math.abs(g.depth)} m · ` : ""}{Math.round(g.d)} m du drone · {STATUS_FR[g.status] || g.status}</em>
            </div>
          ))}
        </div>
        <div className="hud-card">
          <div className="hud-title"><span>Détections IA</span></div>
          {log.length === 0 && <div className="muted-line">Rien de détecté pour l'instant. Approchez le drone d'un herbier ou d'une alerte.</div>}
          {log.map((l) => <div key={l.id} className="pg3d-log"><i style={{ background: css(l.c) }} />{l.msg}</div>)}
        </div>
      </div>

      <div className="pg3d-bottom">
        {(missionOn || patrolOn) && <div key={label} className="pg3d-phase">{label}</div>}
        {patrolOn && patrolInfo && <div className="pg3d-gate patrol">Patrouille · herbier {min(patrolInfo.i + 1, patrolInfo.n)} / {patrolInfo.n}</div>}
        {nozzle !== "off" && <div className={`pg3d-gate ${nozzle}`}>{nozzle === "open" ? "Buse ouverte · zone polluée" : "Buse fermée · herbier sain sous le drone"}</div>}
        {awaiting && (
          <div className="hud-card pg3d-ask">
            <div><b>Valider l'épandage ?</b><div className="muted-line">Remède : argile modifiée · zone hors herbier</div></div>
            <div className="hud-actions">
              <button className="btn btn-primary" onClick={() => R.decide(true)}>Valider</button>
              <button className="btn btn-danger" onClick={() => R.decide(false)}>Refuser</button>
            </div>
          </div>
        )}
        <div className="hud-actions" style={{ justifyContent: "center" }}>
          <button className={`btn ${patrolOn ? "btn-amber" : "btn-primary"}`} onClick={() => (patrolOn ? R.stopPatrol() : R.startPatrol())}>
            {patrolOn ? <Square size={13} /> : <Route size={13} />}{patrolOn ? "Arrêter la patrouille" : "Patrouille : scanner tous les herbiers"}
          </button>
          <button className={`btn ${missionOn ? "btn-amber" : "btn-primary"}`} onClick={() => (missionOn ? R.stopMission() : R.startMission())}>
            {missionOn ? <Square size={13} /> : <Play size={13} />}{missionOn ? "Arrêter la mission" : "Lancer la mission"}
          </button>
        </div>
      </div>
    </div>
  );
}

const CSS = `
.pg3d{position:relative;width:100%;height:100%;overflow:hidden}
.pg3d-bar{position:absolute;left:0;right:0;height:0;background:#000;z-index:8;transition:height .9s ease;pointer-events:none}
.pg3d-bar.top{top:0}.pg3d-bar.bottom{bottom:0}.pg3d-bar.on{height:6%}
.pg3d-ret{position:absolute;left:0;top:0;width:0;height:0;z-index:9;pointer-events:none;opacity:0}
.pg3d-ret::before{content:"";position:absolute;left:-20px;top:-20px;width:40px;height:40px;border:1.5px solid var(--c);border-radius:4px;box-shadow:0 0 12px var(--c)}
.pg3d-ret span{position:absolute;left:26px;top:-10px;white-space:nowrap;font-size:11px;font-weight:600;color:var(--c);background:rgba(5,14,20,.78);padding:2px 7px;border-radius:5px;border:1px solid var(--c)}
.pg3d-right{max-height:calc(100% - 28px);overflow-y:auto;position:absolute;top:14px;right:14px;width:280px;display:flex;flex-direction:column;gap:10px;z-index:10}
.pg3d-temp{display:flex;align-items:baseline;justify-content:space-between}
.pg3d-temp small{font-size:12px;color:var(--text-muted)}
.pg3d-gauge{position:relative;height:6px;border-radius:3px;background:linear-gradient(90deg,#34d399 0 43%,#f59e0b 43% 57%,#f97316 57% 71%,#ef4444 71%)}
.pg3d-gauge i{position:absolute;top:-4px;width:4px;height:14px;border-radius:2px;transform:translateX(-50%);box-shadow:0 0 8px currentColor;transition:left .4s}
.pg3d-gauge b{position:absolute;top:0;width:1px;height:6px;background:rgba(0,0,0,.5)}
.pg3d-rows{display:grid;gap:3px;margin-top:8px;font-size:12px}
.pg3d-rows div{display:flex;justify-content:space-between;color:var(--text-muted)}
.pg3d-rows b{font-family:var(--font-mono);font-weight:600;color:var(--text-main)}
.pg3d-rows .bad b{color:#fca5a5}
.pg3d-warn{margin-top:6px;font-size:10px;padding:2px 7px;border-radius:6px;background:rgba(239,68,68,.16);border:1px solid rgba(239,68,68,.4);color:#fecaca}
.pg3d-sp{display:grid;grid-template-columns:1fr auto;gap:2px 8px;font-size:12px;margin-bottom:6px}.pg3d-sp span{display:flex;align-items:center;gap:6px}.pg3d-sp i{width:9px;height:9px;border-radius:50%}.pg3d-sp .bar{grid-column:1/3;height:5px;background:rgba(255,255,255,.1);border-radius:3px;overflow:hidden}.pg3d-sp u{display:block;height:100%}
.pg3d-geo{display:grid;gap:1px;margin-bottom:7px;font-size:12px}.pg3d-geo span{font-family:var(--font-mono);color:var(--cyan);font-size:11px}.pg3d-geo em{font-style:normal;color:var(--text-muted);font-size:11px}
.pg3d-log{display:flex;align-items:center;gap:7px;font-size:12px;padding:3px 0}
.pg3d-log i{width:8px;height:8px;border-radius:50%;flex-shrink:0}
.pg3d-bottom{position:absolute;left:0;right:0;bottom:3.2%;display:flex;flex-direction:column;align-items:center;gap:10px;z-index:11;pointer-events:none}
.pg3d-bottom>*{pointer-events:auto}
.pg3d-phase{font-size:30px;font-weight:300;letter-spacing:.14em;color:#fff;text-shadow:0 2px 24px rgba(0,0,0,.8);animation:pg3dIn 1.1s ease both}
@keyframes pg3dIn{from{opacity:0;letter-spacing:.35em}to{opacity:1;letter-spacing:.14em}}
.pg3d-gate{font-size:12px;font-weight:700;padding:5px 12px;border-radius:999px}
.pg3d-gate.open{background:rgba(168,85,247,.25);border:1px solid #a855f7;color:#e9d5ff}
.pg3d-gate.blocked{background:rgba(239,68,68,.25);border:1px solid #ef4444;color:#fecaca}
.pg3d-ask{display:flex;align-items:center;gap:18px}
.pg3d-gate.patrol{background:rgba(16,185,129,.2);border:1px solid #10b981;color:#d1fae5}
.pg3d-inv{display:flex;align-items:baseline;gap:4px;font-size:12px;color:var(--text-muted)}
.pg3d-inv b{font-family:var(--font-mono);font-size:24px;color:#6ee7b7}
.pg3d-rows span{display:flex;align-items:center;gap:6px}
.pg3d-sw{display:inline-block;width:9px;height:9px;border-radius:50%}
@media (prefers-reduced-motion:reduce){.pg3d-phase{animation:none}.pg3d-bar{transition:none}}
`;