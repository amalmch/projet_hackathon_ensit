import React, { memo, useEffect, useRef, useState } from "react";
import {
  ArcRotateCamera,
  Color3,
  Color4,
  DefaultRenderingPipeline,
  DirectionalLight,
  DynamicTexture,
  Effect,
  Engine,
  HemisphericLight,
  ImageProcessingConfiguration,
  Matrix,
  Mesh,
  MeshBuilder,
  ParticleSystem,
  PointLight,
  Quaternion,
  Scene,
  SceneLoader,
  ShaderMaterial,
  SpotLight,
  StandardMaterial,
  Texture,
  TransformNode,
  Vector3,
  VertexBuffer,
  VertexData,
} from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import {
  DRONE_CONFIG,
  LOOK_CONFIG,
  TERRAIN_CONFIG,
  alertRadiusMeters,
  gpsToScene,
  sceneToGps,
} from "../constants/geo.js";
import {
  Compass,
  Crosshair,
  Eye,
  Layers,
  MapPin,
  Play,
  SlidersHorizontal,
  Square,
  Thermometer,
  Waves,
  X,
} from "lucide-react";

const { sin, cos, exp, hypot, min, max, atan2, PI } = Math;
const GCT_LL = [33.914, 10.124];
let _gct;
const gct = () => _gct || (_gct = gpsToScene(GCT_LL[0], GCT_LL[1], 0));

/* ---------- Domain tables ---------- */
const SEV = {
  critique: [0.96, 0.22, 0.22],
  haute: [0.94, 0.27, 0.27],
  moyenne: [0.96, 0.62, 0.04],
  basse: [0.22, 0.74, 0.97],
};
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
const PLANT = {
  healthy: { c: [0.06, 0.78, 0.42], h: 26, n: 420 },
  infected: { c: [0.86, 0.3, 0.22], h: 19, n: 320 },
  dead_matte: { c: [0.46, 0.35, 0.24], h: 7, n: 220 },
  disinfected: { c: [0.14, 0.84, 0.86], h: 25, n: 400 },
};
const SPECIES = {
  posidonie: { label: "Posidonie", c: [0.05, 0.5, 0.22], h: 26, w: 0.12, bunch: 6, blades: 9, rho: 2.6 },
  cymodocee: { label: "Cymodocée", c: [0.52, 0.86, 0.3], h: 11, w: 0.05, bunch: 5, blades: 4, rho: 1.8 },
};
const TINT = {
  infected: [[0.86, 0.28, 0.2], 0.65],
  dead_matte: [[0.46, 0.35, 0.24], 0.85],
  disinfected: [[0.14, 0.84, 0.86], 0.35],
};
const PLATE_TINTS = [
  [1, 0.55, 0.38],
  [1, 0.42, 0.5],
  [0.92, 0.78, 0.55],
  [0.55, 0.85, 0.8],
  [0.85, 0.5, 0.8],
];
const STATUS_FR = { healthy: "Sain", infected: "Contaminé", dead_matte: "Matte morte", disinfected: "Traité" };
const hash = (id) => {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
};
const frac = (v) => v - Math.floor(v);
/* deterministic pseudo-random in [0,1) from two numbers */
const rnd = (a, b = 0) => frac(Math.sin(a * 127.1 + b * 311.7) * 43758.5453);
const speciesOf = (s) => {
  const t = String(s.species || "").toLowerCase();
  if (/cymo/.test(t)) return "cymodocee";
  if (/posi/.test(t)) return "posidonie";
  return hash(s.id) % 10 < 6 ? "posidonie" : "cymodocee";
};
const confOf = (s) => s.species_conf ?? 0.86 + (hash(s.id + "c") % 13) / 100;
const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;

/* ---------- Simulated sensor suite ---------- */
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
const tempLevel = (t) =>
  t >= 30
    ? ["Critique", "#ef4444"]
    : t >= 28
      ? ["Stress thermique", "#f97316"]
      : t >= 26
        ? ["Attention", "#f59e0b"]
        : ["Tolérable", "#34d399"];

/* ---------- Seagrass / kelp shader: thin-instanced, swaying, fogged ----------
   vertex colour: rgb = per-vertex tint, a = "float bladder" flag (yellow gas bladders on kelp) */
Effect.ShadersStore.bladeVertexShader = `precision highp float;
attribute vec3 position; attribute vec2 uv; attribute vec4 color; attribute vec4 instanceColor;
attribute vec4 world0; attribute vec4 world1; attribute vec4 world2; attribute vec4 world3;
uniform mat4 viewProjection; uniform mat4 view; uniform float time; uniform float sway;
varying vec2 vUv; varying vec4 vCol; varying float vDist; varying float vFlag;
void main(){
  mat4 w = mat4(world0, world1, world2, world3);
  vec3 p = position; float k = uv.y * uv.y;
  vec4 o = w * vec4(0.,0.,0.,1.); float ph = o.x*0.05 + o.z*0.043;
  p.z += k*sway*(1.0 + 0.28*sin(time*1.3+ph));
  p.x += k*sway*0.35*sin(time*0.9+ph*1.7);
  vec4 wp = w * vec4(p,1.);
  vDist = length((view*wp).xyz); vUv = uv;
  vCol = instanceColor * vec4(color.rgb, 1.0); vFlag = color.a;
  gl_Position = viewProjection * wp;
}`;
Effect.ShadersStore.bladeFragmentShader = `precision highp float;
varying vec2 vUv; varying vec4 vCol; varying float vDist; varying float vFlag;
uniform vec3 fogColor; uniform float fogDensity;
void main(){
  vec3 c = vCol.rgb * (0.3 + 0.95*vUv.y) * (0.92 + 0.08*sin(vUv.y*40.0)) + vec3(0.04,0.1,0.05)*smoothstep(0.7,1.0,vUv.y);
  c = mix(c, vec3(0.97,0.84,0.16)*(0.6+0.7*vUv.y), vFlag);
  float f = clamp(1.0 - exp(-fogDensity*fogDensity*vDist*vDist), 0.0, 1.0);
  gl_FragColor = vec4(mix(c, fogColor, f), 1.0);
}`;

/* Posidonia leaf shader: pale midrib, fine parallel veins, darker margins, sun-bleached brown tips */
Effect.ShadersStore.posiFragmentShader = `precision highp float;
varying vec2 vUv; varying vec4 vCol; varying float vDist; varying float vFlag;
uniform vec3 fogColor; uniform float fogDensity;
void main(){
  float x = vUv.x;
  float h = clamp(vUv.y, 0.0, 1.2);
  float edge = smoothstep(0.0, 0.2, x) * smoothstep(1.0, 0.8, x);
  float mid = exp(-pow((x - 0.5) * 9.0, 2.0));
  float veins = 0.5 + 0.5 * sin(x * 52.0);
  vec3 c = vCol.rgb * (0.32 + 0.85 * h);
  c *= 0.72 + 0.28 * edge;
  c *= 0.93 + 0.07 * veins;
  c += vec3(0.07, 0.12, 0.03) * mid * (0.4 + h);
  float tip = smoothstep(0.74, 1.06, h);
  c = mix(c, vec3(0.44, 0.35, 0.15) * (0.6 + 0.4 * h), tip * 0.45);
  float f = clamp(1.0 - exp(-fogDensity * fogDensity * vDist * vDist), 0.0, 1.0);
  gl_FragColor = vec4(mix(c, fogColor, f), 1.0);
}`;

function makeBladeMat(name, scene, sway, frag = "blade") {
  const m = new ShaderMaterial(
    name,
    scene,
    { vertex: "blade", fragment: frag },
    {
      attributes: ["position", "uv", "color", "instanceColor", "world0", "world1", "world2", "world3"],
      uniforms: ["viewProjection", "view", "time", "fogColor", "fogDensity", "sway"],
    }
  );
  m.backFaceCulling = false;
  m.setFloat("sway", sway);
  return m;
}

function makeBladeMesh(scene) {
  const N = 5,
    pos = [],
    uv = [],
    col = [],
    idx = [];
  for (let i = 0; i <= N; i++) {
    const y = i / N,
      w = 0.5 * (1 - y * 0.8);
    pos.push(-w, y, 0, w, y, 0);
    uv.push(0, y, 1, y);
    col.push(1, 1, 1, 0, 1, 1, 1, 0);
    if (i < N) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const m = new Mesh("blade", scene),
    vd = new VertexData();
  vd.positions = pos;
  vd.uvs = uv;
  vd.colors = col;
  vd.indices = idx;
  vd.applyToMesh(m);
  m.alwaysSelectAsActiveMesh = true;
  return m;
}

/* Giant-kelp style plant: thin stalk + alternating wavy leaves + yellow gas bladders (unit height = 1) */
function makeKelpMesh(scene) {
  const pos = [],
    uv = [],
    col = [],
    idx = [];
  const vtx = (x, y, z, u, c) => {
    pos.push(x, y, z);
    uv.push(u, y);
    col.push(c[0], c[1], c[2], c[3]);
    return pos.length / 3 - 1;
  };
  const STALK = [0.8, 0.68, 0.42, 0],
    LEAF = [1, 1, 1, 0],
    FLOAT = [1, 1, 1, 1];

  // stalk: two crossed ribbons
  for (let q = 0; q < 2; q++) {
    const dx = q ? 0 : 1,
      dz = q ? 1 : 0,
      S = 8;
    let prev = null;
    for (let j = 0; j <= S; j++) {
      const y = j / S,
        w = 0.0065 * (1 - 0.45 * y);
      const a = vtx(-dx * w, y, -dz * w, 0, STALK),
        b = vtx(dx * w, y, dz * w, 1, STALK);
      if (prev) idx.push(prev[0], prev[1], a, prev[1], b, a);
      prev = [a, b];
    }
  }

  // leaves + bladders
  const NL = 16;
  for (let i = 0; i < NL; i++) {
    const y0 = 0.07 + i * 0.054,
      a = i * 2.399 + 0.5;
    const dx = cos(a),
      dz = sin(a),
      sx = -dz,
      sz = dx;
    const L = 0.15 * (1 - 0.3 * y0),
      K = 4;
    let prev = null;
    for (let k = 0; k <= K; k++) {
      const t = k / K;
      const ruffle = 0.006 * sin(t * 8 + i);
      const cx = dx * L * t + sx * ruffle,
        cz = dz * L * t + sz * ruffle,
        cy = y0 + 0.075 * t - 0.025 * t * t;
      const hw = 0.022 * sin(PI * (0.1 + 0.82 * t)) * (1 - 0.25 * t);
      const A = vtx(cx - sx * hw, cy, cz - sz * hw, 0, LEAF),
        B = vtx(cx + sx * hw, cy, cz + sz * hw, 1, LEAF);
      if (prev) idx.push(prev[0], prev[1], A, prev[1], B, A);
      prev = [A, B];
    }
    const bx = dx * 0.012,
      bz = dz * 0.012,
      by = y0 + 0.008,
      s = 0.014;
    for (const [ux, uz] of [
      [1, 0],
      [0, 1],
    ]) {
      const p0 = vtx(bx - ux * s, by, bz - uz * s, 0, FLOAT),
        p1 = vtx(bx, by + s * 1.4, bz, 1, FLOAT),
        p2 = vtx(bx + ux * s, by, bz + uz * s, 1, FLOAT),
        p3 = vtx(bx, by - s * 1.4, bz, 0, FLOAT);
      idx.push(p0, p1, p2, p0, p2, p3);
    }
  }

  const m = new Mesh("kelp", scene),
    vd = new VertexData();
  vd.positions = pos;
  vd.uvs = uv;
  vd.colors = col;
  vd.indices = idx;
  vd.applyToMesh(m);
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  return m;
}

/* Posidonia oceanica tuft: ~20 long ribbon leaves in a fan. Young inner leaves are tall and upright,
   old outer leaves are shorter and droop outward; pale sheaths at the base. Unit height ~1. */
function makePosidoniaMesh(scene) {
  const pos = [],
    uv = [],
    col = [],
    idx = [];
  const vtx = (x, y, z, u, c) => {
    pos.push(x, y, z);
    uv.push(u, y);
    col.push(c[0], c[1], c[2], 0);
    return pos.length / 3 - 1;
  };
  const NLEAF = 20,
    SEG = 7;
  for (let i = 0; i < NLEAF; i++) {
    const ring = i / (NLEAF - 1),
      a = i * 2.399 + 0.3,
      dx = cos(a),
      dz = sin(a),
      sx = -dz,
      sz = dx,
      lean = 0.05 + 0.5 * Math.pow(ring, 1.3) + 0.08 * rnd(i, 1),
      Lh = 1.14 - 0.46 * ring + 0.12 * rnd(i, 2),
      curl = 0.5 + rnd(i, 3),
      halfW = 0.026 + 0.01 * rnd(i, 4),
      old = ring > 0.62 ? (ring - 0.62) / 0.38 : 0;
    let prev = null;
    for (let k = 0; k <= SEG; k++) {
      const t = k / SEG,
        y = Lh * t - 0.28 * ring * Math.pow(t, 3) * Lh,
        off = lean * Math.pow(t, 1.6) * Lh + 0.025,
        wig = 0.012 * sin(t * 5 * curl + i * 1.7),
        cx = dx * off + sx * wig,
        cz = dz * off + sz * wig,
        hw = halfW * (0.7 + 0.3 * min(1, t * 5)) * Math.sqrt(max(0.03, 1 - Math.pow(t, 7))),
        sheath = t < 0.12,
        c = sheath ? [2.3, 1.7, 1.25] : [0.92, 1.0 - 0.18 * old, 0.82 - 0.4 * old];
      const L = vtx(cx - sx * hw, y, cz - sz * hw, 0, c),
        Rr = vtx(cx + sx * hw, y, cz + sz * hw, 1, c);
      if (prev) idx.push(prev[0], prev[1], L, prev[1], Rr, L);
      prev = [L, Rr];
    }
  }
  const m = new Mesh("posidonia", scene),
    vd = new VertexData();
  vd.positions = pos;
  vd.uvs = uv;
  vd.colors = col;
  vd.indices = idx;
  vd.applyToMesh(m);
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

/* Thick brown rhizome with dangling roots, length 1 along x (scale it uniformly) */
function makeRhizomeMesh(scene) {
  const cyl = MeshBuilder.CreateCylinder("rz", { height: 1, diameter: 0.22, tessellation: 10 }, scene);
  cyl.rotation.z = PI / 2;
  cyl.bakeCurrentTransformIntoVertices();
  const parts = [cyl];
  for (let i = 0; i < 12; i++) {
    const c = MeshBuilder.CreateCylinder(
      "rt",
      { height: 0.38, diameterTop: 0, diameterBottom: 0.035, tessellation: 4 },
      scene
    );
    c.position.set(-0.42 + 0.84 * rnd(i, 5), -0.2, (rnd(i, 6) - 0.5) * 0.25);
    c.rotation.set((rnd(i, 7) - 0.5) * 1.2, 0, (rnd(i, 8) - 0.5) * 1.2);
    c.bakeCurrentTransformIntoVertices();
    parts.push(c);
  }
  const m = Mesh.MergeMeshes(parts, true);
  m.name = "rhizomes";
  const mt = new StandardMaterial("rhizomeMat", scene);
  mt.diffuseColor = new Color3(1, 1, 1);
  mt.specularColor = new Color3(0.04, 0.04, 0.04);
  mt.emissiveColor = new Color3(0.1, 0.08, 0.06);
  m.material = mt;
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

/* Plate coral (stacked ruffled discs on a central column), unit radius */
function makeCoralMesh(scene) {
  const pos = [],
    col = [],
    idx = [];
  const T = 5,
    RR = 6,
    S = 40;
  for (let t = 0; t < T; t++) {
    const rT = 1 - t * 0.17,
      yT = t * 0.2,
      base = pos.length / 3;
    for (let r = 0; r <= RR; r++) {
      const rr = r / RR;
      for (let s = 0; s < S; s++) {
        const a = (s / S) * PI * 2;
        const rad = rT * (0.1 + 0.9 * rr) * (1 + 0.06 * sin(a * 5 + t * 2.3) + 0.03 * sin(a * 11 + t));
        const y =
          yT + 0.07 * rr - 0.12 * rr * rr + (0.045 * sin(a * 7 + t * 1.7) + 0.025 * sin(a * 13 + t * 0.9)) * rr;
        pos.push(cos(a) * rad, y, sin(a) * rad);
        const tt = 1 - t * 0.08;
        col.push((0.66 + 0.34 * rr) * tt, (0.66 + 0.34 * rr) * tt, (0.66 + 0.34 * rr) * tt, 1);
      }
    }
    for (let r = 0; r < RR; r++)
      for (let s = 0; s < S; s++) {
        const a = base + r * S + s,
          b = base + r * S + ((s + 1) % S),
          c = base + (r + 1) * S + s,
          d = base + (r + 1) * S + ((s + 1) % S);
        idx.push(a, c, b, b, c, d);
      }
  }
  const cb = pos.length / 3,
    top = (T - 1) * 0.2;
  for (let j = 0; j < 2; j++)
    for (let s = 0; s < 8; s++) {
      const a = (s / 8) * PI * 2,
        rad = 0.09 * (1 - 0.3 * j);
      pos.push(cos(a) * rad, j * top, sin(a) * rad);
      col.push(0.55, 0.5, 0.45, 1);
    }
  for (let s = 0; s < 8; s++) {
    const a = cb + s,
      b = cb + ((s + 1) % 8),
      c = cb + 8 + s,
      d = cb + 8 + ((s + 1) % 8);
    idx.push(a, c, b, b, c, d);
  }
  const m = new Mesh("coral", scene),
    vd = new VertexData(),
    nrm = [];
  VertexData.ComputeNormals(pos, idx, nrm);
  vd.positions = pos;
  vd.indices = idx;
  vd.colors = col;
  vd.normals = nrm;
  vd.applyToMesh(m);
  const mt = new StandardMaterial("coralMat", scene);
  mt.diffuseColor = new Color3(1, 1, 1);
  mt.specularColor = new Color3(0.08, 0.1, 0.1);
  mt.emissiveColor = new Color3(0.1, 0.14, 0.13);
  mt.backFaceCulling = false;
  mt.twoSidedLighting = true;
  m.material = mt;
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

/* ---------- Reef builders (merged geometry with baked vertex colours; instance colour tints them) ---------- */
const geoBuf = () => ({ pos: [], idx: [], col: [] });
const gVtx = (g, x, y, z, c) => {
  g.pos.push(x, y, z);
  g.col.push(c[0], c[1], c[2], 1);
  return g.pos.length / 3 - 1;
};
const v3cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const v3norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1e-6;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mixC = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/* tapered, optionally bumpy tube from a to b */
function gFrustum(g, a, b, r0, r1, seg, c0, c1, cap, rings = 1, bump = 0) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    dz = b[2] - a[2],
    d = v3norm([dx, dy, dz]),
    u = v3norm(v3cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])),
    v = v3cross(d, u),
    rowsIdx = [];
  for (let j = 0; j <= rings; j++) {
    const t = j / rings,
      r = (r0 + (r1 - r0) * t) * (1 + bump * sin(t * PI * 3)),
      c = mixC(c0, c1, t),
      row = [];
    for (let s = 0; s < seg; s++) {
      const th = (s / seg) * PI * 2,
        co = cos(th) * r,
        si = sin(th) * r;
      row.push(
        gVtx(g, a[0] + dx * t + u[0] * co + v[0] * si, a[1] + dy * t + u[1] * co + v[1] * si, a[2] + dz * t + u[2] * co + v[2] * si, c)
      );
    }
    rowsIdx.push(row);
  }
  for (let j = 0; j < rings; j++)
    for (let s = 0; s < seg; s++) {
      const s2 = (s + 1) % seg,
        A = rowsIdx[j][s],
        B = rowsIdx[j][s2],
        C = rowsIdx[j + 1][s],
        D = rowsIdx[j + 1][s2];
      g.idx.push(A, C, B, B, C, D);
    }
  if (cap) {
    const ct = gVtx(g, b[0], b[1], b[2], c1),
      top = rowsIdx[rings];
    for (let s = 0; s < seg; s++) g.idx.push(top[s], ct, top[(s + 1) % seg]);
  }
}
function gSphere(g, cx, cy, cz, r, c, la = 4, lo = 7) {
  const base = g.pos.length / 3;
  for (let i = 0; i <= la; i++) {
    const ph = (i / la) * PI;
    for (let j = 0; j < lo; j++) {
      const th = (j / lo) * PI * 2;
      gVtx(g, cx + r * sin(ph) * cos(th), cy + r * cos(ph), cz + r * sin(ph) * sin(th), c);
    }
  }
  for (let i = 0; i < la; i++)
    for (let j = 0; j < lo; j++) {
      const a = base + i * lo + j,
        b = base + i * lo + ((j + 1) % lo),
        c2 = base + (i + 1) * lo + j,
        d = base + (i + 1) * lo + ((j + 1) % lo);
      g.idx.push(a, c2, b, b, c2, d);
    }
}
function finishCoral(name, g, scene) {
  const nrm = [];
  VertexData.ComputeNormals(g.pos, g.idx, nrm);
  const m = new Mesh(name, scene),
    vd = new VertexData();
  vd.positions = g.pos;
  vd.indices = g.idx;
  vd.colors = g.col;
  vd.normals = nrm;
  vd.applyToMesh(m);
  const mt = new StandardMaterial(name + "Mat", scene);
  mt.diffuseColor = new Color3(1, 1, 1);
  mt.specularColor = new Color3(0.12, 0.14, 0.14);
  mt.emissiveColor = new Color3(0.1, 0.1, 0.1);
  mt.backFaceCulling = false;
  mt.twoSidedLighting = true;
  m.material = mt;
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

/* Orange tube sponge: a cluster of hollow, bumpy chimneys (like the big sponge in the reef reference) */
function makeTubeSpongeMesh(scene) {
  const g = geoBuf(),
    N = 8;
  for (let i = 0; i < N; i++) {
    const a = i * 2.399 + 0.4,
      dist = i === 0 ? 0 : 0.16 + 0.2 * rnd(i, 1) * (0.6 + (0.4 * i) / N),
      x = cos(a) * dist,
      z = sin(a) * dist,
      h = i === 0 ? 1 : 0.35 + 0.55 * rnd(i, 2),
      r0 = 0.1 + 0.07 * rnd(i, 3),
      lean = (rnd(i, 4) - 0.5) * 0.12,
      top = [x + lean * h, h, z + lean * h * 0.6],
      r1 = r0 * 0.85;
    gFrustum(g, [x, -0.05, z], top, r0 * 1.15, r1, 10, [0.78, 0.44, 0.15], [1.0, 0.72, 0.34], false, 6, 0.06);
    // hollow funnel inside the rim
    gFrustum(g, top, [top[0], h - 0.3 * h, top[2]], r1 * 0.97, r1 * 0.55, 10, [1.0, 0.8, 0.45], [0.3, 0.12, 0.05], true, 2, 0);
  }
  return finishCoral("tubeSponge", g, scene);
}

/* Branching coral: purple fingers with cyan tips (staghorn style) */
function makeBranchCoralMesh(scene) {
  const g = geoBuf(),
    purple = [0.52, 0.27, 0.78],
    deep = [0.36, 0.17, 0.6],
    cyan = [0.45, 0.92, 0.98];
  const perturb = (d, ang, phi) => {
    const u = v3norm(v3cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])),
      v = v3cross(d, u),
      c = cos(ang),
      s = sin(ang);
    const n = [0, 1, 2].map((k) => d[k] * c + (u[k] * cos(phi) + v[k] * sin(phi)) * s);
    n[1] += 0.22;
    return v3norm(n);
  };
  const grow = (p, d, len, r, depth, seed) => {
    const end = [p[0] + d[0] * len, p[1] + d[1] * len, p[2] + d[2] * len],
      leaf = depth === 0;
    gFrustum(g, p, end, r, leaf ? r * 0.75 : r * 0.64, 6, depth > 1 ? deep : purple, leaf ? cyan : purple, leaf, 2, 0.05);
    if (leaf) {
      gSphere(g, end[0], end[1], end[2], r * 0.95, cyan, 3, 6);
      return;
    }
    const nb = depth >= 3 ? 3 : 2;
    for (let k = 0; k < nb; k++)
      grow(
        end,
        perturb(d, 0.45 + 0.45 * rnd(seed, k), (k / nb) * PI * 2 + rnd(seed, k + 5) * 2),
        len * (0.66 + 0.15 * rnd(seed, k + 9)),
        r * 0.72,
        depth - 1,
        seed * 3.1 + k + 1
      );
  };
  for (let t = 0; t < 3; t++) {
    const a = t * 2.1;
    grow([cos(a) * 0.1, -0.02, sin(a) * 0.1], perturb([0, 1, 0], 0.22 + 0.2 * t, a), 0.34, 0.1, 3, t + 1);
  }
  return finishCoral("branchCoral", g, scene);
}

