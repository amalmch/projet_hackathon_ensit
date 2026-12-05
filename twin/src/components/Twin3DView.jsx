import React, { memo, useEffect, useRef, useState } from "react";
import {
  ArcRotateCamera,
  Color3,
  Color4,
  DefaultRenderingPipeline,
  DirectionalLight,
  Engine,
  HemisphericLight,
  ImageProcessingConfiguration,
  Mesh,
  MeshBuilder,
  ParticleSystem,
  PhotoDome,
  PointLight,
  Scene,
  SceneLoader,
  SceneOptimizer,
  SceneOptimizerOptions,
  StandardMaterial,
  Texture,
  TransformNode,
  Vector2,
  Vector3,
} from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import { WaterMaterial } from "@babylonjs/materials";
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
  Navigation,
  Sparkles,
  Waves,
} from "lucide-react";

const SEV_COLORS = {
  critique: new Color3(0.96, 0.22, 0.22),
  haute: new Color3(0.94, 0.27, 0.27),
  moyenne: new Color3(0.96, 0.62, 0.04),
  basse: new Color3(0.22, 0.74, 0.97),
};

const POSIDONIA_RING_COLORS = {
  healthy: new Color3(0.06, 0.82, 0.48),
  infected: new Color3(0.96, 0.26, 0.38),
  dead_matte: new Color3(0.68, 0.48, 0.28),
  disinfected: new Color3(0.18, 0.84, 0.94),
};