/* Bubble / grape coral: a dome of glossy blue spheres */
function makeBubbleCoralMesh(scene) {
  const g = geoBuf(),
    N = 26;
  gFrustum(g, [0, -0.05, 0], [0, 0.2, 0], 0.1, 0.34, 8, [0.2, 0.22, 0.5], [0.2, 0.22, 0.5], false, 1, 0);
  for (let i = 0; i < N; i++) {
    const a = i * 2.399,
      ring = Math.sqrt((i + 0.5) / N),
      x = cos(a) * ring * 0.5,
      z = sin(a) * ring * 0.5,
      y = 0.14 + 0.38 * (1 - ring * ring) + 0.05 * rnd(i, 1),
      r = 0.085 + 0.06 * rnd(i, 2);
    gSphere(g, x, y, z, r, mixC([0.2, 0.28, 0.8], [0.78, 0.88, 1.0], rnd(i, 3) * 0.8), 4, 7);
  }
  return finishCoral("bubbleCoral", g, scene);
}

/* Lumpy rock */
function makeRockMesh(scene) {
  const m = MeshBuilder.CreateIcoSphere("rocks", { radius: 0.5, subdivisions: 3, flat: false, updatable: true }, scene);
  const P = m.getVerticesData(VertexBuffer.PositionKind),
    I = m.getIndices(),
    N = [];
  for (let i = 0; i < P.length / 3; i++) {
    const x = P[i * 3],
      y = P[i * 3 + 1],
      z = P[i * 3 + 2],
      l = hypot(x, y, z) || 1,
      nx = x / l,
      ny = y / l,
      nz = z / l;
    const n = 1 + 0.2 * sin(nx * 4.1 + 1.3) * cos(nz * 3.7) + 0.1 * sin(ny * 8 + nx * 6) + 0.05 * sin(nx * 15 + nz * 13);
    P[i * 3] = nx * 0.5 * n;
    P[i * 3 + 1] = ny * 0.5 * n * 0.8;
    P[i * 3 + 2] = nz * 0.5 * n;
  }
  VertexData.ComputeNormals(P, I, N);
  m.updateVerticesData(VertexBuffer.PositionKind, P);
  m.updateVerticesData(VertexBuffer.NormalKind, N);
  const mt = new StandardMaterial("rockMat", scene);
  mt.diffuseColor = new Color3(1, 1, 1);
  mt.specularColor = new Color3(0.05, 0.05, 0.05);
  mt.emissiveColor = new Color3(0.1, 0.11, 0.11);
  m.material = mt;
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

/* Shared boulder shape: used by the mesh AND by placement so urchins/corals sit exactly on the surface */
const boulderShape = (nx, ny, nz) =>
  1 +
  0.22 * sin(nx * 2.3 + 1.1) * cos(nz * 2.1) + // big lumps
  0.14 * sin(ny * 3.1 + nx * 2.7) +
  0.05 * sin(ny * 18 + nx * 2.0) + // horizontal ledges (strata)
  0.07 * sin(nx * 9 + ny * 7) * cos(nz * 8 - ny * 5) + // crags
  0.03 * sin(nx * 21 + nz * 19); // fine roughness

/* Large craggy boulder, flat base, crevices darkened via vertex colour. Unit width ~1 */
function makeBoulderMesh(scene) {
  const m = MeshBuilder.CreateIcoSphere("boulders", { radius: 0.5, subdivisions: 4, flat: false, updatable: true }, scene);
  const P = m.getVerticesData(VertexBuffer.PositionKind),
    I = m.getIndices(),
    N = [],
    C = new Float32Array((P.length / 3) * 4);
  for (let i = 0; i < P.length / 3; i++) {
    const x = P[i * 3],
      y = P[i * 3 + 1],
      z = P[i * 3 + 2],
      l = hypot(x, y, z) || 1,
      nx = x / l,
      ny = y / l,
      nz = z / l,
      r = 0.5 * boulderShape(nx, ny, nz),
      py = max(ny * r * 0.7, -0.2); // flattened base
    P[i * 3] = nx * r;
    P[i * 3 + 1] = py;
    P[i * 3 + 2] = nz * r;
    const cav = 0.5 + 0.5 * sin(nx * 9 + ny * 7) * cos(nz * 8 - ny * 5),
      k = (0.62 + 0.3 * cav + 0.18 * (0.5 + 0.5 * ny)) * (py <= -0.199 ? 0.7 : 1);
    C.set([0.92 * k, 0.9 * k, 0.86 * k, 1], i * 4);
  }
  VertexData.ComputeNormals(P, I, N);
  m.updateVerticesData(VertexBuffer.PositionKind, P);
  m.updateVerticesData(VertexBuffer.NormalKind, N);
  m.setVerticesData(VertexBuffer.ColorKind, C);
  const mt = new StandardMaterial("boulderMat", scene);
  mt.diffuseColor = new Color3(1, 1, 1);
  mt.specularColor = new Color3(0.06, 0.06, 0.06);
  mt.emissiveColor = new Color3(0.09, 0.1, 0.1);
  m.material = mt;
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

/* Sea urchin: a ball with long spines */
function makeUrchinMesh(scene) {
  const m = MeshBuilder.CreateIcoSphere("urchins", { radius: 0.5, subdivisions: 2, flat: false, updatable: true }, scene);
  const P = m.getVerticesData(VertexBuffer.PositionKind),
    I = m.getIndices(),
    N = [];
  for (let i = 0; i < P.length / 3; i++) {
    const k = i % 3 === 0 ? 1.9 : 0.75;
    P[i * 3] *= k;
    P[i * 3 + 1] *= k;
    P[i * 3 + 2] *= k;
  }
  VertexData.ComputeNormals(P, I, N);
  m.updateVerticesData(VertexBuffer.PositionKind, P);
  m.updateVerticesData(VertexBuffer.NormalKind, N);
  const mt = new StandardMaterial("urchinMat", scene);
  mt.diffuseColor = new Color3(1, 1, 1);
  mt.specularColor = new Color3(0.2, 0.2, 0.25);
  mt.emissiveColor = new Color3(0.08, 0.04, 0.1);
  m.material = mt;
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

/* Fish: lofted body + tail + dorsal fin, length 1 along +x */
function makeFishMesh(scene) {
  const rings = [
    [0.5, 0.0, 0.0],
    [0.42, 0.07, 0.05],
    [0.28, 0.13, 0.08],
    [0.08, 0.16, 0.095],
    [-0.12, 0.13, 0.08],
    [-0.3, 0.07, 0.04],
    [-0.42, 0.035, 0.02],
  ];
  const SEG = 8,
    pos = [],
    col = [],
    idx = [];
  rings.forEach(([x, ry, rz]) => {
    for (let s = 0; s < SEG; s++) {
      const a = (s / SEG) * PI * 2,
        m = (sin(a) + 1) / 2;
      pos.push(x, sin(a) * ry, cos(a) * rz);
      col.push(0.95 + (0.32 - 0.95) * m, 0.97 + (0.48 - 0.97) * m, 1 + (0.6 - 1) * m, 1);
    }
  });
  for (let k = 0; k < rings.length - 1; k++)
    for (let s = 0; s < SEG; s++) {
      const a = k * SEG + s,
        b = k * SEG + ((s + 1) % SEG),
        c = (k + 1) * SEG + s,
        d = (k + 1) * SEG + ((s + 1) % SEG);
      idx.push(a, c, b, b, c, d);
    }
  const fin = (pts) => {
    const b = pos.length / 3;
    pts.forEach((p) => {
      pos.push(...p);
      col.push(0.5, 0.65, 0.75, 1);
    });
    idx.push(b, b + 1, b + 2);
  };
  fin([
    [-0.4, 0, 0],
    [-0.64, 0.2, 0],
    [-0.64, -0.2, 0],
  ]);
  fin([
    [0.05, 0.15, 0],
    [-0.15, 0.15, 0],
    [-0.2, 0.28, 0],
  ]);
  const m = new Mesh("fish", scene),
    vd = new VertexData(),
    nrm = [];
  VertexData.ComputeNormals(pos, idx, nrm);
  vd.positions = pos;
  vd.indices = idx;
  vd.colors = col;
  vd.normals = nrm;
  vd.applyToMesh(m);
  const mt = new StandardMaterial("fishMat", scene);
  mt.diffuseColor = new Color3(1, 1, 1);
  mt.emissiveColor = new Color3(0.3, 0.36, 0.4);
  mt.specularColor = new Color3(0.8, 0.8, 0.8);
  mt.backFaceCulling = false;
  m.material = mt;
  m.alwaysSelectAsActiveMesh = true;
  m.isPickable = false;
  m.isVisible = false;
  return m;
}

const dotTexture = (scene, soft = 1) => {
  const t = new DynamicTexture("dot", 64, scene, false),
    g = t.getContext().createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(soft * 0.5, "rgba(255,255,255,0.5)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  t.getContext().fillStyle = g;
  t.getContext().fillRect(0, 0, 64, 64);
  t.update();
  t.hasAlpha = true;
  return t;
};

const noiseBump = (scene) => {
  const t = new DynamicTexture("bump", 256, scene, true),
    c = t.getContext();
  c.fillStyle = "rgb(128,128,255)";
  c.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 260; i++) {
    const x = Math.random() * 256,
      y = Math.random() * 256,
      r = 14 + Math.random() * 30;
    for (const [ox, oy] of [
      [0, 0],
      [256, 0],
      [-256, 0],
      [0, 256],
      [0, -256],
    ]) {
      const g = c.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      g.addColorStop(0, `rgba(${110 + Math.random() * 36},${110 + Math.random() * 36},255,0.35)`);
      g.addColorStop(1, "rgba(128,128,255,0)");
      c.fillStyle = g;
      c.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
    }
  }
  t.update();
  t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
  return t;
};

const sandTexture = (scene) => {
  const t = new DynamicTexture("sand", 512, scene, true),
    c = t.getContext();
  c.fillStyle = "#dcd4bc";
  c.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 5000; i++) {
    c.fillStyle = Math.random() < 0.5 ? "rgba(255,255,255,0.12)" : "rgba(90,80,60,0.10)";
    c.fillRect(Math.random() * 512, Math.random() * 512, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
  c.lineWidth = 3;
  for (let y = 0; y < 512; y += 32) {
    c.strokeStyle = "rgba(255,255,255,0.10)";
    c.beginPath();
    for (let x = 0; x <= 512; x += 8) c.lineTo(x, y + Math.sin((x / 512) * Math.PI * 6 + y) * 6);
    c.stroke();
  }
  t.update();
  t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
  t.anisotropicFilteringLevel = 8;
  return t;
};

/* Tileable sand-ripple normal map */
const sandBump = (scene) => {
  const S = 512,
    t = new DynamicTexture("sandBump", S, scene, true),
    c = t.getContext(),
    img = c.createImageData(S, S),
    d = img.data;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const warp =
        7 * sin((x / S) * PI * 2 * 3) + 4 * sin((x / S) * PI * 2 * 7 + 1.3) + 3 * sin((y / S) * PI * 2 * 5);
      const ph = ((y + warp) / 64) * PI * 2,
        sp = Math.random() * 10 - 5,
        i = (y * S + x) * 4;
      d[i] = 128 + 10 * sin((x / S) * PI * 2 * 9) + sp;
      d[i + 1] = 128 + 42 * cos(ph) + sp;
      d[i + 2] = 255;
      d[i + 3] = 255;
    }
  c.putImageData(img, 0, 0);
  t.update();
  t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
  t.anisotropicFilteringLevel = 8;
  return t;
};

/* Tileable caustic web (Voronoi edge pattern F2-F1) */
const causticTexture = (scene, seed = 1) => {
  const S = 256,
    N = 7,
    t = new DynamicTexture("caustic" + seed, S, scene, true),
    c = t.getContext(),
    img = c.createImageData(S, S),
    d = img.data;
  let s = seed * 9301 + 49297;
  const r = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  const pts = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) pts.push([(i + r()) / N, (j + r()) / N]);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = x / S,
        v = y / S,
        ci = Math.floor(u * N),
        cj = Math.floor(v * N);
      let d1 = 9,
        d2 = 9;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const ii = ci + di,
            jj = cj + dj,
            wi = ((ii % N) + N) % N,
            wj = ((jj % N) + N) % N,
            p = pts[wj * N + wi],
            px = p[0] + (ii - wi) / N,
            py = p[1] + (jj - wj) / N,
            dd = hypot(u - px, v - py);
          if (dd < d1) {
            d2 = d1;
            d1 = dd;
          } else if (dd < d2) d2 = dd;
        }
      const e = (d2 - d1) * N,
        k = Math.pow(max(0, 1 - e / 0.35), 2.2),
        b = 255 * k,
        i = (y * S + x) * 4;
      d[i] = b * 0.8;
      d[i + 1] = b * 0.95;
      d[i + 2] = b;
      d[i + 3] = 255;
    }
  c.putImageData(img, 0, 0);
  t.update();
  t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
  t.anisotropicFilteringLevel = 4;
  return t;
};

const smooth = (u) => u * u * (3 - 2 * u);
const ring = (cx, y, cz, r, n = 64) =>
  Array.from(
    { length: n + 1 },
    (_, i) => new Vector3(cx + cos((i / n) * PI * 2) * r, y, cz + sin((i / n) * PI * 2) * r)
  );

/* Mission keyframes relative to the target (x,z in m; y absolute, or g = metres above the seabed) */
const MISSION = [
  { t: 0, x: -2400, y: 150, z: 1700, ph: "Approche aérienne" },
  { t: 6, x: -650, y: 85, z: 500, ph: "Surveillance aérienne" },
  { t: 10, x: -140, y: 25, z: 90, ph: "Descente vers la surface" },
  { t: 13, x: -70, y: -14, z: 40, ph: "Plongée" },
  { t: 17, x: -45, g: 25, z: 25, ph: "Inspection de l'herbier", sc: 1 },
  { t: 23, x: 70, g: 25, z: 55, sc: 1 },
  { t: 29, x: 60, g: 25, z: -60, sc: 1 },
  { t: 34, x: -20, g: 24, z: -20, ph: "Pollution détectée", sc: 1 },
  { t: 37, x: -20, g: 24, z: -20, ph: "Validation opérateur", val: 1 },
  { t: 41, x: -100, g: 22, z: -90, ph: "Épandage ciblé", sp: 1 },
  { t: 45, x: 100, g: 22, z: -90, sp: 1 },
  { t: 48, x: 100, g: 22, z: -40, sp: 1 },
  { t: 52, x: -100, g: 22, z: -40, sp: 1 },
  { t: 54, x: -100, g: 22, z: -40, ph: "Vérification" },
  { t: 62, x: 0, y: 80, z: 0, ph: "Retour" },
];
const RET = MISSION.length - 2;