function buildCirclePoints(cx, y, cz, radius, segments = 64) {
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new Vector3(cx + Math.cos(a) * radius, y, cz + Math.sin(a) * radius));
  }
  return pts;
}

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
  const sceneRef = useRef(null);
  const cameraRef = useRef(null);
  const terrainRef = useRef(null);
  const droneRootRef = useRef(null);
  const scanConeRef = useRef(null);
  const sprayConeRef = useRef(null);
  const sprayParticlesRef = useRef(null);
  const bubbleParticlesRef = useRef(null);
  const droneLightRef = useRef(null);
  const trailMeshRef = useRef(null);
  const alertsGroupRef = useRef(null);
  const posGroupRef = useRef(null);
  const missionsGroupRef = useRef(null);
  const plantClustersRef = useRef([]);
  const plantMaterialsRef = useRef(null);
  const trailPointsRef = useRef([]);

  const [terrainReady, setTerrainReady] = useState(false);
  const [followDrone, setFollowDrone] = useState(true);
  const followDroneRef = useRef(true);
  const [fps, setFps] = useState(60);
  const [isUnderwaterView, setIsUnderwaterView] = useState(false);
  const [showPosidoniaBeacons, setShowPosidoniaBeacons] = useState(true);

  const prevDroneZoneRef = useRef("aerial");
  const droneTargetPosRef = useRef(new Vector3(0, 60, 0));
  const telemetryRef = useRef(telemetry);
  const onManualMoveRef = useRef(onManualMoveDrone);

  useEffect(() => {
    followDroneRef.current = followDrone;
  }, [followDrone]);

  useEffect(() => {
    telemetryRef.current = telemetry;
  }, [telemetry]);

  useEffect(() => {
    onManualMoveRef.current = onManualMoveDrone;
  }, [onManualMoveDrone]);

  // Initialize Babylon.js WebGL2 Scene
  useEffect(() => {
    followDroneRef.current = followDrone;
  }, [followDrone]);

  // Initialize Babylon.js WebGL2 Scene
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new Engine(canvas, true, {
      preserveDrawingBuffer: false,
      stencil: false,
      antialias: true,
      powerPreference: "high-performance",
      disableWebGL2Support: false,
    });
    engine.setHardwareScalingLevel(1.25);

    const scene = new Scene(engine);
    sceneRef.current = scene;
    scene.clearColor = new Color4(0.05, 0.12, 0.18, 1.0);

    // Look: EXP2 fog at density 0.00006, no shadows
    scene.fogMode = Scene.FOGMODE_EXP2;
    scene.fogDensity = LOOK_CONFIG.fogDensity;
    scene.fogColor = new Color3(0.10, 0.20, 0.28);
    scene.fogDensity = LOOK_CONFIG.fogDensity;
    scene.fogColor = new Color3(0.45, 0.68, 0.80);
    scene.shadowsEnabled = false;

    const camera = new ArcRotateCamera(
      "mainCam",
      -Math.PI / 3,
      1.12,
      540,
      new Vector3(0, 60, 0),
      scene
    );
    camera.attachControl(canvas, true);
    camera.minZ = 2;
    camera.maxZ = 60000;
    camera.wheelDeltaPercentage = 0.02;
    camera.upperBetaLimit = Math.PI - 0.12;
    camera.lowerRadiusLimit = 70;
    camera.upperRadiusLimit = 26000;
    cameraRef.current = camera;

    // Lighting (no shadow generators)
    const hemi = new HemisphericLight("hemiLight", new Vector3(0, 1, 0), scene);
    hemi.intensity = 0.95;
    hemi.diffuse = new Color3(0.92, 0.98, 1.0);
    hemi.groundColor = new Color3(0.22, 0.34, 0.38);

    const sun = new DirectionalLight("sunLight", new Vector3(-0.35, -0.82, -0.45), scene);
    sun.intensity = 1.05;
    sun.diffuse = new Color3(1.0, 0.96, 0.88);

    // Equirectangular Gabes Sky Dome using sky_gabes.png
    const skyDome = new PhotoDome(
      "gabesSkyDome",
      "/assets/sky_gabes.png",
      { resolution: 32, size: 44000 },
      scene
    );
    skyDome.mesh.infiniteDistance = true;
    skyDome.mesh.freezeWorldMatrix();

    // Water plane at y = 0 (18488 x 22184), visible from both sky and underwater
    const waterMesh = MeshBuilder.CreateGround(
      "waterPlane",
      {
        width: TERRAIN_CONFIG.width,
        height: TERRAIN_CONFIG.height,
        subdivisions: 48,
        updatable: false,
      },
      scene
    );
    waterMesh.position.y = TERRAIN_CONFIG.seaLevelY;
    waterMesh.freezeWorldMatrix();

    const waterMat = new WaterMaterial("waterMat", scene, new Vector2(256, 256));
    waterMat.bumpTexture = new Texture("/assets/waterbump.png", scene);
    waterMat.windForce = -5.2;
    waterMat.waveHeight = 0.65;
    waterMat.bumpHeight = 0.34;
    waterMat.waveLength = 0.06;
    waterMat.colorBlendFactor = 0.32;
    waterMat.waterColor = new Color3(0.02, 0.32, 0.44);
    waterMat.waterColor2 = new Color3(0.04, 0.48, 0.56);
    waterMat.specularColor = new Color3(0.92, 0.98, 1.0);
    waterMat.specularPower = 96;
    waterMat.windDirection = new Vector2(1, 0.6);
    waterMat.alpha = 0.78;
    waterMat.backFaceCulling = false;
    waterMat.addToRenderList(skyDome.mesh);
    waterMesh.material = waterMat;

    // Animated underwater sunlight caustics shimmer layer
    const causticsPlane = MeshBuilder.CreateGround(
      "causticsPlane",
      { width: TERRAIN_CONFIG.width, height: TERRAIN_CONFIG.height, subdivisions: 4 },
      scene
    );
    causticsPlane.position.y = -4.0;
    causticsPlane.isPickable = false;
    causticsPlane.isVisible = false;
    causticsPlane.freezeWorldMatrix();

    const causticsTex = new Texture("/assets/caustics.png", scene);
    causticsTex.uScale = 52;
    causticsTex.vScale = 62;
    const causticsMat = new StandardMaterial("causticsMat", scene);
    causticsMat.emissiveTexture = causticsTex;
    causticsMat.disableLighting = true;
    causticsMat.alpha = 0.16;
    causticsMat.alphaMode = Engine.ALPHA_ADD;
    causticsMat.backFaceCulling = false;
    causticsPlane.material = causticsMat;

    // Terrain mesh from GEBCO heightmap + Firas seabed mask diffuse + sand bump & detail
    const terrainMat = new StandardMaterial("seabedMat", scene);
    const seabedTex = new Texture("/assets/seabed_mask.png", scene);
    const sandBumpTex = new Texture("/assets/sand_bump.png", scene);
    sandBumpTex.uScale = 64;
    sandBumpTex.vScale = 64;
    const sandDetailTex = new Texture("/assets/sand_detail.png", scene);
    sandDetailTex.uScale = 72;
    sandDetailTex.vScale = 72;

    terrainMat.diffuseTexture = seabedTex;
    terrainMat.bumpTexture = sandBumpTex;
    terrainMat.bumpTexture.level = 0.7;
    terrainMat.detailMap.isEnabled = true;
    terrainMat.detailMap.texture = sandDetailTex;
    terrainMat.detailMap.diffuseBlendLevel = 0.34;
    terrainMat.detailMap.roughnessBlendLevel = 0.25;
    terrainMat.specularColor = new Color3(0.07, 0.08, 0.08);
    terrainMat.emissiveColor = new Color3(0.06, 0.09, 0.11);

    let loadedTexCount = 0;
    const onTexReady = () => {
      loadedTexCount += 1;
      if (loadedTexCount >= 3) {
        terrainMat.freeze();
      }
    };
    seabedTex.onLoadObservable.addOnce(onTexReady);
    sandBumpTex.onLoadObservable.addOnce(onTexReady);
    sandDetailTex.onLoadObservable.addOnce(onTexReady);

    const terrain = MeshBuilder.CreateGroundFromHeightMap(
      "gabesTerrain",
      "/assets/heightmap.png",
      {
        width: TERRAIN_CONFIG.width,
        height: TERRAIN_CONFIG.height,
        subdivisions: TERRAIN_CONFIG.subdivisions,
        minHeight: TERRAIN_CONFIG.minHeight,
        maxHeight: TERRAIN_CONFIG.maxHeight,
        updatable: false,
        onReady: (ground) => {
          ground.material = terrainMat;
          ground.receiveShadows = false;
          ground.freezeWorldMatrix();
          waterMat.addToRenderList(ground);
          terrainRef.current = ground;
          setTerrainReady(true);
        },
      },
      scene
    );
    terrain.receiveShadows = false;

    // Shared textured materials for 3D Posidonia plants (RGBA cutout blades + rhizome matte)
    const makeLeafMat = (name, url, emissive) => {
      const m = new StandardMaterial(name, scene);
      const tex = new Texture(url, scene);
      tex.hasAlpha = true;
      m.diffuseTexture = tex;
      m.useAlphaFromDiffuseTexture = true;
      m.alphaCutOff = 0.35;
      m.backFaceCulling = false;
      m.emissiveColor = emissive;
      m.specularColor = new Color3(0.06, 0.10, 0.08);
      return m;
    };

    const rhizomeMat = new StandardMaterial("rhizomeMat", scene);
    const rhizomeTex = new Texture("/assets/posidonia_rhizome.png", scene);
    rhizomeTex.uScale = 2;
    rhizomeTex.vScale = 2;
    rhizomeMat.diffuseTexture = rhizomeTex;
    rhizomeMat.specularColor = new Color3(0.04, 0.04, 0.04);

    const deadMatteMat = new StandardMaterial("deadMatteMat", scene);
    deadMatteMat.diffuseTexture = rhizomeTex;
    deadMatteMat.diffuseColor = new Color3(0.75, 0.55, 0.42);
    deadMatteMat.specularColor = new Color3(0.02, 0.02, 0.02);

    plantMaterialsRef.current = {
      healthy: makeLeafMat("leafHealthyMat", "/assets/posidonia_leaf.png", new Color3(0.05, 0.18, 0.09)),
      infected: makeLeafMat("leafInfectedMat", "/assets/posidonia_leaf_infected.png", new Color3(0.24, 0.08, 0.04)),
      disinfected: makeLeafMat("leafDisinfectedMat", "/assets/posidonia_leaf_disinfected.png", new Color3(0.05, 0.22, 0.24)),
      rhizome: rhizomeMat,
      dead_matte: deadMatteMat,
    };

    // DefaultRenderingPipeline (bloom, FXAA, tone mapping)
    const pipeline = new DefaultRenderingPipeline("defaultPipeline", true, scene, [camera]);
    pipeline.fxaaEnabled = true;
    pipeline.bloomEnabled = true;
    pipeline.bloomThreshold = 0.72;
    pipeline.bloomWeight = 0.28;
    pipeline.bloomKernel = 24;
    pipeline.bloomScale = 0.35;
    pipeline.imageProcessingEnabled = true;
    pipeline.imageProcessing.toneMappingEnabled = true;
    pipeline.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    pipeline.imageProcessing.exposure = 1.1;

    // Drone root scaled x30
    const droneRoot = new TransformNode("droneRoot", scene);
    droneRoot.scaling.setAll(DRONE_CONFIG.scale);
    droneRoot.position.set(0, 60, 0);
    droneRootRef.current = droneRoot;

    // Underwater AI Inspection Scan Cone
    const scanCone = MeshBuilder.CreateCylinder(
      "droneScanCone",
      { height: 2.8, diameterTop: 0.25, diameterBottom: 2.3, tessellation: 20 },
      scene
    );
    scanCone.position.set(0, -1.55, 0.2);
    const scanMat = new StandardMaterial("scanConeMat", scene);
    scanMat.diffuseColor = new Color3(0.15, 0.94, 0.80);
    scanMat.emissiveColor = new Color3(0.08, 0.62, 0.50);
    scanMat.alpha = 0.22;
    scanMat.backFaceCulling = false;
    scanCone.material = scanMat;
    scanCone.parent = droneRoot;
    scanCone.isVisible = false;
    scanConeRef.current = scanCone;

    // Targeted Disinfection Spray Plume Cone
    const sprayCone = MeshBuilder.CreateCylinder(
      "droneSprayCone",
      { height: 3.0, diameterTop: 0.2, diameterBottom: 2.6, tessellation: 20 },
      scene
    );
    sprayCone.position.set(0, -1.65, -0.05);
    const sprayMat = new StandardMaterial("sprayConeMat", scene);
    sprayMat.diffuseColor = new Color3(0.68, 0.36, 0.98);
    sprayMat.emissiveColor = new Color3(0.45, 0.18, 0.85);
    sprayMat.alpha = 0.32;
    sprayMat.backFaceCulling = false;
    sprayCone.material = sprayMat;
    sprayCone.parent = droneRoot;
    sprayCone.isVisible = false;
    sprayConeRef.current = sprayCone;

    // Lightweight Particle Systems (underwater bubbles + remedy spray droplets)
    const bubbleSys = new ParticleSystem("underwaterBubbles", 140, scene);
    bubbleSys.particleTexture = new Texture("/assets/caustics.png", scene);
    bubbleSys.emitter = droneRoot;
    bubbleSys.minEmitBox = new Vector3(-2, -1, -2);
    bubbleSys.maxEmitBox = new Vector3(2, 1, 2);
    bubbleSys.color1 = new Color4(0.55, 0.92, 1.0, 0.45);
    bubbleSys.color2 = new Color4(0.8, 1.0, 1.0, 0.25);
    bubbleSys.minSize = 1.2;
    bubbleSys.maxSize = 3.5;
    bubbleSys.minLifeTime = 0.9;
    bubbleSys.maxLifeTime = 2.0;
    bubbleSys.emitRate = 0;
    bubbleSys.direction1 = new Vector3(-4, 10, -4);
    bubbleSys.direction2 = new Vector3(4, 18, 4);
    bubbleSys.start();
    bubbleParticlesRef.current = bubbleSys;

    const spraySys = new ParticleSystem("sprayDroplets", 180, scene);
    spraySys.particleTexture = new Texture("/assets/caustics.png", scene);
    spraySys.emitter = droneRoot;
    spraySys.minEmitBox = new Vector3(-0.4, -0.4, -0.4);
    spraySys.maxEmitBox = new Vector3(0.4, -0.2, 0.4);
    spraySys.color1 = new Color4(0.75, 0.45, 1.0, 0.75);
    spraySys.color2 = new Color4(0.25, 0.9, 0.85, 0.5);
    spraySys.minSize = 2.0;
    spraySys.maxSize = 5.5;
    spraySys.minLifeTime = 0.8;
    spraySys.maxLifeTime = 1.6;
    spraySys.emitRate = 0;
    spraySys.direction1 = new Vector3(-16, -42, -16);
    spraySys.direction2 = new Vector3(16, -24, 16);
    spraySys.start();
    sprayParticlesRef.current = spraySys;

    // Underwater headlamp / inspection light under the drone
    const droneLight = new PointLight("droneUnderwaterLight", new Vector3(0, -1, 0), scene);
    droneLight.diffuse = new Color3(0.60, 0.96, 1.0);
    droneLight.intensity = 0;
    droneLight.range = 460;
    droneLight.parent = droneRoot;
    droneLightRef.current = droneLight;

    // Load drone.glb (<1MB) with box placeholder fallback
    SceneLoader.ImportMeshAsync("", "/models/", "drone.glb", scene)
      .then((res) => {
        res.meshes.forEach((m) => {
          m.parent = droneRoot;
        });
      })
      .catch(() => {
        const fallback = MeshBuilder.CreateBox("dronePlaceholder", { size: 1.5 }, scene);
        const fMat = new StandardMaterial("dronePlaceholderMat", scene);
        fMat.diffuseColor = new Color3(0.06, 0.78, 0.52);
        fMat.emissiveColor = new Color3(0.03, 0.25, 0.16);
        fallback.material = fMat;
        fallback.parent = droneRoot;
      });

    // Shift + Click on water/terrain sends the drone to any part of the Gabes coast
    scene.onPointerObservable.add((pointerInfo) => {
      if (pointerInfo.type === 1 && pointerInfo.event.shiftKey) {
        const pick = scene.pick(scene.pointerX, scene.pointerY);
        if (pick?.hit && pick.pickedPoint && onManualMoveRef.current) {
          const gps = sceneToGps(
            pick.pickedPoint.x,
            telemetryRef.current?.drone?.alt_m ?? 40,
            pick.pickedPoint.z
          );
          onManualMoveRef.current({
            lat: gps.lat,
            lon: gps.lon,
            alt_m: telemetryRef.current?.drone?.alt_m ?? 40,
            phase: "Navigation Manuelle Côte Gabès",
          });
        }
      }
    });

    // Groups for dynamic markers
    alertsGroupRef.current = new TransformNode("alertsGroup", scene);
    posGroupRef.current = new TransformNode("posidoniaGroup", scene);
    missionsGroupRef.current = new TransformNode("missionsGroup", scene);

    // SceneOptimizer targeting 60 FPS
    const optOptions = SceneOptimizerOptions.ModerateDegradationAllowed(60);
    optOptions.trackerDuration = 1500;
    SceneOptimizer.OptimizeAsync(scene, optOptions);

    // Render loop: smooth drone motion, caustics scroll, plant sway, underwater atmosphere
    let frameCounter = 0;
    let lastTick = performance.now();
    let lastUwState = false;
    let lastReportedFps = 60;

    engine.runRenderLoop(() => {
      if (causticsPlane.isVisible) {
        causticsTex.uOffset += 0.00035;
        causticsTex.vOffset += 0.00022;
      }

      if (droneRootRef.current) {
        droneRootRef.current.position = Vector3.Lerp(
          droneRootRef.current.position,
          droneTargetPosRef.current,
          0.18
        );
      }

      if (followDroneRef.current && droneRootRef.current) {
        const pos = droneRootRef.current.position;
        camera.target = Vector3.Lerp(camera.target, pos, 0.14);

        const zone = pos.y < 0 ? "underwater" : "aerial";
        if (zone !== prevDroneZoneRef.current) {
          prevDroneZoneRef.current = zone;
          if (zone === "underwater") {
            camera.radius = 200;
            camera.beta = 1.38;
          } else {
            camera.radius = 520;
            camera.beta = 1.10;
          }
        }
      }

      const camUnderwater = camera.position.y < -1.5;
      if (camUnderwater !== lastUwState) {
        lastUwState = camUnderwater;
        setIsUnderwaterView(camUnderwater);
        causticsPlane.isVisible = camUnderwater;
        if (camUnderwater) {
          scene.fogDensity = 0.00020;
          scene.fogColor = new Color3(0.02, 0.19, 0.27);
          scene.clearColor = new Color4(0.02, 0.15, 0.22, 1.0);
          causticsMat.alpha = 0.22;
        } else {
          scene.fogDensity = LOOK_CONFIG.fogDensity;
          scene.fogColor = new Color3(0.10, 0.20, 0.28);
          scene.clearColor = new Color4(0.05, 0.12, 0.18, 1.0);
        }
      }

      scene.render();
      frameCounter += 1;
      const now = performance.now();
      if (now - lastTick >= 1000) {
        const nextFps = Math.round((frameCounter * 1000) / (now - lastTick));
        if (Math.abs(nextFps - lastReportedFps) >= 2) {
          lastReportedFps = nextFps;
          setFps(nextFps);
        }
        frameCounter = 0;
        lastTick = now;
      }
    });

    const handleResize = () => engine.resize();
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      pipeline.dispose();
      scene.dispose();
      engine.dispose();
    };
  }, []);

  // Keyboard controls: WASD / Arrows to fly across Gabes coast, E/Q for altitude/dive, G for Geolocation
  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea") return;

      const key = e.key.toLowerCase();
      if (key === "g") return;

      const d = telemetryRef.current?.drone;
      if (!d || !onManualMoveRef.current) return;

      const stepLat = 0.0014;
      const stepLon = 0.0016;
      let nextLat = d.lat;
      let nextLon = d.lon;
      let nextAlt = d.alt_m;
      let nextCap = d.cap_deg;
      let moved = false;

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
        nextAlt = Math.min(d.alt_m + 14, 180);
        moved = true;
      } else if (key === "q") {
        nextAlt = Math.max(d.alt_m - 14, -120);
        moved = true;
      }

      if (moved) {
        e.preventDefault();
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
  }, [onTriggerGeolocate]);

  // Update Drone target position, heading, underwater scan cone, spray plume, and 600-point CreateLines trail
  useEffect(() => {
    const scene = sceneRef.current;
    const droneRoot = droneRootRef.current;
    if (!scene || !droneRoot || !telemetry?.drone) return;

    const { lat, lon, alt_m, cap_deg, spraying } = telemetry.drone;
    const pos = gpsToScene(lat, lon, alt_m);

    let safeY = pos.y;
    if (terrainRef.current) {
      const groundY = terrainRef.current.getHeightAtCoordinates(pos.x, pos.z);
      if (typeof groundY === "number" && Number.isFinite(groundY)) {
        safeY = Math.max(pos.y, groundY + 22);
      }
    }

    droneTargetPosRef.current.set(pos.x, safeY, pos.z);
    droneRoot.rotation.y = (cap_deg * Math.PI) / 180;

    const underwaterInspect = safeY < 8;
    if (scanConeRef.current) {
      scanConeRef.current.isVisible = underwaterInspect && !spraying;
    }
    if (sprayConeRef.current) {
      sprayConeRef.current.isVisible = Boolean(spraying);
    }
    if (droneLightRef.current) {
      droneLightRef.current.intensity = underwaterInspect ? 2.6 : 0;
    }
    if (bubbleParticlesRef.current) {
      bubbleParticlesRef.current.emitRate = safeY < 0 ? 36 : 0;
    }
    if (sprayParticlesRef.current) {
      sprayParticlesRef.current.emitRate = spraying ? 75 : 0;
    }

    if (trail.length === 0) {
      trailPointsRef.current = [];
    } else {
      const nextVec = new Vector3(pos.x, safeY, pos.z);
      const pts = trailPointsRef.current;
      const prev = pts[pts.length - 1];
      if (!prev || Vector3.DistanceSquared(prev, nextVec) > 4) {
        pts.push(nextVec);
        if (pts.length > DRONE_CONFIG.trailMaxPoints) {
          pts.shift();
        }
      }

      if (pts.length >= 2) {
        if (trailMeshRef.current) {
          trailMeshRef.current.dispose();
        }
        const line = MeshBuilder.CreateLines("droneTrail", { points: pts }, scene);
        line.color = new Color3(0.22, 0.88, 0.72);
        line.isPickable = false;
        trailMeshRef.current = line;
      }
    }
  }, [telemetry, trail, terrainReady]);

  // Render Alerts: cylinder markers colored by severity + ring of radius sqrt(surf * 10000 / pi) m
  useEffect(() => {
    const scene = sceneRef.current;
    const group = alertsGroupRef.current;
    if (!scene || !group) return;

    group.getChildMeshes().forEach((m) => m.dispose());

    alerts.forEach((alert, idx) => {
      const pos = gpsToScene(alert.lat, alert.lon, 0);
      const col = SEV_COLORS[alert.sev?.toLowerCase()] || SEV_COLORS.moyenne;
      const radiusM = alertRadiusMeters(alert.surf);

      const cyl = MeshBuilder.CreateCylinder(
        `alertCyl_${alert.id}_${idx}`,
        { height: 140, diameterTop: 22, diameterBottom: 36, tessellation: 16 },
        scene
      );
      cyl.position.set(pos.x, 70, pos.z);
      const mat = new StandardMaterial(`alertMat_${alert.id}_${idx}`, scene);
      mat.diffuseColor = col;
      mat.emissiveColor = col.scale(0.65);
      mat.alpha = 0.80;
      cyl.material = mat;
      cyl.parent = group;

      const ringPts = buildCirclePoints(pos.x, 3, pos.z, radiusM, 56);
      const ring = MeshBuilder.CreateLines(
        `alertRing_${alert.id}_${idx}`,
        { points: ringPts },
        scene
      );
      ring.color = col;
      ring.parent = group;
    });
  }, [alerts]);

  // Render Realistic Textured 3D Posidonia Oceanica Plants on the Seabed
  useEffect(() => {
    const scene = sceneRef.current;
    const group = posGroupRef.current;
    const mats = plantMaterialsRef.current;
    if (!scene || !group || !mats) return;

    group.getChildMeshes().forEach((m) => m.dispose());
    group.getChildren().forEach((c) => c.dispose());
    plantClustersRef.current = [];

    if (!showPosidoniaBeacons) return;

    const healthyLeaves = [];
    const infectedLeaves = [];
    const disinfectedLeaves = [];
    const rhizomeMeshes = [];
    const deadMeshes = [];
    const hazeMeshes = [];
    const beaconMeshes = [];

    posidoniaSites.slice(0, 80).forEach((site, idx) => {
      const pos = gpsToScene(site.lat, site.lon, 0);
      const ringColor = POSIDONIA_RING_COLORS[site.status] || POSIDONIA_RING_COLORS.healthy;
      const radiusM = alertRadiusMeters(site.surf_ha || 1.0);

      let seabedY = -Math.abs(site.depth_m || 6) * 10;
      if (terrainRef.current) {
        const gy = terrainRef.current.getHeightAtCoordinates(pos.x, pos.z);
        if (typeof gy === "number" && Number.isFinite(gy)) {
          seabedY = gy;
        }
      }

      const baseDisc = MeshBuilder.CreateDisc(
        `rhizomeDisc_${idx}`,
        { radius: 42, tessellation: 14 },
        scene
      );
      baseDisc.rotation.x = Math.PI / 2;
      baseDisc.position.set(pos.x, seabedY + 1.5, pos.z);
      if (site.status === "dead_matte") deadMeshes.push(baseDisc);
      else rhizomeMeshes.push(baseDisc);

      if (site.status !== "dead_matte") {
        const targetArr =
          site.status === "infected"
            ? infectedLeaves
            : site.status === "disinfected"
            ? disinfectedLeaves
            : healthyLeaves;

        const tuftOffsets = [
          [0, 0],
          [20, 15],
          [-18, 14],
          [14, -20],
          [-20, -14],
        ];
        const h = site.status === "infected" ? 26 : 34;

        tuftOffsets.forEach(([ox, oz], tIdx) => {
          for (let p = 0; p < 2; p++) {
            const plane = MeshBuilder.CreatePlane(
              `leaf_${idx}_${tIdx}_${p}`,
              { width: 22, height: h },
              scene
            );
            plane.position.set(pos.x + ox, seabedY + h * 0.45, pos.z + oz);
            plane.rotation.y = (p * Math.PI) / 2 + tIdx * 0.45;
            plane.rotation.z = 0.05 * (p === 0 ? 1 : -1);
            targetArr.push(plane);
          }
        });
      }

      if (site.status === "infected") {
        const haze = MeshBuilder.CreateSphere(
          `infectedHaze_${idx}`,
          { diameter: 74, segments: 8 },
          scene
        );
        haze.position.set(pos.x, seabedY + 16, pos.z);
        haze.scaling.set(1.3, 0.55, 1.3);
        hazeMeshes.push(haze);
      }

      const beacon = MeshBuilder.CreateCylinder(
        `posBeacon_${idx}`,
        { height: Math.max(38, Math.abs(seabedY) + 24), diameterTop: 4, diameterBottom: 12, tessellation: 8 },
        scene
      );
      beacon.position.set(pos.x, seabedY / 2 + 10, pos.z);
      const bMat = new StandardMaterial(`posBeaconMat_${idx}`, scene);
      bMat.diffuseColor = ringColor;
      bMat.emissiveColor = ringColor.scale(0.5);
      bMat.alpha = 0.36;
      bMat.freeze();
      beacon.material = bMat;
      beacon.freezeWorldMatrix();
      beacon.parent = group;
      beaconMeshes.push(beacon);

      const ringPts = buildCirclePoints(pos.x, seabedY + 3, pos.z, radiusM, 32);
      const ring = MeshBuilder.CreateLines(`posRing_${idx}`, { points: ringPts }, scene);
      ring.color = ringColor;
      ring.isPickable = false;
      ring.freezeWorldMatrix();
      ring.parent = group;
    });

    const mergeGroup = (meshes, mat, name) => {
      if (meshes.length === 0) return;
      const merged = Mesh.MergeMeshes(meshes, true, true, undefined, false, false);
      if (merged) {
        merged.name = name;
        merged.material = mat;
        merged.isPickable = false;
        merged.freezeWorldMatrix();
        merged.parent = group;
      }
    };

    mergeGroup(healthyLeaves, mats.healthy, "mergedHealthyLeaves");
    mergeGroup(infectedLeaves, mats.infected, "mergedInfectedLeaves");
    mergeGroup(disinfectedLeaves, mats.disinfected, "mergedDisinfectedLeaves");
    mergeGroup(rhizomeMeshes, mats.rhizome, "mergedRhizomes");
    mergeGroup(deadMeshes, mats.dead_matte, "mergedDeadMattes");

    if (hazeMeshes.length > 0) {
      const hazeMat = new StandardMaterial("sharedInfectedHazeMat", scene);
      hazeMat.diffuseColor = new Color3(0.96, 0.25, 0.35);
      hazeMat.emissiveColor = new Color3(0.45, 0.08, 0.12);
      hazeMat.alpha = 0.24;
      hazeMat.freeze();
      mergeGroup(hazeMeshes, hazeMat, "mergedInfectedHazes");
    }

    plantClustersRef.current = [];
  }, [posidoniaSites, showPosidoniaBeacons, terrainReady]);

  // Render Disinfection Mission Polygons in 3D
  useEffect(() => {
    const scene = sceneRef.current;
    const group = missionsGroupRef.current;
    if (!scene || !group) return;

    group.getChildMeshes().forEach((m) => m.dispose());

    missions.forEach((mission, idx) => {
      if (!Array.isArray(mission.zone) || mission.zone.length < 3) return;
      const pts = mission.zone.map(([lat, lon]) => {
        const s = gpsToScene(lat, lon, 6);
        return new Vector3(s.x, s.y, s.z);
      });
      pts.push(pts[0].clone());
      const polyLine = MeshBuilder.CreateLines(
        `missionPoly_${mission.mission}_${idx}`,
        { points: pts },
        scene
      );
      polyLine.color =
        mission.status === "completed"
          ? new Color3(0.22, 0.74, 0.97)
          : new Color3(0.68, 0.35, 0.98);
      polyLine.parent = group;
    });
  }, [missions]);

  // Fly camera when focusTarget changes
  useEffect(() => {
    const camera = cameraRef.current;
    if (!camera || !focusTarget) return;
    setFollowDrone(false);
    const s = gpsToScene(focusTarget.lat, focusTarget.lon, 0);
    let targetY = -30;
    if (terrainRef.current) {
      const gy = terrainRef.current.getHeightAtCoordinates(s.x, s.z);
      if (typeof gy === "number" && Number.isFinite(gy)) targetY = gy + 15;
    }
    camera.target = new Vector3(s.x, targetY, s.z);
    camera.radius = 230;
    camera.beta = 1.32;
  }, [focusTarget]);

  const setPresetView = (preset) => {
    const camera = cameraRef.current;
    if (!camera) return;
    setFollowDrone(false);
    if (preset === "overview") {
      camera.target = new Vector3(0, 0, 0);
      camera.alpha = -Math.PI / 3;
      camera.beta = Math.PI / 3.1;
      camera.radius = 8500;
    } else if (preset === "gct") {
      const s = gpsToScene(33.914, 10.124, 0);
      let gy = -48;
      if (terrainRef.current) {
        const h = terrainRef.current.getHeightAtCoordinates(s.x, s.z);
        if (typeof h === "number" && Number.isFinite(h)) gy = h + 15;
      }
      camera.target = new Vector3(s.x, gy, s.z);
      camera.alpha = -Math.PI / 4;
      camera.beta = 1.35;
      camera.radius = 220;
    } else if (preset === "underwater") {
      const dPos = droneRootRef.current?.position || new Vector3(0, -40, 0);
      camera.target = dPos.clone();
      camera.beta = 1.38;
      camera.radius = 190;
    }
  };

  const d = telemetry?.drone;
  const perf = telemetry?.perf;
  const phaseLabel =
    d?.phase ||
    (d?.spraying
      ? "Épandage Remède Ciblé"
      : d && d.alt_m < 0
      ? "Plongée · Inspection Posidonia"
      : "Surveillance Aérienne");

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <canvas ref={canvasRef} className="twin-canvas" />

      <div className="hud-overlay">
        <div className="hud-card">
          <div className="hud-title">
            <span>{phaseLabel}</span>
            <span style={{ color: wsConnected ? "#10b981" : "#f59e0b" }}>
              {isUnderwaterView ? "SOUS L'EAU · " : ""}
              {fps} FPS
            </span>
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
              <div className="metric-label">Altitude / Prof.</div>
              <div className="metric-val" style={{ color: d && d.alt_m < 0 ? "#38bdf8" : undefined }}>
                {d
                  ? `${d.alt_m < 0 ? `Sous l'eau ${d.alt_m.toFixed(1)}` : `+${d.alt_m.toFixed(1)}`} m · ${Math.round(d.cap_deg)}°`
                  : "—"}
              </div>
            </div>
            <div>
              <div className="metric-label">Vitesse / Trace</div>
              <div className="metric-val">
                {d ? `${d.vitesse_ms.toFixed(1)} m/s · ${trail.length}/600` : "0/600"}
              </div>
            </div>
          </div>
        </div>

        <div className="hud-card">
          <div className="hud-title">
            <span>Géolocalisation Active · Côte de Gabès</span>
            <Navigation size={13} />
          </div>
          <div className="hud-actions" style={{ marginBottom: 8 }}>
            <button
              className={`btn ${autoGeolocate ? "btn-primary" : ""}`}
              onClick={onToggleAutoGeolocate}
              title="Détecte et sauvegarde automatiquement les coordonnées GPS de Posidonia le long de la côte"
            >
              <MapPin size={13} />
              Auto-Géoloc: {autoGeolocate ? "ON" : "OFF"}
            </button>
            <button
              className="btn btn-amber"
              onClick={onTriggerGeolocate}
              title="Raccourci clavier : touche G"
            >
              <Crosshair size={13} />
              Capturer GPS [G]
            </button>
          </div>
          <div className="muted-line" style={{ fontSize: 11 }}>
            Clavier: <b>WASD / Flèches</b> piloter · <b>Q / E</b> plonger/monter · <b>G</b>{" "}
            géolocaliser · <b>Shift+Clic</b> aller sur la côte
          </div>
          {lastGeolocEvent && (
            <div
              className="coords-line"
              style={{
                marginTop: 6,
                padding: "5px 8px",
                borderRadius: 6,
                background: "rgba(16, 185, 129, 0.14)",
                border: "1px solid rgba(16, 185, 129, 0.35)",
              }}
            >
              {lastGeolocEvent}
            </div>
          )}
        </div>

        <div className="hud-card">
          <div className="hud-title">
            <span>Performance Carte Embarquée</span>
            <Sparkles size={13} />
          </div>
          <div className="perf-grid">
            <div>
              <div className="metric-label">Latence</div>
              <div className="metric-val">{perf ? `${perf.latence_ms} ms` : "—"}</div>
            </div>
            <div>
              <div className="metric-label">FPS IA</div>
              <div className="metric-val">{perf ? perf.fps : "—"}</div>
            </div>
            <div>
              <div className="metric-label">RAM</div>
              <div className="metric-val">{perf ? `${perf.ram_mo} Mo` : "—"}</div>
            </div>
            <div>
              <div className="metric-label">Puissance</div>
              <div className="metric-val">{perf ? `${perf.puissance_w} W` : "—"}</div>
            </div>
            <div>
              <div className="metric-label">Énergie/img</div>
              <div className="metric-val">{perf ? `${perf.energie_j_par_image} J` : "—"}</div>
            </div>
            <div>
              <div className="metric-label">Modèle</div>
              <div className="metric-val">{perf ? `${perf.taille_modele_mo} Mo` : "—"}</div>
            </div>
          </div>
        </div>

        <div className="hud-card">
          <div className="hud-actions">
            <button
              className={`btn ${followDrone ? "btn-primary" : ""}`}
              onClick={() => setFollowDrone((v) => !v)}
            >
              <Crosshair size={13} />
              {followDrone ? "Suivi Drone ON" : "Suivre Drone"}
            </button>
            <button className="btn" onClick={() => setPresetView("underwater")}>
              <Waves size={13} />
              Vue Plongée
            </button>
            <button className="btn" onClick={() => setPresetView("overview")}>
              <Eye size={13} />
              Golfe
            </button>
            <button className="btn" onClick={() => setPresetView("gct")}>
              <Compass size={13} />
              Plantes GCT
            </button>
            <button
              className={`btn ${showPosidoniaBeacons ? "btn-primary" : ""}`}
              onClick={() => setShowPosidoniaBeacons((v) => !v)}
            >
              <Layers size={13} />
              Herbiers 3D
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default memo(Twin3DView);