function Twin3DView({
  telemetry,
  trail,
  alerts,
  posidoniaSites,
  missions,
  focusTarget,
  wsConnected,
  autoGeolocate,
  onToggleAutoGeolocate,
  onTriggerGeolocate,
  onManualMoveDrone,
  lastGeolocEvent,
}) {
  const canvasRef = useRef(null);
  const R = useRef({
    uwMode: true,
    follow: true,
    zoom: 1,
    al: [],
    sites: [],
    dets: [],
    seen: new Set(),
    mission: { on: false },
  }).current;
  const reticles = useRef([]);

  const [terrainReady, setTerrainReady] = useState(false);
  const [follow, setFollow] = useState(true);
  const [fps, setFps] = useState(60);
  const [uw, setUw] = useState(true);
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
  const [showLeftHud, setShowLeftHud] = useState(false);
  const [showRightHud, setShowRightHud] = useState(false);

  const onManualMoveRef = useRef(onManualMoveDrone);
  useEffect(() => {
    onManualMoveRef.current = onManualMoveDrone;
  }, [onManualMoveDrone]);

  useEffect(() => {
    R.follow = follow;
  }, [follow]);
  useEffect(() => {
    R.tele = telemetry?.drone;
  }, [telemetry]);
  useEffect(() => {
    R.uwMode = uwMode;
    R.zone = null;
  }, [uwMode]);
  useEffect(() => {
    R.showScan = showScan;
    [R.markDisc, R.heatDisc].forEach((m) => m?.setEnabled(showScan));
  }, [showScan]);

  /* ================= Scene ================= */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new Engine(canvas, true, {
      antialias: true,
      powerPreference: "high-performance",
      stencil: false,
    });
    // Native crisp rendering (<= 2x DPI) so 3D scene & components are razor sharp
    engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 2));

    const scene = new Scene(engine);
    R.scene = scene;
    scene.skipPointerMovePicking = true;
    scene.fogMode = Scene.FOGMODE_EXP2;
    scene.shadowsEnabled = false;

    const initP = gct();
    const camera = new ArcRotateCamera("cam", -PI / 3, 1.42, 130, new Vector3(initP.x, -35, initP.z), scene);
    camera.attachControl(canvas, true);
    camera.minZ = 2;
    camera.maxZ = 60000;
    camera.wheelDeltaPercentage = 0.02;
    camera.upperBetaLimit = PI - 0.12;
    camera.lowerRadiusLimit = 40;
    camera.upperRadiusLimit = 26000;
    R.camera = camera;

    // Golden-hour light (above water) -> steep blue-green light (underwater)
    const hemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), scene);
    hemi.diffuse = new Color3(0.8, 0.9, 1);
    hemi.groundColor = new Color3(0.3, 0.45, 0.5);
    const sunDir = new Vector3(-0.7, -0.3, -0.55).normalize();
    const uwSunDir = new Vector3(-0.22, -1, -0.18).normalize();
    const tmpDir = new Vector3();
    const sunAir = new Color3(1, 0.76, 0.5),
      sunUw = new Color3(0.55, 0.92, 1);
    const sun = new DirectionalLight("sun", sunDir.clone(), scene);
    sun.diffuse = sunAir.clone();

    // Sky dome with a graded horizon + sun disc
    const skyTex = new DynamicTexture("skyTex", { width: 4, height: 512 }, scene, false);
    const sc = skyTex.getContext(),
      gr = sc.createLinearGradient(0, 0, 0, 512);
    [
      [0, "#04122a"],
      [0.3, "#0f3a63"],
      [0.43, "#4f86a8"],
      [0.485, "#f2b57c"],
      [0.5, "#ffe0b0"],
      [0.515, "#2a4a58"],
      [1, "#04141c"],
    ].forEach(([o, c]) => gr.addColorStop(o, c));
    sc.fillStyle = gr;
    sc.fillRect(0, 0, 4, 512);
    skyTex.update();
    const sky = MeshBuilder.CreateSphere(
      "sky",
      { diameter: 44000, segments: 16, sideOrientation: Mesh.BACKSIDE },
      scene
    );
    const skyMat = new StandardMaterial("skyMat", scene);
    skyMat.disableLighting = true;
    skyMat.emissiveTexture = skyTex;
    skyMat.fogEnabled = false;
    sky.material = skyMat;
    sky.infiniteDistance = true;

    const sunDisc = MeshBuilder.CreateDisc("sunDisc", { radius: 900, tessellation: 32 }, scene);
    sunDisc.position = sunDir.scale(-19000);
    sunDisc.billboardMode = Mesh.BILLBOARDMODE_ALL;
    const sdm = new StandardMaterial("sdm", scene);
    sdm.disableLighting = true;
    sdm.emissiveColor = new Color3(3, 2.3, 1.5);
    sdm.fogEnabled = false;
    sunDisc.material = sdm;

    // Water surface (seen from above AND from below)
    const water = MeshBuilder.CreateGround(
      "water",
      { width: TERRAIN_CONFIG.width, height: TERRAIN_CONFIG.height, subdivisions: 1 },
      scene
    );
    water.position.y = TERRAIN_CONFIG.seaLevelY;
    water.isPickable = false;
    const wm = new StandardMaterial("waterMat", scene);
    wm.diffuseColor = new Color3(0.1, 0.6, 0.7);
    wm.emissiveColor = new Color3(0.05, 0.32, 0.4);
    wm.specularColor = new Color3(1, 0.95, 0.85);
    wm.specularPower = 90;
    wm.alpha = 0.5;
    wm.backFaceCulling = false;
    wm.bumpTexture = noiseBump(scene);
    wm.bumpTexture.uScale = wm.bumpTexture.vScale = 160;
    water.material = wm;
    R.waterBump = wm.bumpTexture;

    // Seabed: heightmap low-passed, coloured by depth, sand ripples (normal map) + animated caustics
    const tm = new StandardMaterial("seabedMat", scene);
    tm.specularColor = new Color3(0.03, 0.03, 0.03);
    tm.emissiveColor = new Color3(0.1, 0.14, 0.14);
    tm.diffuseTexture = sandTexture(scene);
    tm.diffuseTexture.uScale = tm.diffuseTexture.vScale = 300;
    tm.bumpTexture = sandBump(scene);
    tm.bumpTexture.uScale = tm.bumpTexture.vScale = 380;
    tm.bumpTexture.level = 0.75;

    const makeCausMat = (name, tex, scale) => {
      const cmat = new StandardMaterial(name, scene);
      cmat.disableLighting = true;
      cmat.emissiveTexture = tex;
      tex.uScale = tex.vScale = scale;
      cmat.alphaMode = Engine.ALPHA_ADD;
      cmat.alpha = 0.55;
      cmat.backFaceCulling = false;
      cmat.zOffset = -2;
      return cmat;
    };

    const img = new Image();
    img.onload = () => {
      const c1 = document.createElement("canvas"),
        c2 = document.createElement("canvas");
      c1.width = c1.height = 64;
      c2.width = c2.height = 256;
      const x1 = c1.getContext("2d"),
        x2 = c2.getContext("2d");
      x1.imageSmoothingQuality = x2.imageSmoothingQuality = "high";
      x1.drawImage(img, 0, 0, 64, 64);
      x2.drawImage(c1, 0, 0, 256, 256);
      MeshBuilder.CreateGroundFromHeightMap(
        "terrain",
        c2.toDataURL(),
        {
          width: TERRAIN_CONFIG.width,
          height: TERRAIN_CONFIG.height,
          subdivisions: min(TERRAIN_CONFIG.subdivisions, 256),
          minHeight: TERRAIN_CONFIG.minHeight,
          maxHeight: TERRAIN_CONFIG.maxHeight,
          onReady: (g) => {
            const P = g.getVerticesData(VertexBuffer.PositionKind),
              col = new Float32Array((P.length / 3) * 4);
            for (let i = 0; i < P.length / 3; i++) {
              const x = P[i * 3],
                y = P[i * 3 + 1],
                z = P[i * 3 + 2];
              const n = 0.5 + 0.5 * sin(x * 0.0021 + 1.3) * sin(z * 0.0017 + 0.4),
                n2 = 0.5 + 0.5 * sin(x * 0.0063) * cos(z * 0.0051);
              const dpt = max(0, min(1, -y / 120)),
                k = Math.pow(dpt, 0.9);
              let r = y > 0 ? 0.88 : 0.95 + (0.1 - 0.95) * k,
                gg = y > 0 ? 0.8 : 0.9 + (0.45 - 0.9) * k,
                b = y > 0 ? 0.6 : 0.74 + (0.5 - 0.74) * k;
              if (y <= 0 && dpt > 0.04 && dpt < 0.6) {
                const m = 0.35 * n2;
                r += (0.1 - r) * m;
                gg += (0.4 - gg) * m;
                b += (0.22 - b) * m;
              }
              const v = 0.88 + 0.24 * n;
              col.set([r * v, gg * v, b * v, 1], i * 4);
            }
            g.setVerticesData(VertexBuffer.ColorKind, col);
            g.material = tm;
            g.freezeWorldMatrix();
            g.isPickable = false;
            R.terrain = g;

            // Caustic overlays: two additive layers drifting in opposite directions.
            // Vertex alpha fades them out on land / in the deep so they only light the lit seabed.
            const cA = g.clone("causA");
            cA.makeGeometryUnique();
            const cc = new Float32Array((P.length / 3) * 4);
            for (let i = 0; i < P.length / 3; i++) {
              const y = P[i * 3 + 1],
                topFade = max(0, min(1, (-y - 1) / 8)),
                deepFade = 1 - 0.85 * max(0, min(1, (-y - 40) / 80));
              cc.set([1, 1, 1, topFade * deepFade], i * 4);
            }
            cA.setVerticesData(VertexBuffer.ColorKind, cc);
            cA.hasVertexAlpha = true;
            cA.position.y = 0.35;
            cA.isPickable = false;
            cA.material = makeCausMat("causMatA", causticTexture(scene, 3), 260);
            const cB = cA.clone("causB");
            cB.position.y = 0.5;
            cB.material = makeCausMat("causMatB", causticTexture(scene, 7), 170);
            R.caus = [cA, cB];

            setTerrainReady(true);
          },
        },
        scene
      );
    };
    img.src = "/assets/heightmap.png";

    // Cinematic grade (sharp MSAA 4x without blur)
    const pipe = new DefaultRenderingPipeline("pipe", true, scene, [camera]);
    pipe.samples = 4;
    pipe.fxaaEnabled = false;
    pipe.bloomEnabled = true;
    pipe.bloomThreshold = 0.86;
    pipe.bloomWeight = 0.34;
    pipe.bloomKernel = 24;
    pipe.bloomScale = 0.4;
    pipe.sharpenEnabled = true;
    pipe.sharpen.edgeAmount = 0.22;
    pipe.grainEnabled = true;
    pipe.grain.intensity = 4;
    pipe.grain.animated = true;
    const ip = pipe.imageProcessing;
    ip.toneMappingEnabled = true;
    ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = 1.32;
    ip.contrast = 1.08;
    ip.vignetteEnabled = true;
    ip.vignetteWeight = 0.9;
    ip.vignetteColor = new Color4(0, 0, 0, 0);

    // Seagrass + kelp materials / meshes (thin instances)
    const bm = makeBladeMat("bladeMat", scene, 0.42);
    const km = makeBladeMat("kelpMat", scene, 0.13);
    const pm = makeBladeMat("posiMat", scene, 0.2, "posi");
    R.bladeMats = [bm, km, pm];
    R.posi = makePosidoniaMesh(scene);
    R.posi.material = pm;
    R.rhizome = makeRhizomeMesh(scene);
    R.blades = makeBladeMesh(scene);
    R.blades.material = bm;
    R.blades.isPickable = false;
    R.kelp = makeKelpMesh(scene);
    R.kelp.material = km;
    R.kelp.isVisible = false;

    // Decor meshes (instanced): plate corals, rocks, boulders, urchins, fish
    R.coralMesh = makeCoralMesh(scene);
    R.tubeMesh = makeTubeSpongeMesh(scene);
    R.branchMesh = makeBranchCoralMesh(scene);
    R.bubbleMesh = makeBubbleCoralMesh(scene);
    R.rockMesh = makeRockMesh(scene);
    R.boulderMesh = makeBoulderMesh(scene);
    R.urchinMesh = makeUrchinMesh(scene);
    R.fishMesh = makeFishMesh(scene);

    // God rays
    const shaftTex = new DynamicTexture("shaft", { width: 64, height: 256 }, scene, true),
      sx = shaftTex.getContext();
    for (let y = 0; y < 256; y++) {
      const g = sx.createLinearGradient(0, 0, 64, 0),
        a = (1 - y / 256) * 0.55;
      g.addColorStop(0, "rgba(255,255,255,0)");
      g.addColorStop(0.5, `rgba(255,255,255,${a})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      sx.fillStyle = g;
      sx.fillRect(0, y, 64, 1);
    }
    shaftTex.update();
    shaftTex.hasAlpha = true;
    const shm = new StandardMaterial("shaftMat", scene);
    shm.diffuseTexture = shaftTex;
    shm.useAlphaFromDiffuseTexture = true;
    shm.disableLighting = true;
    shm.emissiveColor = new Color3(0.6, 0.95, 1);
    shm.alphaMode = Engine.ALPHA_ADD;
    shm.backFaceCulling = false;
    shm.fogEnabled = false;
    shm.alpha = 0.25;
    R.shm = shm;
    R.shafts = new TransformNode("shafts", scene);
    R.shaftPl = [];
    for (let i = 0; i < 14; i++) {
      const pl = MeshBuilder.CreatePlane("sh" + i, { width: 60 + (i % 5) * 32, height: 460 }, scene);
      pl.material = shm;
      pl.billboardMode = Mesh.BILLBOARDMODE_Y;
      pl.position.set(cos(i * 2.4) * (50 + i * 26), -200, sin(i * 2.4) * (50 + i * 26));
      pl.parent = R.shafts;
      pl.isPickable = false;
      R.shaftPl.push(pl);
    }
    R.shafts.setEnabled(false);
    R.pool = [];

    // Drone: user's GLB if it is a detailed model, otherwise procedural quadcopter
    const root = new TransformNode("droneRoot", scene);
    root.scaling.setAll(DRONE_CONFIG.scale);
    root.position.set(initP.x, -35, initP.z);
    R.wm = wm;
    R.drone = root;
    R.target = new Vector3(initP.x, -35, initP.z);
    R.rotors = [];
    const buildProcedural = () => {
      const dark = new StandardMaterial("dk", scene);
      dark.diffuseColor = new Color3(0.1, 0.12, 0.14);
      dark.specularPower = 64;
      const body = MeshBuilder.CreateBox("body", { width: 0.7, height: 0.22, depth: 1.1 }, scene);
      body.material = dark;
      body.parent = root;
      [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ].forEach(([sx, sz], i) => {
        const arm = MeshBuilder.CreateBox("arm", { width: 1.2, height: 0.06, depth: 0.1 }, scene);
        arm.position.set(sx * 0.55, 0, sz * 0.55);
        arm.rotation.y = sx * sz * 0.785;
        arm.material = dark;
        arm.parent = root;
        const rotor = MeshBuilder.CreateDisc("rotor", { radius: 0.42, tessellation: 24 }, scene);
        const rm = new StandardMaterial("rm" + i, scene);
        rm.emissiveColor = new Color3(0.2, 0.3, 0.35);
        rm.alpha = 0.3;
        rm.backFaceCulling = false;
        rotor.material = rm;
        rotor.rotation.x = PI / 2;
        rotor.position.set(sx * 1, 0.14, sz * 1);
        rotor.parent = root;
        R.rotors.push(rotor);
        const led = MeshBuilder.CreateSphere("led", { diameter: 0.1 }, scene),
          lm = new StandardMaterial("lm" + i, scene);
        lm.disableLighting = true;
        lm.emissiveColor = sz > 0 ? new Color3(0.2, 3, 0.6) : new Color3(3, 0.2, 0.2);
        led.material = lm;
        led.position.set(sx * 1, -0.05, sz * 1);
        led.parent = root;
      });
      const eye = MeshBuilder.CreateSphere("eye", { diameter: 0.28 }, scene),
        em = new StandardMaterial("em", scene);
      em.disableLighting = true;
      em.emissiveColor = new Color3(0.2, 2.4, 2.8);
      eye.material = em;
      eye.position.set(0, -0.2, 0.35);
      eye.parent = root;
    };
    SceneLoader.ImportMeshAsync("", "/models/", "drone.glb", scene)
      .then((r) => {
        const v = r.meshes.reduce((s, m) => s + (m.getTotalVertices?.() || 0), 0);
        if (v < 100) {
          r.meshes.forEach((m) => m.dispose());
          buildProcedural();
        } else {
          r.meshes.forEach((m) => {
            if (!m.parent) m.parent = root;
          });
        }
      })
      .catch(buildProcedural);

    const halo = MeshBuilder.CreateDisc("halo", { radius: 1, tessellation: 32 }, scene),
      hm = new StandardMaterial("hm", scene);
    hm.disableLighting = true;
    hm.fogEnabled = false;
    hm.emissiveColor = new Color3(0.3, 1, 0.9);
    hm.diffuseTexture = dotTexture(scene, 0.2);
    hm.useAlphaFromDiffuseTexture = true;
    hm.alpha = 0.8;
    halo.material = hm;
    halo.billboardMode = Mesh.BILLBOARDMODE_ALL;
    halo.renderingGroupId = 1;
    R.halo = halo;

    // Scan cone, headlamp, nozzle emitter
    const scanCone = MeshBuilder.CreateCylinder(
      "scan",
      { height: 2.8, diameterTop: 0.25, diameterBottom: 2.4, tessellation: 24 },
      scene
    );
    scanCone.position.set(0, -1.55, 0.2);
    scanCone.parent = root;
    scanCone.isVisible = false;
    const scm = new StandardMaterial("scm", scene);
    scm.emissiveColor = new Color3(0.08, 0.7, 0.6);
    scm.alpha = 0.2;
    scm.backFaceCulling = false;
    scm.disableLighting = true;
    scanCone.material = scm;
    R.scan = scanCone;
    R.scanMat = scm;

    const lamp = new SpotLight("lamp", new Vector3(0, -0.3, 0.3), new Vector3(0, -1, 0.15), 1.1, 2, scene);
    lamp.diffuse = new Color3(0.6, 0.95, 1);
    lamp.range = 500;
    lamp.intensity = 0;
    lamp.parent = root;
    R.lamp = lamp;

    const glow = new PointLight("glow", new Vector3(0, 0.6, 0), scene);
    glow.diffuse = new Color3(0.5, 0.95, 1);
    glow.range = 220;
    glow.intensity = 0;
    glow.parent = root;
    R.glow = glow;

    const nz = MeshBuilder.CreateBox("nozzle", { size: 0.05 }, scene);
    nz.parent = root;
    nz.position.set(0, -0.4, 0);
    nz.isVisible = false;

    // Particles
    const dot = dotTexture(scene);
    const mk = (name, cap, tex = dot) => {
      const p = new ParticleSystem(name, cap, scene);
      p.particleTexture = tex;
      p.blendMode = ParticleSystem.BLENDMODE_ADD;
      return p;
    };
    const spray = mk("spray", 900);
    spray.emitter = nz;
    Object.assign(spray, {
      minLifeTime: 0.7,
      maxLifeTime: 1.5,
      minSize: 3,
      maxSize: 9,
      minEmitPower: 25,
      maxEmitPower: 55,
      emitRate: 0,
      gravity: new Vector3(0, -8, 0),
    });
    spray.direction1 = new Vector3(-0.25, -1, -0.25);
    spray.direction2 = new Vector3(0.25, -1, 0.25);
    spray.color1 = new Color4(0.8, 0.45, 1, 0.9);
    spray.color2 = new Color4(0.3, 0.9, 1, 0.8);
    spray.colorDead = new Color4(0.4, 0.3, 1, 0);
    spray.start();
    R.spray = spray;

    // Marine snow / suspended particles (denser, finer than before)
    const snow = mk("snow", 1400);
    snow.emitter = new Vector3();
    Object.assign(snow, {
      minLifeTime: 6,
      maxLifeTime: 12,
      minSize: 0.5,
      maxSize: 1.6,
      emitRate: 0,
      minEmitPower: 0.2,
      maxEmitPower: 1.5,
    });
    snow.createBoxEmitter(
      new Vector3(0.03, 0.06, 0.03),
      new Vector3(-0.03, 0.02, -0.03),
      new Vector3(-240, -100, -240),
      new Vector3(240, 100, 240)
    );
    snow.color1 = new Color4(0.75, 0.97, 1, 0.4);
    snow.color2 = new Color4(0.55, 0.85, 0.95, 0.22);
    snow.colorDead = new Color4(0, 0, 0, 0);
    snow.start();
    R.snow = snow;

    const splash = mk("splash", 400);
    splash.emitter = new Vector3();
    R.splashPos = splash.emitter;
    Object.assign(splash, {
      minLifeTime: 0.8,
      maxLifeTime: 1.8,
      minSize: 4,
      maxSize: 14,
      emitRate: 0,
      manualEmitCount: 0,
      gravity: new Vector3(0, -45, 0),
      minEmitPower: 25,
      maxEmitPower: 60,
    });
    splash.direction1 = new Vector3(-0.6, 1, -0.6);
    splash.direction2 = new Vector3(0.6, 1.4, 0.6);
    splash.color1 = new Color4(1, 1, 1, 0.9);
    splash.color2 = new Color4(0.7, 0.9, 1, 0.8);
    splash.colorDead = new Color4(1, 1, 1, 0);
    splash.start();
    R.splash = splash;
    R.dot = dot;

    R.alertsGroup = new TransformNode("alerts", scene);
    R.missionsGroup = new TransformNode("missions", scene);
    R.pSystems = [];

    // Shift + Click on water/terrain flies the drone to any part of the Gabes coast
    scene.onPointerObservable.add((pointerInfo) => {
      if (pointerInfo.type === 1 && pointerInfo.event.shiftKey) {
        const pick = scene.pick(scene.pointerX, scene.pointerY);
        if (pick?.hit && pick.pickedPoint && onManualMoveRef.current) {
          const gps = sceneToGps(pick.pickedPoint.x, R.tele?.alt_m ?? 40, pick.pickedPoint.z);
          onManualMoveRef.current({
            lat: gps.lat,
            lon: gps.lon,
            alt_m: R.tele?.alt_m ?? 40,
            phase: "Navigation Manuelle Côte Gabès",
          });
        }
      }
    });

    /* ---- Mission director ---- */
    const startMission = () => {
      const site = R.sites.find((s) => s.status === "infected") || R.sites[0];
      const T = site ? { x: site.x, z: site.z } : { x: gct().x, z: gct().z };
      const seabed = (x, z) => {
        const h = R.terrain?.getHeightAtCoordinates(x, z);
        return Number.isFinite(h) ? h : -40;
      };
      const ks = MISSION.map((k) => {
        const x = T.x + k.x,
          z = T.z + k.z;
        return { ...k, X: x, Z: z, Y: k.g != null ? seabed(x, z) + k.g : k.y };
      });
      Object.assign(R.mission, { on: true, t: 0, ks, hold: false, validated: false, spray: false, last: null });
      if (R.uwMode) R.mission.t = 12.5;
      R.seen.clear();
      setLog([]);
      setFollow(true);
      setMissionOn(true);
    };
    const stopMission = () => {
      R.mission.on = false;
      R.mission.spray = false;
      setMissionOn(false);
      setAwaiting(false);
      setPhase("");
    };
    R.startMission = startMission;
    R.stopMission = stopMission;

    const stepMission = (dt) => {
      const m = R.mission;
      if (m.hold) return;
      m.t += dt;
      const ks = m.ks,
        end = ks[ks.length - 1].t;
      if (m.t >= end) return stopMission();
      let i = 0;
      while (i < ks.length - 2 && m.t >= ks[i + 1].t) i++;
      const a = ks[i],
        b = ks[i + 1],
        u = smooth((m.t - a.t) / (b.t - a.t));
      const p = new Vector3(a.X + (b.X - a.X) * u, a.Y + (b.Y - a.Y) * u, a.Z + (b.Z - a.Z) * u);
      const d = p.subtract(R.drone.position);
      if (hypot(d.x, d.z) > 0.05) {
        R.drone.rotation.y += ((atan2(d.x, d.z) - R.drone.rotation.y + PI * 3) % (PI * 2) - PI) * 0.08;
      }
      R.drone.position.copyFrom(p);
      R.target.copyFrom(p);
      const lbl = ks
        .slice(0, i + 1)
        .reverse()
        .find((k) => k.ph)?.ph;
      setPhase((old) => (old === lbl ? old : lbl));
      m.spray = !!a.sp && !!b.sp ? true : !!a.sp;
      m.scan = !!a.sc;
      if (b.val && !m.validated && m.t >= b.t - 0.05) {
        m.hold = true;
        setAwaiting(true);
      }
    };
    R.decide = (ok) => {
      const m = R.mission;
      m.validated = true;
      m.hold = false;
      setAwaiting(false);
      if (ok) {
        m.t += 0.1;
      } else {
        m.t = m.ks[RET].t;
        m.spray = false;
      }
    };

    /* ---- Render loop ---- */
    const V1 = new Vector3(),
      V2 = new Vector3(),
      Q1 = new Quaternion(),
      M1 = new Matrix();
    let frames = 0,
      lastTick = performance.now(),
      uwK = 1,
      prevY = -35,
      senseAcc = 0,
      clock = 0;
    const aeroFog = new Color3(0.62, 0.74, 0.82),
      uwFogShallow = new Color3(0.1, 0.58, 0.68),
      uwFogDeep = new Color3(0.03, 0.22, 0.34),
      uwFog = new Color3(),
      tmpFog = new Color3(),
      wmAir = new Color3(0.05, 0.32, 0.4),
      wmUw = new Color3(0.16, 0.62, 0.72);

    engine.runRenderLoop(() => {
      const dt = min(engine.getDeltaTime() / 1000, 0.05),
        t = performance.now() / 1000;
      clock += dt;
      senseAcc += dt;

      if (R.mission.on) {
        stepMission(dt);
      } else {
        // Smooth flight toward live telemetry / manual target
        R.drone.position = Vector3.Lerp(R.drone.position, R.target, 0.16);
      }

      const dp = R.drone.position;
      R.waterBump.uOffset = t * 0.004;
      R.waterBump.vOffset = t * 0.003;
      R.halo.position.copyFrom(dp);
      R.halo.scaling.setAll(max(6, Vector3.Distance(camera.position, dp) * 0.03));
      R.rotors.forEach((r, i) => (r.rotation.y += (i % 2 ? 1 : -1) * 1.8));
      if ((prevY > 0 && dp.y <= 0) || (prevY <= 0 && dp.y > 0)) {
        R.splashPos.set(dp.x, 0.5, dp.z);
        R.splash.manualEmitCount = 160;
      }
      prevY = dp.y;

      // Camera
      const m = R.mission;
      if (R.follow) {
        camera.target = Vector3.Lerp(camera.target, dp, 0.14);
        const under = dp.y < 0,
          wantR = (under ? 120 : m.on ? 260 : 300) * (R.zoom || 1),
          wantB = under ? 1.42 : 1.12;
        if (m.on) {
          camera.alpha += dt * 0.07;
          camera.radius += (wantR - camera.radius) * 0.015;
          camera.beta += (wantB - camera.beta) * 0.015;
        } else if ((under ? "u" : "a") !== R.zone) {
          R.zone = under ? "u" : "a";
          camera.radius = wantR;
          camera.beta = wantB;
        }
      }

      if (R.follow && dp.y < -2) {
        const minB = Math.acos(max(-1, min(1, (-4 - dp.y) / camera.radius)));
        if (camera.beta < minB) camera.beta += (minB - camera.beta) * 0.1;
      }

      const camUw = camera.position.y < -1.5;
      const dk = max(0, min(1, -camera.position.y / 110)); // 0 shallow .. 1 deep

      // Water surface: translucent when looking down at the drone, bright teal "ceiling" when looking up from below
      const wTarget = camUw ? 0.8 : dp.y < 0 ? 0.1 : 0.5;
      R.wm.alpha += (wTarget - R.wm.alpha) * 0.1;
      Color3.LerpToRef(wmAir, wmUw, uwK, R.wm.emissiveColor);

      // Atmosphere: ease between air and water, water gets darker and bluer with depth
      uwK += ((camUw ? 1 : 0) - uwK) * min(1, dt * 3);
      const uwDensity = 0.0017 + dk * 0.0006;
      scene.fogDensity = LOOK_CONFIG.fogDensity + (uwDensity - LOOK_CONFIG.fogDensity) * uwK;
      Color3.LerpToRef(uwFogShallow, uwFogDeep, dk, uwFog);
      Color3.LerpToRef(aeroFog, uwFog, uwK, tmpFog);
      scene.fogColor = tmpFog;
      scene.clearColor.set(tmpFog.r, tmpFog.g, tmpFog.b, 1);

      // Light: low golden sun in air -> steep blue-green shafts underwater (lights ripples, rocks, corals)
      Vector3.LerpToRef(sunDir, uwSunDir, uwK, tmpDir);
      sun.direction.copyFrom(tmpDir.normalize());
      Color3.LerpToRef(sunAir, sunUw, uwK, sun.diffuse);
      sun.intensity = (1.6 - 0.8 * uwK) * (1 - 0.45 * dk * uwK);
      hemi.intensity = 1.3 - 0.3 * uwK;
      ip.vignetteWeight = 0.9 + uwK * 0.6;
      R.bladeMats.forEach((mm) => {
        mm.setFloat("time", t);
        mm.setFloat("fogDensity", scene.fogDensity);
        mm.setColor3("fogColor", tmpFog);
      });

      if (camUw !== R.uw) {
        R.uw = camUw;
        setUw(camUw);
        snow.emitRate = camUw ? 420 : 0;
        R.shafts.setEnabled(camUw);
      }
      if (camUw) {
        snow.emitter.copyFrom(camera.position);
        R.shafts.position.x += (dp.x - R.shafts.position.x) * 0.02;
        R.shafts.position.z += (dp.z - R.shafts.position.z) * 0.02;
        // shimmering god rays
        R.shm.alpha = (0.2 + 0.07 * sin(t * 0.6)) * (1 - 0.6 * dk);
        R.shaftPl.forEach((pl, i) => {
          pl.scaling.x = 1 + 0.22 * sin(t * 0.45 + i * 1.7);
        });
      }

      // Caustics drift (only while underwater)
      if (R.caus) {
        const on = uwK > 0.03;
        R.caus.forEach((c, i) => {
          c.setEnabled(on);
          if (!on) return;
          const tx = c.material.emissiveTexture;
          tx.uOffset = i ? -t * 0.008 : t * 0.01;
          tx.vOffset = i ? t * 0.011 : t * 0.007;
          c.material.alpha = (i ? 0.4 : 0.55) * uwK;
        });
      }

      // Floating plastic + fish schools
      if (frames % 2 === 0) {
        if (R.deb?.mesh) {
          R.deb.items.forEach((o, i) => {
            V1.set(o.s * 2.2, o.s * 0.25, o.s * 1.4);
            Quaternion.FromEulerAnglesToRef(sin(t + o.ph) * 0.3, o.ph + t * 0.1, cos(t * 0.8 + o.ph) * 0.3, Q1);
            V2.set(o.x, 0.8 + sin(t * 1.3 + o.ph) * 0.5, o.z);
            Matrix.ComposeToRef(V1, Q1, V2, M1);
            R.deb.mesh.thinInstanceSetMatrixAt(i, M1, false);
          });
          R.deb.mesh.thinInstanceBufferUpdated("matrix");
        }
        if (R.fish && (camUw || dp.y < 0)) {
          R.fish.items.forEach((f, i) => {
            const th = f.a + f.sp * t;
            V2.set(f.cx + cos(th) * f.r, f.cy + sin(t * 0.9 + f.ph) * 3, f.cz + sin(th) * f.r);
            Quaternion.FromEulerAnglesToRef(0, -th - PI / 2, sin(t * 6 + f.ph) * 0.15, Q1);
            V1.set(f.len, f.len, f.len);
            Matrix.ComposeToRef(V1, Q1, V2, M1);
            R.fish.mesh.thinInstanceSetMatrixAt(i, M1, false);
          });
          R.fish.mesh.thinInstanceBufferUpdated("matrix");
        }
      }

      // Sensors + AI detections (3 Hz)
      if (senseAcc > 0.3) {
        senseAcc = 0;
        const sim = sense(dp, R.al, t),
          tel = R.tele?.sensors;
        setSensors(tel ? { ...sim, ...tel } : sim);
        const spraying = m.on ? m.spray : !!R.tele?.spraying;
        const insideHealthy = R.sites.some(
          (s) => s.status === "healthy" && hypot(dp.x - s.x, dp.z - s.z) < s.r + 12
        );
        const open = spraying && !insideHealthy,
          ns = open ? "open" : spraying ? "blocked" : "off";
        if (ns !== R.ns) {
          R.ns = ns;
          setNozzle(ns);
        }
        spray.emitRate = open ? 500 : 0;
        const inspect = dp.y < 8 && !open;
        scanCone.isVisible = inspect;
        lamp.intensity = dp.y < 8 ? 3 : 0;
        R.glow.intensity = dp.y < 8 ? 2.2 : 0;
        const nearAll = R.sites
          .map((s) => ({ s, d: hypot(dp.x - s.x, dp.z - s.z) }))
          .filter((o) => o.d < 650)
          .sort((a, b) => a.d - b.d);
        let cp = 0,
          cc = 0;
        R.sites.forEach((s) => {
          if (hypot(dp.x - s.x, dp.z - s.z) < 450) {
            if (s.species === "posidonie") cp += s.r * s.r;
            else cc += s.r * s.r;
          }
        });
        const ck = Math.round(cp) + "|" + Math.round(cc);
        if (ck !== R.ck) {
          R.ck = ck;
          setCover(cp + cc ? { p: cp / (cp + cc), c: cc / (cp + cc) } : null);
        }
        if (R.build && R.focus && clock - (R.lastB || 0) > 2 && hypot(dp.x - R.focus.x, dp.z - R.focus.z) > 300) {
          R.lastB = clock;
          R.build();
        }
        const gk = nearAll.slice(0, 3).map((o) => o.s.id).join("|") + Math.round(clock);
        if (gk !== R.gk) {
          R.gk = gk;
          setGeo(
            nearAll.slice(0, 3).map(({ s, d }) => ({
              id: s.id,
              lat: s.lat,
              lon: s.lon,
              depth: s.depth,
              species: s.species,
              status: s.status,
              d,
            }))
          );
        }
        const found = [];
        const consider = (id, label, c, x, y, z, r, sev) => {
          const d = hypot(dp.x - x, dp.y - y, dp.z - z);
          if (d < 450 + r && dp.y < 130) found.push({ id, label, c, pos: new Vector3(x, y, z), d, sev });
        };
        R.al.forEach((a) => consider(a.id, KINDS[a.kind].label, KINDS[a.kind].c, a.x, a.y, a.z, a.r, a.sev));
        R.sites.forEach((s) =>
          consider(
            "S" + s.id,
            `${SPECIES[s.species].label} ${Math.round(s.conf * 100)} % · ${STATUS_FR[s.status] || s.status}`,
            s.status === "healthy" ? SPECIES[s.species].c : PLANT[s.status].c,
            s.x,
            s.y,
            s.z,
            s.r
          )
        );
        const nearClumps = (R.clumps || [])
          .map((cl) => ({ cl, d: hypot(dp.x - cl.x, dp.y - (cl.y + 6), dp.z - cl.z) }))
          .filter((o) => o.d < 450 + o.cl.r && dp.y < 130)
          .sort((a, b) => a.d - b.d)
          .slice(0, 2);
        nearClumps.forEach(({ cl, d }) =>
          found.push({
            id: "C" + cl.id,
            label: `posidonia ${cl.conf.toFixed(2)}`,
            c: [0.18, 0.92, 0.32],
            pos: new Vector3(cl.x, cl.y + 6, cl.z),
            d,
          })
        );
        const T = tel?.temp_c ?? sim.temp_c;
        if (T >= 28 && dp.y < 8)
          found.push({
            id: "HEAT",
            label: `Stress thermique ${T.toFixed(1)} °C`,
            c: [1, 0.45, 0.15],
            pos: dp.clone().add(new Vector3(0, -30, 0)),
            d: 0,
          });
        found.sort((a, b) => a.d - b.d);
        R.dets = found.slice(0, 5);
        const key = R.dets.map((d) => d.id).join("|");
        if (key !== R.detKey) {
          R.detKey = key;
          setDets(R.dets.map(({ id, label, c, d }) => ({ id, label, c, d })));
        }
        const fresh = R.dets.filter((d) => !R.seen.has(d.id));
        if (fresh.length) {
          fresh.forEach((d) => R.seen.add(d.id));
          setLog((l) => [...fresh.map((d) => ({ id: d.id + clock, msg: d.label, c: d.c })), ...l].slice(0, 6));
        }
      }

      // Reticles follow detections on screen
      const W = engine.getRenderWidth(),
        H = engine.getRenderHeight(),
        vp = camera.viewport.toGlobal(W, H),
        tm2 = scene.getTransformMatrix();
      reticles.current.forEach((el, i) => {
        const d = R.dets[i];
        if (!el) return;
        if (!d) {
          el.style.opacity = 0;
          return;
        }
        const s = Vector3.Project(d.pos, Matrix.IdentityReadOnly, tm2, vp);
        const ok = s.z > 0 && s.z < 1 && s.x > 0 && s.x < W && s.y > 0 && s.y < H;
        el.style.opacity = ok ? 1 : 0;
        if (ok) el.style.transform = `translate(${(s.x * canvas.clientWidth) / W}px,${(s.y * canvas.clientHeight) / H}px)`;
      });

      scene.render();
      frames++;
      const now = performance.now();
      if (now - lastTick >= 1000) {
        const f = Math.round((frames * 1000) / (now - lastTick));
        setFps(f);
        frames = 0;
        lastTick = now;
      }
    });

    const onResize = () => engine.resize();
    window.addEventListener("resize", onResize);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    if (ro) ro.observe(canvas);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener("resize", onResize);
      pipe.dispose();
      scene.dispose();
      engine.dispose();
    };
  }, []);

  /* Keyboard manual coastal flight: WASD / Arrows + Q (dive) / E (ascend) */
  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea") return;
      const key = e.key.toLowerCase();
      if (key === "g") return;

      const d = R.tele;
      if (!d || !onManualMoveRef.current) return;

      const stepLat = 0.0014,
        stepLon = 0.0016;
      let nextLat = d.lat,
        nextLon = d.lon,
        nextAlt = d.alt_m,
        nextCap = d.cap_deg,
        moved = false;

      if (key === "w" || e.key === "ArrowUp") {
        nextLat += stepLat;
        nextCap = 0;
        moved = true;
      } else if (key === "s" || e.key === "ArrowDown") {
        nextLat -= stepLat;
        nextCap = 180;
        moved = true;
      } else if (key === "d" || e.key === "ArrowRight") {
        nextLon += stepLon;
        nextCap = 90;
        moved = true;
      } else if (key === "a" || e.key === "ArrowLeft") {
        nextLon -= stepLon;
        nextCap = 270;
        moved = true;
      } else if (key === "e") {
        nextAlt = min(d.alt_m + 15, 180);
        moved = true;
      } else if (key === "q") {
        nextAlt = max(d.alt_m - 15, -120);
        moved = true;
      }

      if (moved) {
        e.preventDefault();
        if (R.mission.on) R.stopMission();
        onManualMoveRef.current({
          lat: nextLat,
          lon: nextLon,
          alt_m: nextAlt,
          cap_deg: nextCap,
          phase: nextAlt < 0 ? "Plongée Manuelle · Inspection" : "Vol Manuel · Côte de Gabès",
        });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  /* ================= Backend telemetry -> drone (ignored while local mission is running) ================= */
  useEffect(() => {
    const d = telemetry?.drone;
    if (!R.scene || !d || R.mission.on) return;
    const pos = gpsToScene(d.lat, d.lon, d.alt_m);
    let y = pos.y;
    const gy = R.terrain?.getHeightAtCoordinates(pos.x, pos.z);
    if (R.uwMode) y = (Number.isFinite(gy) ? gy : -40) + 25;
    else if (Number.isFinite(gy)) y = max(y, gy + 22);
    R.target.set(pos.x, y, pos.z);
    R.drone.rotation.y = (d.cap_deg * PI) / 180;
  }, [telemetry, terrainReady, uwMode]);

  /* Trail (clean continuous line, ignoring large teleport jumps) */
  useEffect(() => {
    const scene = R.scene;
    if (!scene || trail.length < 2) return;
    const raw = trail.slice(-120);
    const pts = [];
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i];
      const s = gpsToScene(p.lat, p.lon, p.alt_m);
      const gy = R.terrain?.getHeightAtCoordinates(s.x, s.z);
      const py = Number.isFinite(gy) ? (R.uwMode ? gy + 25 : max(s.y, gy + 22)) : s.y;
      const v = new Vector3(s.x, py, s.z);
      if (pts.length > 0 && Vector3.Distance(pts[pts.length - 1], v) > 1200) {
        pts.length = 0; // Start fresh segment instead of drawing laser jumps
      }
      pts.push(v);
    }
    if (pts.length < 2) return;
    R.trail?.dispose();
    R.trail = MeshBuilder.CreateLines("trail", { points: pts }, scene);
    R.trail.color = new Color3(0.22, 0.88, 0.72);
    R.trail.isPickable = false;
  }, [trail, uwMode]);

  /* ================= Alerts: one visual per pollution type ================= */
  useEffect(() => {
    const scene = R.scene,
      g = R.alertsGroup;
    if (!scene || !g) return;
    g.getChildMeshes().forEach((m) => m.dispose());
    R.pSystems.forEach((p) => p.dispose());
    R.pSystems = [];
    R.deb?.mesh.dispose();
    R.deb = null;
    const mats = {},
      mat = (k, c, a, em = 0.7) =>
      (mats[k] ||= Object.assign(new StandardMaterial("am" + k, scene), {
        diffuseColor: new Color3(...c),
        emissiveColor: new Color3(...c).scale(em),
        alpha: a,
        backFaceCulling: false,
      }));
    const items = [];
    R.al = alerts.slice(0, 40).map((a) => {
      const kind = kindOf(a),
        p = gpsToScene(a.lat, a.lon, 0),
        r = max(alertRadiusMeters(a.surf), 25),
        c = KINDS[kind].c;
      const gy = R.terrain?.getHeightAtCoordinates(p.x, p.z),
        y = Number.isFinite(gy) ? gy : -30;
      const rg = MeshBuilder.CreateLines("ar", { points: ring(p.x, 3, p.z, r, 56) }, scene);
      rg.color = new Color3(...c);
      rg.parent = g;
      if (kind === "oil" || kind === "algae") {
        const d = MeshBuilder.CreateDisc("pd", { radius: r, tessellation: 48 }, scene);
        d.rotation.x = PI / 2;
        d.position.set(p.x, kind === "oil" ? 0.7 : -1.5, p.z);
        d.material = mat(kind, c, kind === "oil" ? 0.55 : 0.35, 0.8);
        d.parent = g;
      }
      if ((kind === "algae" || kind === "plume") && R.pSystems.length < 6) {
        const ps = new ParticleSystem("pl", 300, scene);
        ps.particleTexture = R.dot;
        ps.emitter = new Vector3(p.x, -2, p.z);
        ps.createBoxEmitter(
          new Vector3(0.1, -0.05, 0.1),
          new Vector3(-0.1, -0.2, -0.1),
          new Vector3(-r, -6, -r),
          new Vector3(r, 6, r)
        );
        Object.assign(ps, {
          minLifeTime: 6,
          maxLifeTime: 11,
          minSize: 30,
          maxSize: 90,
          emitRate: 30,
          minEmitPower: 1,
          maxEmitPower: 4,
        });
        ps.color1 = new Color4(c[0], c[1], c[2], 0.22);
        ps.color2 = new Color4(c[0] * 0.7, c[1], c[2] * 0.8, 0.12);
        ps.colorDead = new Color4(0, 0, 0, 0);
        ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
        ps.start();
        R.pSystems.push(ps);
      }
      if (kind === "scar") {
        const s = MeshBuilder.CreateBox("sc", { width: r * 2.4, height: 0.6, depth: 7 }, scene);
        s.position.set(p.x, y + 0.5, p.z);
        s.rotation.y = 0.5;
        s.material = mat("scar", [0.15, 0.1, 0.07], 1, 0.2);
        s.parent = g;
      }
      if (kind === "plastic") {
        for (let i = 0; i < 45; i++) {
          const q = (i * 2.399) % (PI * 2),
            rr = r * Math.sqrt((i + 1) / 45);
          items.push({ x: p.x + cos(q) * rr, z: p.z + sin(q) * rr, s: 1.5 + (i % 5) * 0.5, ph: i * 1.7 });
        }
      }
      return { id: a.id, kind, x: p.x, y: kind === "scar" ? y : 0, z: p.z, r, sev: a.sev };
    });
    if (items.length) {
      items.length = min(items.length, 400);
      const dm = MeshBuilder.CreateBox("debris", { size: 1 }, scene);
      dm.material = mat("deb", [0.95, 0.9, 0.7], 1, 0.6);
      dm.alwaysSelectAsActiveMesh = true;
      dm.thinInstanceSetBuffer("matrix", new Float32Array(items.length * 16), 16, false);
      R.deb = { mesh: dm, items };
    }
  }, [alerts, terrainReady]);

  /* ================= Meadows, kelp forest, corals, rocks, boulders, urchins, fish — streamed around the drone ================= */
  useEffect(() => {
    const scene = R.scene;
    if (!scene || !R.blades) return;
    const sites = posidoniaSites.map((s) => {
      const p = gpsToScene(s.lat, s.lon, 0),
        gy = R.terrain?.getHeightAtCoordinates(p.x, p.z);
      return {
        id: s.id,
        lat: s.lat,
        lon: s.lon,
        depth: s.depth_m,
        status: s.status,
        species: speciesOf(s),
        conf: confOf(s),
        x: p.x,
        z: p.z,
        y: Number.isFinite(gy) ? gy : -Math.abs(s.depth_m || 6) * 10,
        r: max(alertRadiusMeters(s.surf_ha || 1), 35),
      };
    });
    sites.forEach((s) => (s.T = sense(s, R.al, 0).temp_c));
    R.sites = sites;
    const M = new Matrix(),
      Q = new Quaternion(),
      V1 = new Vector3(),
      V2 = new Vector3();

    const tY = (x, z) => {
      const h = R.terrain?.getHeightAtCoordinates(x, z);
      return Number.isFinite(h) ? h : null;
    };
    const setInst = (mesh, ms, cs) => {
      mesh.thinInstanceSetBuffer("matrix", ms, 16, true);
      mesh.thinInstanceSetBuffer("instanceColor", cs, 4, true);
      mesh.thinInstanceRefreshBoundingInfo(false);
    };

    const build = () => {
      const f = R.drone.position;
      R.focus = f.clone();
      const near = sites
        .map((s) => ({ s, d: hypot(f.x - s.x, f.z - s.z) }))
        .filter((o) => o.d < 900)
        .sort((a, b) => a.d - b.d)
        .slice(0, 140)
        .map((o) => o.s);

      /* ---- Seagrass blades ---- */
      const nb = (s) => max(8, min(18, Math.round(s.r / SPECIES[s.species].bunch)));
      const total = showMeadows ? near.reduce((n, s) => n + nb(s) * SPECIES[s.species].blades, 0) : 0;
      R.blades.isVisible = total > 0;
      if (total) {
        const mats = new Float32Array(total * 16),
          cols = new Float32Array(total * 4);
        let k = 0;
        near.forEach((s) => {
          const sp = SPECIES[s.species],
            tint = TINT[s.status],
            heat = max(0, min(1, (s.T - 28) / 4)),
            hs = hash(s.id);
          for (let i = 0, n = nb(s); i < n; i++) {
            const ca = i * 2.39996 + (hs % 7),
              cr = s.r * 0.9 * Math.sqrt(frac(i * 0.618 + hs * 0.001)),
              cx = s.x + cos(ca) * cr,
              cz = s.z + sin(ca) * cr;
            for (let b = 0; b < sp.blades; b++, k++) {
              const phi = (b / sp.blades) * PI * 2 + i,
                rho = sp.rho * (0.4 + 0.6 * frac(b * 0.37 + i * 0.11)),
                h = sp.h * (0.65 + 0.5 * frac(b * 0.71 + i * 0.37));
              V1.set(h * sp.w, h, h);
              Quaternion.FromEulerAnglesToRef(0.12 + 0.25 * frac(b * 0.53 + i), PI / 2 - phi, 0, Q);
              V2.set(cx + cos(phi) * rho, s.y, cz + sin(phi) * rho);
              Matrix.ComposeToRef(V1, Q, V2, M);
              M.copyToArray(mats, k * 16);
              let c = sp.c.slice();
              if (tint) c = c.map((x, j) => x + (tint[0][j] - x) * tint[1]);
              if (heat) c = c.map((x, j) => x + ([0.8, 0.72, 0.3][j] - x) * heat * 0.8);
              const v = 0.82 + 0.3 * frac(b * 0.29 + i * 0.57);
              cols.set([c[0] * v, c[1] * v, c[2] * v, 1], k * 4);
            }
          }
        });
        R.blades.thinInstanceSetBuffer("matrix", mats, 16, true);
        R.blades.thinInstanceSetBuffer("instanceColor", cols, 4, true);
        R.blades.thinInstanceRefreshBoundingInfo(false);
      }

      /* ---- Posidonia oceanica tufts: dense clumps inside every meadow + cushion regroupements ---- */
      const posi = [],
        amb = [],
        clumps = [];
      const POSI_CAP = 4200;
      const addTuft = (x, z, seed, hf, tint, heat, dead, yMin = -120, yMax = -2) => {
        if (posi.length >= POSI_CAP) return;
        const y = tY(x, z);
        if (y == null || y > yMax || y < yMin) return;
        posi.push({ x, y, z, h: (16 + 9 * rnd(seed, 13)) * hf, yaw: rnd(seed, 17) * PI * 2, v: rnd(seed, 19), tint, heat, dead });
      };
      if (showMeadows) {
        near.slice(0, 100).forEach((s) => {
          const hs = hash(s.id) + 7,
            n = max(10, min(30, Math.round(s.r / 5))),
            tint = TINT[s.status],
            heat = max(0, min(1, (s.T - 28) / 4)),
            hf = s.status === "dead_matte" ? 0.4 : s.status === "infected" ? 0.8 : 1,
            dead = s.status === "dead_matte";
          for (let i = 0; i < n; i++) {
            const a = rnd(hs, i + 3) * PI * 2,
              rr = s.r * 0.95 * Math.sqrt(rnd(hs, i + 9)),
              x = s.x + cos(a) * rr,
              z = s.z + sin(a) * rr,
              clump = 1 + Math.floor(2 * rnd(hs, i + 23));
            for (let k = 0; k < clump; k++)
              addTuft(x + (rnd(hs, i * 5 + k + 31) - 0.5) * 5, z + (rnd(hs, i * 5 + k + 41) - 0.5) * 5, hs * 7 + i * 3.7 + k, hf, tint, heat, dead);
          }
        });
        // Dense Posidonia cushion regroupements (main mound + satellite clump like real drone imagery)
        const GC = 150,
          gx0 = Math.floor((f.x - 560) / GC),
          gx1 = Math.floor((f.x + 560) / GC),
          gz0 = Math.floor((f.z - 560) / GC),
          gz1 = Math.floor((f.z + 560) / GC);
        for (let cx = gx0; cx <= gx1; cx++)
          for (let cz = gz0; cz <= gz1; cz++) {
            if (rnd(cx * 3.1, cz * 2.3) > 0.42) continue;
            const mx = (cx + 0.15 + 0.7 * rnd(cx, cz + 5)) * GC,
              mz = (cz + 0.15 + 0.7 * rnd(cx + 5, cz)) * GC,
              g0 = tY(mx, mz);
            if (g0 == null || g0 > -5 || g0 < -75) continue;
            const mr = 8 + 5 * rnd(cx + 2, cz + 3),
              sd = cx * 197 + cz * 31;
            amb.push({ x: mx, z: mz, r: mr });
            clumps.push({ id: `${cx}_${cz}_m`, x: mx, y: g0, z: mz, r: mr + 6, conf: 0.88 + 0.1 * rnd(sd, 9) });
            const cnt = 28 + Math.floor(18 * rnd(sd, 4));
            for (let i = 0; i < cnt; i++) {
              const a = rnd(sd, i + 1) * PI * 2,
                rr = mr * Math.pow(rnd(sd, i + 2), 0.75);
              addTuft(mx + cos(a) * rr, mz + sin(a) * rr, sd * 3 + i * 1.7, 1.05, null, 0, false, -75, -4);
            }
            // Small satellite clump beside the main mound
            const sa = rnd(sd, 20) * PI * 2,
              sdx = mr + 9 + 7 * rnd(sd, 21),
              sx = mx + cos(sa) * sdx,
              sz = mz + sin(sa) * sdx,
              sg = tY(sx, sz);
            if (sg != null && sg <= -5 && sg >= -75) {
              const sr = 2.8 + 1.8 * rnd(sd, 22);
              clumps.push({ id: `${cx}_${cz}_s`, x: sx, y: sg, z: sz, r: sr + 4, conf: 0.56 + 0.24 * rnd(sd, 23) });
              for (let i = 0; i < 8; i++) {
                const a = rnd(sd, 40 + i) * PI * 2,
                  rr = sr * Math.sqrt(rnd(sd, 60 + i));
                addTuft(sx + cos(a) * rr, sz + sin(a) * rr, sd * 5 + i, 0.82, null, 0, false, -75, -4);
              }
            }
          }
        // ambient healthy meadows (deterministic grid, only in the Posidonia depth range)
        const MC = 240,
          mx0 = Math.floor((f.x - 700) / MC),
          mx1 = Math.floor((f.x + 700) / MC),
          mz0 = Math.floor((f.z - 700) / MC),
          mz1 = Math.floor((f.z + 700) / MC);
        for (let cx = mx0; cx <= mx1; cx++)
          for (let cz = mz0; cz <= mz1; cz++) {
            if (rnd(cx * 2.7, cz * 1.3) > 0.28) continue;
            const mx = (cx + rnd(cx, cz + 3)) * MC,
              mz = (cz + rnd(cx + 3, cz)) * MC,
              mr = 35 + 45 * rnd(cx + 1, cz + 1),
              g0 = tY(mx, mz);
            if (g0 == null || g0 > -8 || g0 < -60) continue;
            amb.push({ x: mx, z: mz, r: mr });
            const cnt = 28 + Math.floor(32 * rnd(cx + 2, cz + 2)),
              sd = cx * 131 + cz * 17;
            for (let i = 0; i < cnt; i++) {
              const a = rnd(sd, i + 1) * PI * 2,
                rr = mr * Math.pow(rnd(sd, i + 2), 0.7);
              addTuft(mx + cos(a) * rr, mz + sin(a) * rr, sd * 3 + i * 1.7, 1, null, 0, false, -60, -6);
            }
          }
      }
      R.clumps = clumps;
      R.posi.isVisible = posi.length > 0;
      R.rhizome.isVisible = posi.length > 0;
      if (posi.length) {
        const ms = new Float32Array(posi.length * 16),
          cs = new Float32Array(posi.length * 4),
          rms = new Float32Array(posi.length * 16),
          rcs = new Float32Array(posi.length * 4);
        posi.forEach((p, i) => {
          V1.setAll(p.h);
          Quaternion.FromEulerAnglesToRef((p.v - 0.5) * 0.12, p.yaw, 0, Q);
          V2.set(p.x, p.y - 0.2, p.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(ms, i * 16);
          let c = [0.14, 0.52, 0.14];
          if (p.tint) c = c.map((x, j) => x + (p.tint[0][j] - x) * p.tint[1]);
          if (p.heat) c = c.map((x, j) => x + ([0.8, 0.72, 0.3][j] - x) * p.heat * 0.8);
          const v = 0.85 + 0.3 * p.v;
          cs.set([c[0] * v, c[1] * v, c[2] * v, 1], i * 4);

          const sc = 2.6 + p.h * 0.08;
          V1.setAll(sc);
          Quaternion.FromEulerAnglesToRef(0, p.yaw + 1.2, 0, Q);
          V2.set(p.x, p.y + 0.15, p.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(rms, i * 16);
          const rv = (p.dead ? 0.32 : 0.5) * (0.85 + 0.3 * p.v);
          rcs.set([rv, rv * 0.68, rv * 0.42, 1], i * 4);
        });
        setInst(R.posi, ms, cs);
        setInst(R.rhizome, rms, rcs);
      }

      /* ---- Kelp forest: tall stalks around every site + ambient forest scattered on a grid ---- */
      const kelp = [];
      const addKelp = (x, z, seed, tint, heat) => {
        if (kelp.length >= 1400) return;
        const y = tY(x, z);
        if (y == null || y > -7 || y < -115) return;
        const h = min(26 + 34 * rnd(seed, 1), -4 - y); // never poke through the surface
        if (h < 9) return;
        kelp.push({ x, y, z, h, seed, tint, heat });
      };
      if (showMeadows) {
        near.slice(0, 60).forEach((s) => {
          const hs = hash(s.id),
            n = min(10, 3 + Math.floor(s.r / 16)),
            tint = TINT[s.status],
            heat = max(0, min(1, (s.T - 28) / 4));
          for (let i = 0; i < n; i++) {
            const a = i * 2.39996 + (hs % 7),
              rr = s.r * (0.5 + 0.9 * rnd(hs, i));
            addKelp(s.x + cos(a) * rr, s.z + sin(a) * rr, hs + i, tint, heat);
          }
        });
        const CELL = 58,
          cx0 = Math.floor((f.x - 430) / CELL),
          cx1 = Math.floor((f.x + 430) / CELL),
          cz0 = Math.floor((f.z - 430) / CELL),
          cz1 = Math.floor((f.z + 430) / CELL);
        for (let cx = cx0; cx <= cx1; cx++)
          for (let cz = cz0; cz <= cz1; cz++)
            for (let q = 0; q < 2; q++) {
              if (rnd(cx + q * 7.3, cz * 1.7) > 0.6) continue;
              addKelp(
                (cx + rnd(cx, cz + q)) * CELL,
                (cz + rnd(cx + q, cz)) * CELL,
                cx * 131 + cz * 17 + q * 5,
                null,
                0
              );
            }
      }
      R.kelp.isVisible = kelp.length > 0;
      if (kelp.length) {
        const ms = new Float32Array(kelp.length * 16),
          cs = new Float32Array(kelp.length * 4);
        kelp.forEach((k, i) => {
          const wv = 0.85 + 0.3 * rnd(k.seed, 2);
          V1.set(k.h * wv, k.h, k.h * wv);
          Quaternion.FromEulerAnglesToRef((rnd(k.seed, 3) - 0.5) * 0.14, rnd(k.seed, 4) * PI * 2, (rnd(k.seed, 6) - 0.5) * 0.14, Q);
          V2.set(k.x, k.y - 0.5, k.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(ms, i * 16);
          const pick = rnd(k.seed, 5);
          let c = pick < 0.45 ? [0.38, 0.55, 0.14] : pick < 0.75 ? [0.78, 0.6, 0.16] : [0.2, 0.46, 0.2];
          if (k.tint) c = c.map((x, j) => x + (k.tint[0][j] - x) * k.tint[1] * 0.55);
          if (k.heat) c = c.map((x, j) => x + ([0.8, 0.72, 0.3][j] - x) * k.heat * 0.6);
          const v = 0.85 + 0.3 * rnd(k.seed, 7);
          cs.set([c[0] * v, c[1] * v, c[2] * v, 1], i * 4);
        });
        setInst(R.kelp, ms, cs);
      }

      /* ---- Analysis discs ---- */
      const disc = (name, a) => {
        let m = R[name];
        if (!m) {
          m = R[name] = MeshBuilder.CreateDisc(name, { radius: 1, tessellation: 40 }, scene);
          const mt = new StandardMaterial(name + "M", scene);
          mt.disableLighting = true;
          mt.diffuseColor = new Color3(1, 1, 1);
          mt.emissiveColor = new Color3(0, 0, 0);
          mt.alpha = a;
          mt.backFaceCulling = false;
          m.material = mt;
          m.alwaysSelectAsActiveMesh = true;
          m.isPickable = false;
          m.setEnabled(R.showScan !== false);
        }
        return m;
      };
      const fill = (mesh, list, rad, y, colorOf) => {
        mesh.isVisible = list.length > 0;
        if (!list.length) return;
        const ms = new Float32Array(list.length * 16),
          cs = new Float32Array(list.length * 4);
        list.forEach((s, i) => {
          V1.setAll(s.r * rad);
          Quaternion.FromEulerAnglesToRef(PI / 2, 0, 0, Q);
          V2.set(s.x, s.y + y, s.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(ms, i * 16);
          cs.set([...colorOf(s), 1], i * 4);
        });
        setInst(mesh, ms, cs);
      };
      fill(disc("markDisc", 0.4), sites, 1, 1, (s) =>
        s.status === "healthy" ? SPECIES[s.species].c : PLANT[s.status].c
      );
      fill(
        disc("heatDisc", 0.26),
        sites.filter((s) => s.T >= 26),
        2.2,
        0.6,
        (s) => Color3.FromHexString(tempLevel(s.T)[1]).asArray()
      );

      /* ---- Rocks (lumpy, algae-tinted) ---- */
      const ri = [];
      near.slice(0, 60).forEach((s) => {
        for (let i = 0; i < 6; i++) {
          const a = hash(s.id) + i * 1.9,
            rr = s.r * (1.1 + 1.4 * frac(i * 0.37 + hash(s.id) * 0.01));
          ri.push([s.x + cos(a) * rr, s.z + sin(a) * rr, 3 + 9 * frac(i * 0.61 + hash(s.id) * 0.003)]);
        }
      });
      R.rockMesh.isVisible = ri.length > 0;
      if (ri.length) {
        const rms = new Float32Array(ri.length * 16),
          rcs = new Float32Array(ri.length * 4);
        ri.forEach(([x, z, sz], i) => {
          const g = tY(x, z);
          V1.set(sz * 1.5, sz * 0.9, sz * 1.2);
          Quaternion.FromEulerAnglesToRef(0, x, 0, Q);
          V2.set(x, (g ?? -30) + sz * 0.15, z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(rms, i * 16);
          const v = 0.4 + 0.3 * frac(x * 0.013),
            alg = frac(x * 0.007 + z * 0.011) > 0.55; // some rocks are covered in green algae
          rcs.set(alg ? [v * 0.7, v * 0.95, v * 0.7, 1] : [v, v * 0.95, v * 0.85, 1], i * 4);
        });
        setInst(R.rockMesh, rms, rcs);
      }

      /* ---- Boulders with urchin colonies + plate corals on top ---- */
      const B = [],
        bCorals = [],
        bUrchins = [];
      const addBoulder = (x, z, seed, big) => {
        if (B.length >= 90) return;
        // keep clear of seagrass meadows
        if (near.some((s) => hypot(x - s.x, z - s.z) < s.r * 1.3) || amb.some((m) => hypot(x - m.x, z - m.z) < m.r * 1.25)) return;
        const g = tY(x, z);
        if (g == null || g > -8 || g < -105) return;
        const w = big ? 18 + 22 * rnd(seed, 1) : 8 + 10 * rnd(seed, 1);
        const sx = w * (0.9 + 0.4 * rnd(seed, 2)),
          sy = min(w * (0.55 + 0.45 * rnd(seed, 3)), (-g - 4) / 0.35), // never reach the surface
          sz = w * (0.8 + 0.4 * rnd(seed, 4));
        B.push({ x, z, y: g + 0.12 * sy, sx, sy, sz, yaw: rnd(seed, 5) * PI * 2, seed, v: rnd(seed, 6), w });
      };
      // around each meadow
      near.slice(0, 40).forEach((s) => {
        const hs = hash(s.id);
        for (let i = 0; i < 2; i++) {
          const a = rnd(hs, i + 101) * PI * 2,
            rr = s.r * (1.6 + 1.2 * rnd(hs, i + 111));
          addBoulder(s.x + cos(a) * rr, s.z + sin(a) * rr, hs + i * 13, i === 0);
        }
      });
      // ambient outcrops on a grid (deterministic, so they don't pop when the area is rebuilt)
      {
        const CELL = 150,
          cx0 = Math.floor((f.x - 600) / CELL),
          cx1 = Math.floor((f.x + 600) / CELL),
          cz0 = Math.floor((f.z - 600) / CELL),
          cz1 = Math.floor((f.z + 600) / CELL);
        for (let cx = cx0; cx <= cx1; cx++)
          for (let cz = cz0; cz <= cz1; cz++) {
            if (rnd(cx * 1.3, cz * 2.1) > 0.22) continue;
            addBoulder((cx + rnd(cx, cz + 1)) * CELL, (cz + rnd(cx + 1, cz)) * CELL, cx * 97 + cz * 31, rnd(cx, cz) > 0.4);
          }
      }
      // point on the boulder surface for unit direction (nx,ny,nz) - mirrors makeBoulderMesh
      const onBoulder = (b, nx, ny, nz) => {
        const r = 0.5 * boulderShape(nx, ny, nz),
          lx = nx * r * b.sx,
          ly = max(ny * r * 0.7, -0.2) * b.sy,
          lz = nz * r * b.sz,
          c = cos(b.yaw),
          s = sin(b.yaw);
        return [b.x + lx * c + lz * s, b.y + ly, b.z - lx * s + lz * c];
      };
      B.forEach((b) => {
        // urchin colony: a tight cluster on the sides/shoulder of the rock
        if (rnd(b.seed, 20) < 0.75) {
          const ca = rnd(b.seed, 21) * PI * 2,
            cy = 0.05 + 0.5 * rnd(b.seed, 22),
            n = 8 + Math.floor(10 * rnd(b.seed, 23));
          for (let i = 0; i < n; i++) {
            const a = ca + (rnd(b.seed, i + 30) - 0.5) * 1.1,
              yy = max(-0.05, min(0.95, cy + (rnd(b.seed, i + 60) - 0.5) * 0.6)),
              h = Math.sqrt(1 - yy * yy),
              [ux, uy, uz] = onBoulder(b, cos(a) * h, yy, sin(a) * h),
              sc = 2 + 2.5 * rnd(b.seed, i + 90);
            bUrchins.push({ x: ux, y: uy, z: uz, sc, v: rnd(b.seed, i + 120), onRock: true });
          }
        }
        // plate corals crowning the rock
        const nc = rnd(b.seed, 24) < 0.7 ? 1 + Math.floor(2 * rnd(b.seed, 25)) : 0;
        for (let i = 0; i < nc; i++) {
          const a = rnd(b.seed, i + 150) * PI * 2,
            yy = 0.55 + 0.4 * rnd(b.seed, i + 160),
            h = Math.sqrt(1 - yy * yy),
            [px, py, pz] = onBoulder(b, cos(a) * h, yy, sin(a) * h);
          bCorals.push({
            x: px,
            y: py,
            z: pz,
            sc: min(14, 5 + b.w * 0.25 * rnd(b.seed, i + 170)),
            yaw: rnd(b.seed, i + 180) * PI * 2,
            v: rnd(b.seed, i + 190),
          });
        }
      });
      R.boulderMesh.isVisible = B.length > 0;
      if (B.length) {
        const ms = new Float32Array(B.length * 16),
          cs = new Float32Array(B.length * 4);
        B.forEach((b, i) => {
          V1.set(b.sx, b.sy, b.sz);
          Quaternion.FromEulerAnglesToRef(0, b.yaw, 0, Q);
          V2.set(b.x, b.y, b.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(ms, i * 16);
          const k = 0.8 + 0.3 * b.v,
            tn = b.v < 0.4 ? [0.5, 0.46, 0.42] : b.v < 0.75 ? [0.55, 0.43, 0.33] : [0.4, 0.52, 0.38]; // grey / warm / algae-green
          cs.set([tn[0] * k, tn[1] * k, tn[2] * k, 1], i * 4);
        });
        setInst(R.boulderMesh, ms, cs);
      }

      /* ---- Plate corals + urchins (scattered + the ones sitting on boulders) ---- */
      const corals = [],
        urchins = [...bUrchins];
      const gardens = { tube: [], branch: [], bubble: [], plate: corals };
      // coral crowns on boulders get a random reef type
      bCorals.forEach((c) => (c.v < 0.35 ? gardens.plate : c.v < 0.55 ? gardens.tube : c.v < 0.8 ? gardens.branch : gardens.bubble).push(c));
      // coral gardens at the foot of boulders (kept clear of the seagrass meadows)
      B.forEach((b) => {
        if (rnd(b.seed, 300) > 0.7) return;
        const n = 6 + Math.floor(8 * rnd(b.seed, 301));
        for (let i = 0; i < n; i++) {
          const a = rnd(b.seed, i + 310) * PI * 2,
            rr = b.w * (0.55 + 0.9 * rnd(b.seed, i + 330)),
            x = b.x + cos(a) * rr,
            z = b.z + sin(a) * rr;
          if (near.some((s) => hypot(x - s.x, z - s.z) < s.r * 1.15)) continue;
          const y = tY(x, z);
          if (y == null || y > -6 || y < -110) continue;
          const t = rnd(b.seed, i + 350),
            kind = t < 0.22 ? "tube" : t < 0.5 ? "branch" : t < 0.75 ? "plate" : "bubble";
          if (gardens[kind].length >= 220) continue;
          gardens[kind].push({
            x,
            y,
            z,
            sc: kind === "plate" ? 4 + 6 * rnd(b.seed, i + 360) : kind === "tube" ? 6 + 8 * rnd(b.seed, i + 360) : 5 + 6 * rnd(b.seed, i + 360),
            yaw: rnd(b.seed, i + 370) * PI * 2,
            v: rnd(b.seed, i + 380),
          });
        }
      });
      near.slice(0, 36).forEach((s) => {
        const hs = hash(s.id);
        for (let i = 0; i < 2; i++) {
          const a = rnd(hs, i + 11) * PI * 2,
            rr = s.r * (1.15 + 0.7 * rnd(hs, i + 21)),
            x = s.x + cos(a) * rr,
            z = s.z + sin(a) * rr,
            y = tY(x, z);
          if (y == null || y > -6) continue;
          corals.push({ x, y, z, sc: 5 + 7 * rnd(hs, i + 31), yaw: rnd(hs, i + 41) * PI * 2, v: rnd(hs, i + 51) });
        }
        for (let i = 0; i < 6; i++) {
          const a = rnd(hs, i + 61) * PI * 2,
            rr = s.r * (1.0 + 0.6 * rnd(hs, i + 71)),
            x = s.x + cos(a) * rr,
            z = s.z + sin(a) * rr,
            y = tY(x, z);
          if (y == null || y > -5) continue;
          urchins.push({ x, y, z, sc: 1.2 + 1.0 * rnd(hs, i + 81), v: rnd(hs, i + 91) });
        }
      });
      R.coralMesh.isVisible = corals.length > 0;
      if (corals.length) {
        const ms = new Float32Array(corals.length * 16),
          cs = new Float32Array(corals.length * 4);
        corals.forEach((c, i) => {
          V1.set(c.sc, c.sc * (0.8 + 0.5 * c.v), c.sc);
          Quaternion.FromEulerAnglesToRef((c.v - 0.5) * 0.2, c.yaw, (c.v - 0.5) * 0.15, Q);
          V2.set(c.x, c.y - 0.3, c.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(ms, i * 16);
          const t = PLATE_TINTS[Math.floor(c.v * PLATE_TINTS.length) % PLATE_TINTS.length],
            k = 0.85 + 0.3 * frac(c.v * 7.3);
          cs.set([t[0] * k, t[1] * k, t[2] * k, 1], i * 4);
        });
        setInst(R.coralMesh, ms, cs);
      }
      const fillCoral = (mesh, list, tints) => {
        mesh.isVisible = list.length > 0;
        if (!list.length) return;
        const ms = new Float32Array(list.length * 16),
          cs = new Float32Array(list.length * 4);
        list.forEach((c, i) => {
          V1.set(c.sc, c.sc * (0.85 + 0.4 * c.v), c.sc);
          Quaternion.FromEulerAnglesToRef((c.v - 0.5) * 0.12, c.yaw, (c.v - 0.5) * 0.1, Q);
          V2.set(c.x, c.y - 0.3, c.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(ms, i * 16);
          const t = tints[Math.floor(c.v * tints.length) % tints.length],
            k = 0.88 + 0.25 * frac(c.v * 7.3);
          cs.set([t[0] * k, t[1] * k, t[2] * k, 1], i * 4);
        });
        setInst(mesh, ms, cs);
      };
      fillCoral(R.tubeMesh, gardens.tube, [[1, 0.9, 0.78], [1, 1, 1], [0.95, 1, 0.9]]);
      fillCoral(R.branchMesh, gardens.branch, [[1, 1, 1], [1.1, 0.78, 0.92], [0.85, 0.95, 1.1]]);
      fillCoral(R.bubbleMesh, gardens.bubble, [[1, 1, 1], [0.8, 0.95, 1.05], [1.05, 0.85, 1.1]]);
      R.urchinMesh.isVisible = urchins.length > 0;
      if (urchins.length) {
        const ms = new Float32Array(urchins.length * 16),
          cs = new Float32Array(urchins.length * 4);
        urchins.forEach((u, i) => {
          V1.setAll(u.sc);
          Quaternion.FromEulerAnglesToRef(u.v * 3, u.v * 6, 0, Q);
          V2.set(u.x, u.y + u.sc * 0.3, u.z);
          Matrix.ComposeToRef(V1, Q, V2, M);
          M.copyToArray(ms, i * 16);
          cs.set(u.v < 0.5 ? [0.3, 0.1, 0.38, 1] : [0.5, 0.12, 0.1, 1], i * 4);
        });
        setInst(R.urchinMesh, ms, cs);
      }

      /* ---- Fish schools ---- */
      const fi = [];
      near
        .filter((s) => s.status !== "dead_matte")
        .slice(0, 6)
        .forEach((s, si) => {
          for (let i = 0; i < 30; i++)
            fi.push({
              cx: s.x,
              cz: s.z,
              cy: s.y + 14 + (i % 5) * 4,
              r: s.r * 0.6 + (i % 7) * 4,
              a: i * 0.7 + si,
              sp: 0.18 + (i % 4) * 0.015,
              ph: i,
              len: 6 + (i % 3),
            });
        });
      R.fishMesh.isVisible = fi.length > 0;
      if (fi.length) {
        R.fishMesh.thinInstanceSetBuffer("matrix", new Float32Array(fi.length * 16), 16, false);
        const fc = new Float32Array(fi.length * 4);
        fi.forEach((_, i) => fc.set([0.8 + 0.2 * frac(i * 0.37), 0.84, 0.88, 1], i * 4));
        R.fishMesh.thinInstanceSetBuffer("instanceColor", fc, 4, true);
        R.fish = { mesh: R.fishMesh, items: fi };
      } else {
        R.fish = null;
      }
    };
    R.build = build;
    build();
  }, [posidoniaSites, showMeadows, terrainReady, alerts]);

  /* Mission polygons */
  useEffect(() => {
    const scene = R.scene,
      g = R.missionsGroup;
    if (!scene || !g) return;
    g.getChildMeshes().forEach((m) => m.dispose());
    missions.forEach((m, i) => {
      if (!Array.isArray(m.zone) || m.zone.length < 3) return;
      const pts = m.zone.map(([la, lo]) => {
        const s = gpsToScene(la, lo, 6);
        return new Vector3(s.x, s.y, s.z);
      });
      pts.push(pts[0].clone());
      const l = MeshBuilder.CreateLines("mp" + i, { points: pts }, scene);
      l.color = m.status === "completed" ? new Color3(0.22, 0.74, 0.97) : new Color3(0.7, 0.35, 1);
      l.parent = g;
    });
  }, [missions]);

  /* Focus request from sidebar / map */
  useEffect(() => {
    const cam = R.camera;
    if (!cam || !focusTarget) return;
    setFollow(false);
    const s = gpsToScene(focusTarget.lat, focusTarget.lon, 0),
      gy = R.terrain?.getHeightAtCoordinates(s.x, s.z);
    cam.target = new Vector3(s.x, Number.isFinite(gy) ? gy + 15 : -30, s.z);
    cam.radius = 240;
    cam.beta = 1.32;
  }, [focusTarget]);

  const zoom = (f) => {
    R.zoom = max(0.3, min(6, R.zoom * f));
    R.camera.radius = max(40, R.camera.radius * f);
  };
  const preset = (p) => {
    const cam = R.camera;
    if (!cam) return;
    setFollow(false);
    if (p === "overview") {
      cam.target = new Vector3(0, 0, 0);
      cam.alpha = -PI / 3;
      cam.beta = PI / 3.1;
      cam.radius = 8500;
    }
    if (p === "gct") {
      const s = gct(),
        h = R.terrain?.getHeightAtCoordinates(s.x, s.z);
      cam.target = new Vector3(s.x, Number.isFinite(h) ? h + 15 : -48, s.z);
      cam.alpha = -PI / 4;
      cam.beta = 1.35;
      cam.radius = 240;
    }
    if (p === "dive") {
      setFollow(true);
      cam.target = R.drone.position.clone();
      cam.beta = 1.5;
      cam.radius = 110;
    }
  };

  /* ================= HUD ================= */
  const d = telemetry?.drone,
    perf = telemetry?.perf;
  const label =
    phase ||
    d?.phase ||
    (d?.spraying ? "Épandage ciblé" : "Nage sous-marine · inspection Posidonia");
  const [tl, tc] = sensors ? tempLevel(sensors.temp_c) : ["—", "#8fb0be"];
  const warn = sensors
    ? [
      sensors.temp_c >= 28 && "Chaleur : l'herbier supporte mal plus de ~28 °C",
      sensors.ph < 7.9 && "Eau acide (pH bas)",
      sensors.phos > 0.4 && "Phosphates élevés",
      sensors.turb > 12 && "Turbidité anormale",
      sensors.hc > 1 && "Hydrocarbures détectés",
      sensors.plast > 5 && "Plastiques détectés",
    ].filter(Boolean)
    : [];
  const rows = sensors
    ? [
      ["pH", sensors.ph.toFixed(2), sensors.ph < 7.9],
      ["Turbidité", `${sensors.turb.toFixed(1)} NTU`, sensors.turb > 12],
      ["Phosphates", `${sensors.phos.toFixed(2)} mg/L`, sensors.phos > 0.4],
      ["Hydrocarbures", `${sensors.hc.toFixed(1)} ppm`, sensors.hc > 1],
      ["Plastiques", `${Math.round(sensors.plast)} /m³`, sensors.plast > 5],
    ]
    : [];
  const tPct = sensors ? max(0, min(100, ((sensors.temp_c - 20) / 14) * 100)) : 0;

  return (
    <div className="pg3d">
      <style>{CSS}</style>
      <canvas ref={canvasRef} className="twin-canvas" />
      <div className={`pg3d-bar top ${missionOn ? "on" : ""}`} />
      <div className={`pg3d-bar bottom ${missionOn ? "on" : ""}`} />
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          ref={(el) => (reticles.current[i] = el)}
          className="pg3d-ret"
          style={{ "--c": dets[i] ? css(dets[i].c) : "#fff" }}
        >
          <span>{dets[i]?.label}</span>
        </div>
      ))}

      <div className="hud-overlay">
        {!showLeftHud ? (
          <button className="btn pg3d-pill" onClick={() => setShowLeftHud(true)}>
            <SlidersHorizontal size={13} />
            Télémétrie &amp; Contrôles
            <span style={{ color: wsConnected ? "#10b981" : "#f59e0b", marginLeft: 4 }}>
              {fps} FPS
            </span>
          </button>
        ) : (
          <>
            <div className="pg3d-drawer-bar">
              <span>Télémétrie &amp; Contrôles</span>
              <button className="pg3d-close" onClick={() => setShowLeftHud(false)} title="Masquer">
                <X size={14} />
              </button>
            </div>
            <div className="hud-card">
              <div className="hud-title">
                <span>{uw ? "Sous l'eau" : "En vol"}</span>
                <span style={{ color: wsConnected ? "#10b981" : "#f59e0b" }}>{fps} FPS</span>
              </div>
              <div className="telemetry-grid">
                <div>
                  <div className="metric-label">Latitude</div>
                  <div className="metric-val">{d ? d.lat.toFixed(5) : "—"}</div>
                </div>
                <div>
                  <div className="metric-label">Longitude</div>
                  <div className="metric-val">{d ? d.lon.toFixed(5) : "—"}</div>
                </div>
                <div>
                  <div className="metric-label">Altitude / prof.</div>
                  <div className="metric-val" style={{ color: d && d.alt_m < 0 ? "#38bdf8" : undefined }}>
                    {d ? `${d.alt_m.toFixed(1)} m · ${Math.round(d.cap_deg)}°` : "—"}
                  </div>
                </div>
                <div>
                  <div className="metric-label">Vitesse</div>
                  <div className="metric-val">{d ? `${d.vitesse_ms.toFixed(1)} m/s` : "—"}</div>
                </div>
              </div>
            </div>
            <div className="hud-card">
              <div className="hud-title">
                <span>Carte embarquée</span>
              </div>
              <div className="perf-grid">
                {[
                  ["Latence", perf && `${perf.latence_ms} ms`],
                  ["FPS IA", perf?.fps],
                  ["RAM", perf && `${perf.ram_mo} Mo`],
                  ["Puissance", perf && `${perf.puissance_w} W`],
                  ["Énergie/img", perf && `${perf.energie_j_par_image} J`],
                  ["Modèle", perf && `${perf.taille_modele_mo} Mo`],
                ].map(([a, b]) => (
                  <div key={a}>
                    <div className="metric-label">{a}</div>
                    <div className="metric-val">{b ?? "—"}</div>
                  </div>
                ))}
              </div>
            </div>
            <div className="hud-card">
              <div className="hud-actions">
                <button className={`btn ${uwMode ? "btn-primary" : ""}`} onClick={() => setUwMode((v) => !v)}>
                  <Waves size={13} />
                  Mode sous-marin
                </button>
                <button className={`btn ${follow ? "btn-primary" : ""}`} onClick={() => setFollow((v) => !v)}>
                  <Crosshair size={13} />
                  {follow ? "Suivi drone" : "Suivre le drone"}
                </button>
                <button className="btn" onClick={() => zoom(0.55)}>
                  Proche
                </button>
                <button className="btn" onClick={() => zoom(1.8)}>
                  Loin
                </button>
                <button className={`btn ${showScan ? "btn-primary" : ""}`} onClick={() => setShowScan((v) => !v)}>
                  <Thermometer size={13} />
                  Analyse
                </button>
                <button className="btn" onClick={() => preset("dive")}>
                  <Waves size={13} />
                  Plongée
                </button>
                <button className="btn" onClick={() => preset("overview")}>
                  <Eye size={13} />
                  Golfe
                </button>
                <button className="btn" onClick={() => preset("gct")}>
                  <Compass size={13} />
                  Plantes GCT
                </button>
                <button className={`btn ${showMeadows ? "btn-primary" : ""}`} onClick={() => setShowMeadows((v) => !v)}>
                  <Layers size={13} />
                  Herbiers
                </button>
                {onTriggerGeolocate && (
                  <button className="btn btn-amber" onClick={onTriggerGeolocate} title="Raccourci : touche G">
                    <MapPin size={13} />
                    Capturer GPS [G]
                  </button>
                )}
                {onToggleAutoGeolocate && (
                  <button className={`btn ${autoGeolocate ? "btn-primary" : ""}`} onClick={onToggleAutoGeolocate}>
                    <MapPin size={13} />
                    Auto-Géoloc: {autoGeolocate ? "ON" : "OFF"}
                  </button>
                )}
              </div>
              <div className="muted-line" style={{ fontSize: 10, marginTop: 6 }}>
                WASD/Flèches : nager · Q/E : profondeur · G : sauver GPS · Shift+Clic : aller sur la côte
              </div>
              {lastGeolocEvent && (
                <div className="coords-line" style={{ fontSize: 11, marginTop: 5 }}>
                  {lastGeolocEvent}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <div className="pg3d-right" style={showRightHud ? undefined : { width: "auto" }}>
        {!showRightHud ? (
          <button className="btn pg3d-pill" onClick={() => setShowRightHud(true)}>
            <Thermometer size={13} />
            Capteurs &amp; Détections
            {sensors && <span style={{ color: tc, marginLeft: 4 }}>{sensors.temp_c.toFixed(1)} °C</span>}
          </button>
        ) : (
          <>
            <div className="pg3d-drawer-bar">
              <span>Capteurs &amp; Détections</span>
              <button className="pg3d-close" onClick={() => setShowRightHud(false)} title="Masquer">
                <X size={14} />
              </button>
            </div>
            <div className="hud-card">
              <div className="hud-title">
                <span>Capteurs du drone</span>
                <Thermometer size={14} />
              </div>
              <div className="pg3d-temp">
                <div className="metric-val" style={{ fontSize: 26, color: tc }}>
                  {sensors ? sensors.temp_c.toFixed(1) : "—"}
                  <small> °C</small>
                </div>
                <div style={{ color: tc, fontSize: 12, fontWeight: 600 }}>{tl}</div>
              </div>
              <div className="pg3d-gauge">
                <i style={{ left: `${tPct}%`, background: tc }} />
                <b style={{ left: "42.8%" }} />
                <b style={{ left: "57%" }} />
              </div>
              <div className="muted-line" style={{ fontSize: 10, marginTop: 3 }}>
                Repères : 26 °C attention · 28 °C stress · 30 °C critique
              </div>
              <div className="pg3d-rows">
                {rows.map(([a, b, bad]) => (
                  <div key={a} className={bad ? "bad" : ""}>
                    <span>{a}</span>
                    <b>{b}</b>
                  </div>
                ))}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {warn.map((w) => (
                  <div key={w} className="pg3d-warn">
                    {w}
                  </div>
                ))}
              </div>
              <div className="muted-line" style={{ fontSize: 10, marginTop: 4 }}>
                {R.tele?.sensors ? "Mesures du drone" : "Valeurs simulées"}
              </div>
            </div>
            <div className="hud-card">
              <div className="hud-title">
                <span>Classification des herbiers</span>
              </div>
              {["posidonie", "cymodocee"].map((k) => {
                const v = cover ? (k === "posidonie" ? cover.p : cover.c) : 0;
                return (
                  <div key={k} className="pg3d-sp">
                    <span>
                      <i style={{ background: css(SPECIES[k].c) }} />
                      {SPECIES[k].label}
                    </span>
                    <b>{cover ? `${Math.round(v * 100)} %` : "—"}</b>
                    <div className="bar">
                      <u style={{ width: `${v * 100}%`, background: css(SPECIES[k].c) }} />
                    </div>
                  </div>
                );
              })}
              <div className="muted-line" style={{ fontSize: 10 }}>
                Indice de couverture à moins de 450 m ·{" "}
                {posidoniaSites.some((x) => x.species) ? "classes du modèle" : "classes simulées"}
              </div>
            </div>
            <div className="hud-card">
              <div className="hud-title">
                <span>Géolocalisation</span>
                <Crosshair size={13} />
              </div>
              <div className="pg3d-geo">
                <b>Drone</b>
                <span>{d ? `${d.lat.toFixed(5)}°N ${d.lon.toFixed(5)}°E` : "—"}</span>
              </div>
              {geo.length === 0 && <div className="muted-line">Aucun herbier à moins de 650 m.</div>}
              {geo.map((g) => (
                <div key={g.id} className="pg3d-geo">
                  <b style={{ color: css(SPECIES[g.species].c) }}>
                    {SPECIES[g.species].label} #{g.id}
                  </b>
                  <span>
                    {g.lat.toFixed(5)}°N {g.lon.toFixed(5)}°E
                  </span>
                  <em>
                    {g.depth != null ? `-${Math.abs(g.depth)} m · ` : ""}
                    {Math.round(g.d)} m du drone · {STATUS_FR[g.status] || g.status}
                  </em>
                </div>
              ))}
            </div>
            <div className="hud-card">
              <div className="hud-title">
                <span>Détections IA</span>
              </div>
              {log.length === 0 && (
                <div className="muted-line">Rien de détecté pour l'instant. Approchez le drone d'un herbier ou d'une alerte.</div>
              )}
              {log.map((l) => (
                <div key={l.id} className="pg3d-log">
                  <i style={{ background: css(l.c) }} />
                  {l.msg}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="pg3d-bottom">
        {missionOn && (
          <div key={label} className="pg3d-phase">
            {label}
          </div>
        )}
        {nozzle !== "off" && (
          <div className={`pg3d-gate ${nozzle}`}>
            {nozzle === "open" ? "Buse ouverte · zone polluée" : "Buse fermée · herbier sain sous le drone"}
          </div>
        )}
        {awaiting && (
          <div className="hud-card pg3d-ask">
            <div>
              <b>Valider l'épandage ?</b>
              <div className="muted-line">Remède : argile modifiée · zone hors herbier</div>
            </div>
            <div className="hud-actions">
              <button className="btn btn-primary" onClick={() => R.decide(true)}>
                Valider
              </button>
              <button className="btn btn-danger" onClick={() => R.decide(false)}>
                Refuser
              </button>
            </div>
          </div>
        )}
        <button
          className={`btn ${missionOn ? "btn-amber" : "btn-primary"}`}
          onClick={() => (missionOn ? R.stopMission() : R.startMission())}
        >
          {missionOn ? <Square size={13} /> : <Play size={13} />}
          {missionOn ? "Arrêter la mission" : "Lancer la mission"}
        </button>
      </div>
    </div>
  );
}

export default memo(Twin3DView);

const CSS = `
.pg3d{position:relative;width:100%;height:100%;overflow:hidden}
.pg3d-bar{position:absolute;left:0;right:0;height:0;background:#000;z-index:8;transition:height .9s ease;pointer-events:none}
.pg3d-bar.top{top:0}.pg3d-bar.bottom{bottom:0}.pg3d-bar.on{height:6%}
.pg3d-ret{position:absolute;left:0;top:0;width:0;height:0;z-index:9;pointer-events:none;opacity:0}
.pg3d-ret::before{content:"";position:absolute;left:-20px;top:-20px;width:40px;height:40px;border:1.5px solid var(--c);border-radius:4px;box-shadow:0 0 12px var(--c)}
.pg3d-ret span{position:absolute;left:26px;top:-10px;white-space:nowrap;font-size:11px;font-weight:600;color:var(--c);background:rgba(4,34,44,.9);padding:2px 7px;border-radius:5px;border:1px solid var(--c)}
.pg3d-right{max-height:calc(100% - 28px);overflow-y:auto;position:absolute;top:14px;right:14px;width:280px;display:flex;flex-direction:column;gap:10px;z-index:10}
.pg3d-temp{display:flex;align-items:baseline;justify-content:space-between}
.pg3d-temp small{font-size:12px;color:var(--text-muted)}
.pg3d-gauge{position:relative;height:6px;border-radius:3px;background:linear-gradient(90deg,#3fd08a 0 43%,#f0b429 43% 57%,#f08a3c 57% 71%,#e5604d 71%)}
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
.pg3d-pill{background:rgba(6,52,64,.72)!important;backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.2)!important;color:#eaf8f6!important;box-shadow:0 8px 22px rgba(0,30,40,.35)}
.pg3d-drawer-bar{display:flex;align-items:center;justify-content:space-between;background:rgba(6,52,64,.78);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.18);border-radius:12px;padding:6px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--cyan)}
.pg3d-close{display:inline-flex;align-items:center;justify-content:center;border:none;background:rgba(255,255,255,0.08);color:var(--text-main);border-radius:6px;width:22px;height:22px;cursor:pointer}
.pg3d-close:hover{background:rgba(239,68,68,0.28);color:#fecaca}
@media (prefers-reduced-motion:reduce){.pg3d-phase{animation:none}.pg3d-bar{transition:none}}
`;