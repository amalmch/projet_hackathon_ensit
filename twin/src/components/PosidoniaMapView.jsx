import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { BBOX, ORIGIN, alertRadiusMeters } from "../constants/geo.js";
import { Download, Layers, MapPin, Navigation, PlusCircle, ShieldAlert, SlidersHorizontal } from "lucide-react";

const STATUS_META = {
  healthy: { label: "Herbier Sain (Interdit)", color: "#10b981" },
  infected: { label: "Contaminée", color: "#d9c79b" },
  dead_matte: { label: "Matte Morte", color: "#a08660" },
  disinfected: { label: "Désinfectée", color: "#38bdf8" },
};

function makeCirclePolygon(lat, lon, radiusMeters, steps = 40) {
  const coords = [];
  const dLat = radiusMeters / 110922;
  const dLon = radiusMeters / 92439;
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    coords.push([lon + Math.cos(angle) * dLon, lat + Math.sin(angle) * dLat]);
  }
  return coords;
}

function buildGridGeoJSON() {
  const features = [];
  for (let lon = BBOX.lonMin; lon <= BBOX.lonMax + 1e-6; lon += 0.05) {
    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [lon, BBOX.latMin],
          [lon, BBOX.latMax],
        ],
      },
      properties: { label: `${lon.toFixed(2)}°E` },
    });
  }
  for (let lat = BBOX.latMin; lat <= BBOX.latMax + 1e-6; lat += 0.05) {
    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [BBOX.lonMin, lat],
          [BBOX.lonMax, lat],
        ],
      },
      properties: { label: `${lat.toFixed(2)}°N` },
    });
  }
  return { type: "FeatureCollection", features };
}

function PosidoniaMapView({
  compact = false,
  telemetry,
  trail,
  alerts,
  posidoniaSites,
  missions,
  onSavePosidonia,
  onSelectSiteForMission,
  onFocusIn3D,
  onManualMoveDrone,
  onTriggerGeolocate,
  focusTarget,
  boats = [],
  curtains = [],
  plume = null,
  labels = [],
  route = [],
}) {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const popupRef = useRef(null);

  const [statusFilter, setStatusFilter] = useState("all");
  const [toolsOpen, setToolsOpen] = useState(!compact);
  const [showMask, setShowMask] = useState(true);
  const [basemap, setBasemap] = useState("satellite"); // "satellite" | "osm"
  const [pinMode, setPinMode] = useState(false);
  const [flyMode, setFlyMode] = useState(false);
  const [newPinStatus, setNewPinStatus] = useState("infected");
  const pinModeRef = useRef(false);
  const flyModeRef = useRef(false);
  const newPinStatusRef = useRef("infected");
  const callbacksRef = useRef({
    onSavePosidonia,
    onManualMoveDrone,
    onFocusIn3D,
    onSelectSiteForMission,
  });

  useEffect(() => {
    callbacksRef.current = {
      onSavePosidonia,
      onManualMoveDrone,
      onFocusIn3D,
      onSelectSiteForMission,
    };
  }, [onSavePosidonia, onManualMoveDrone, onFocusIn3D, onSelectSiteForMission]);

  useEffect(() => {
    setToolsOpen(!compact);
  }, [compact]);

  useEffect(() => {
    pinModeRef.current = pinMode;
  }, [pinMode]);

  useEffect(() => {
    flyModeRef.current = flyMode;
  }, [flyMode]);

  useEffect(() => {
    newPinStatusRef.current = newPinStatus;
  }, [newPinStatus]);

  const filteredSites = useMemo(() => {
    if (statusFilter === "all") return posidoniaSites;
    return posidoniaSites.filter((s) => s.status === statusFilter);
  }, [posidoniaSites, statusFilter]);

  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const map = new maplibregl.Map({
      container,
      center: [ORIGIN.lon, ORIGIN.lat],
      zoom: 11.4,
      minZoom: 9.5,
      maxZoom: 17,
      style: {
        version: 8,
        sources: {
          satellite: {
            type: "raster",
            tiles: [
              "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
            ],
            tileSize: 256,
            attribution: "Esri World Imagery / PosidoniaGuard",
          },
          osm: {
            type: "raster",
            tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
            tileSize: 256,
            attribution: "OpenStreetMap / PosidoniaGuard",
          },
          seabedMask: {
            type: "image",
            url: "/assets/seabed_mask.png",
            coordinates: [
              [BBOX.lonMin, BBOX.latMax], // top-left (NW)
              [BBOX.lonMax, BBOX.latMax], // top-right (NE)
              [BBOX.lonMax, BBOX.latMin], // bottom-right (SE)
              [BBOX.lonMin, BBOX.latMin], // bottom-left (SW)
            ],
          },
          gabesGrid: {
            type: "geojson",
            data: buildGridGeoJSON(),
          },
          droneTrail: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          dronePoint: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          alertZones: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          missionPolygons: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          posidoniaZones: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          posidoniaPoints: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          plumeZone: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          curtainLines: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          plannedRoute: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
          boatPoints: {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
          },
        },
        layers: [
          {
            id: "bg-sea",
            type: "background",
            paint: { "background-color": "#0a3a4a" },
          },
          {
            id: "satellite-basemap",
            type: "raster",
            source: "satellite",
            paint: {
              "raster-opacity": 0.92,
              "raster-brightness-max": 0.85,
              "raster-saturation": -0.15,
            },
          },
          {
            id: "osm-basemap",
            type: "raster",
            source: "osm",
            layout: { visibility: "none" },
            paint: { "raster-opacity": 0.85 },
          },
          {
            id: "seabed-mask-layer",
            type: "raster",
            source: "seabedMask",
            paint: { "raster-opacity": 0.45 },
          },
          {
            id: "gabes-grid-layer",
            type: "line",
            source: "gabesGrid",
            paint: {
              "line-color": "rgba(56, 189, 248, 0.25)",
              "line-width": 1,
              "line-dasharray": [3, 3],
            },
          },
          {
            id: "alert-zones-fill",
            type: "fill",
            source: "alertZones",
            paint: {
              "fill-color": ["get", "color"],
              "fill-opacity": 0.16,
            },
          },
          {
            id: "alert-zones-line",
            type: "line",
            source: "alertZones",
            paint: {
              "line-color": ["get", "color"],
              "line-width": 2,
            },
          },
          {
            id: "plume-fill",
            type: "fill",
            source: "plumeZone",
            paint: { "fill-color": "#f3efe2", "fill-opacity": 0.55 },
          },
          {
            id: "plume-line",
            type: "line",
            source: "plumeZone",
            paint: { "line-color": "#ffffff", "line-width": 1.5, "line-dasharray": [2, 2] },
          },
          {
            id: "mission-polygons-fill",
            type: "fill",
            source: "missionPolygons",
            paint: {
              "fill-color": ["get", "color"],
              "fill-opacity": 0.22,
            },
          },
          {
            id: "mission-polygons-line",
            type: "line",
            source: "missionPolygons",
            paint: {
              "line-color": ["get", "color"],
              "line-width": 2.5,
              "line-dasharray": [2, 1],
            },
          },
          {
            id: "posidonia-zones-fill",
            type: "fill",
            source: "posidoniaZones",
            paint: {
              "fill-color": ["get", "color"],
              "fill-opacity": 0.2,
            },
          },
          {
            id: "posidonia-zones-outline",
            type: "line",
            source: "posidoniaZones",
            paint: {
              "line-color": ["get", "color"],
              "line-width": 1.6,
            },
          },
          {
            id: "drone-trail-line",
            type: "line",
            source: "droneTrail",
            paint: {
              "line-color": "#5fe0a4",
              "line-width": 2.6,
              "line-opacity": 0.85,
            },
          },
          {
            id: "posidonia-points-circle",
            type: "circle",
            source: "posidoniaPoints",
            paint: {
              "circle-radius": 7,
              "circle-color": ["get", "color"],
              "circle-stroke-color": "#ffffff",
              "circle-stroke-width": 2,
            },
          },
          {
            id: "planned-route",
            type: "line",
            source: "plannedRoute",
            paint: { "line-color": "#ffffff", "line-width": 2, "line-dasharray": [2, 2], "line-opacity": 0.85 },
          },
          {
            id: "curtain-line",
            type: "line",
            source: "curtainLines",
            paint: { "line-color": "#ffd166", "line-width": 5, "line-dasharray": [1, 1] },
          },
          {
            id: "boat-points",
            type: "circle",
            source: "boatPoints",
            paint: {
              "circle-radius": 7,
              "circle-color": "#ffd166",
              "circle-stroke-color": "#5a3d00",
              "circle-stroke-width": 2,
            },
          },
          {
            id: "drone-point-circle",
            type: "circle",
            source: "dronePoint",
            paint: {
              "circle-radius": 9,
              "circle-color": "#fbbf24",
              "circle-stroke-color": "#ffffff",
              "circle-stroke-width": 2.5,
            },
          },
        ],
      },
    });

    map.addControl(new maplibregl.NavigationControl(), "bottom-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
    mapRef.current = map;

    map.on("click", (e) => {
      const cb = callbacksRef.current;
      if (flyModeRef.current && cb.onManualMoveDrone) {
        const lat = Number(e.lngLat.lat.toFixed(6));
        const lon = Number(e.lngLat.lng.toFixed(6));
        cb.onManualMoveDrone({
          lat,
          lon,
          alt_m: -42,
          phase: "Inspection Côtière · Géoloc",
        });
        setFlyMode(false);
        return;
      }

      if (pinModeRef.current && cb.onSavePosidonia) {
        const lat = Number(e.lngLat.lat.toFixed(6));
        const lon = Number(e.lngLat.lng.toFixed(6));
        const st = newPinStatusRef.current;
        cb.onSavePosidonia({
          name: `Point Manuel (${st})`,
          status: st,
          lat,
          lon,
          depth_m: 6.5,
          surf_ha: 1.5,
          confidence: 0.92,
          infection_cause: st === "infected" ? "Marquage opérateur — pollution détectée" : "",
          notes: "Enregistré manuellement sur la carte de géolocalisation.",
          detected_by: "Opérateur + Carte",
        });
        setPinMode(false);
        return;
      }

      const features = map.queryRenderedFeatures(e.point, {
        layers: ["posidonia-points-circle"],
      });
      if (features.length > 0) {
        const props = features[0].properties;
        const lat = Number(props.lat);
        const lon = Number(props.lon);
        if (cb.onSelectSiteForMission) {
          cb.onSelectSiteForMission({ ...props, lat, lon });
        }
        if (popupRef.current) popupRef.current.remove();

        const wrap = document.createElement("div");
        wrap.style.minWidth = "210px";

        const title = document.createElement("div");
        title.style.cssText = "font-weight:700;font-size:13px;margin-bottom:4px";
        title.textContent = props.name || "Herbier Posidonia";
        wrap.appendChild(title);

        const coords = document.createElement("div");
        coords.style.cssText = "font-size:11px;color:#0e7490;font-family:monospace;margin-bottom:6px";
        coords.textContent = `${lat.toFixed(6)}°N, ${lon.toFixed(6)}°E`;
        wrap.appendChild(coords);

        const meta = document.createElement("div");
        meta.style.cssText = "font-size:11px;color:#33595f;margin-bottom:6px";
        meta.innerHTML = props.pg_id
          ? `Niveau : <b>${props.niveau_label || props.status}</b>` + (props.evolution_pct != null && props.evolution_pct !== "null" ? `<br/>Évolution : <b>${Number(props.evolution_pct) > 0 ? "+" : ""}${props.evolution_pct} %</b>` : "")
          : `Statut: <b>${STATUS_META[props.status]?.label || props.status}</b><br/>Surface: <b>${props.surf_ha} ha</b> · Profondeur: <b>${props.depth_m} m</b>`;
        wrap.appendChild(meta);

        if (props.infection_cause) {
          const cause = document.createElement("div");
          cause.style.cssText = "font-size:11px;color:#a8392a;margin-bottom:6px";
          cause.textContent = props.infection_cause;
          wrap.appendChild(cause);
        }

        if (cb.onFocusIn3D) {
          const btn3d = document.createElement("button");
          btn3d.className = "btn btn-primary sm";
          btn3d.style.width = "100%";
          btn3d.textContent = "Voir dans le Jumeau 3D";
          btn3d.onclick = () => cb.onFocusIn3D({ lat, lon });
          wrap.appendChild(btn3d);
        }

        popupRef.current = new maplibregl.Popup()
          .setLngLat([lon, lat])
          .setDOMContent(wrap)
          .addTo(map);
      }
    });

    map.on("mouseenter", "posidonia-points-circle", () => {
      if (!pinModeRef.current && !flyModeRef.current) map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "posidonia-points-circle", () => {
      map.getCanvas().style.cursor = pinModeRef.current || flyModeRef.current ? "crosshair" : "";
    });

    let rafId = 0;
    const scheduleResize = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (mapRef.current && container.clientWidth > 0 && container.clientHeight > 0) {
          mapRef.current.resize();
        }
      });
    };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleResize) : null;
    if (ro) ro.observe(container);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
      if (popupRef.current) {
        popupRef.current.remove();
        popupRef.current = null;
      }
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update cursor when pinMode or flyMode toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = pinMode || flyMode ? "crosshair" : "";
  }, [pinMode, flyMode]);

  // Fly map when focusTarget updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget) return;
    map.flyTo({
      center: [focusTarget.lon, focusTarget.lat],
      zoom: 14.2,
      duration: 900,
    });
  }, [focusTarget]);

  // Toggle seabed mask layer visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      if (!map.getLayer("seabed-mask-layer")) return false;
      map.setLayoutProperty("seabed-mask-layer", "visibility", showMask ? "visible" : "none");
      return true;
    };
    if (!apply()) {
      map.once("load", apply);
      return () => map.off("load", apply);
    }
  }, [showMask]);

  // Switch between Esri Satellite and OpenStreetMap basemap
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      if (!map.getLayer("satellite-basemap") || !map.getLayer("osm-basemap")) return false;
      map.setLayoutProperty(
        "satellite-basemap",
        "visibility",
        basemap === "satellite" ? "visible" : "none"
      );
      map.setLayoutProperty(
        "osm-basemap",
        "visibility",
        basemap === "osm" ? "visible" : "none"
      );
      return true;
    };
    if (!apply()) {
      map.once("load", apply);
      return () => map.off("load", apply);
    }
  }, [basemap]);

  // Sync Posidonia saved sites
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const ptsSrc = map.getSource("posidoniaPoints");
      const zonesSrc = map.getSource("posidoniaZones");
      if (!ptsSrc || !zonesSrc) return false;

      ptsSrc.setData({
        type: "FeatureCollection",
        features: filteredSites.map((s) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [s.lon, s.lat] },
          properties: {
            ...s,
            color: s.color || STATUS_META[s.status]?.color || "#10b981",
          },
        })),
      });

      zonesSrc.setData({
        type: "FeatureCollection",
        features: filteredSites.map((s) => ({
          type: "Feature",
          geometry: {
            type: "Polygon",
            coordinates: [makeCirclePolygon(s.lat, s.lon, alertRadiusMeters(s.surf_ha || 1.0))],
          },
          properties: {
            id: s.id,
            color: s.color || STATUS_META[s.status]?.color || "#10b981",
          },
        })),
      });
      return true;
    };

    if (!apply()) {
      map.once("load", apply);
      return () => map.off("load", apply);
    }
  }, [filteredSites]);

  // Sync Alerts & Disinfection Mission Polygons
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const alertSrc = map.getSource("alertZones");
      const missionSrc = map.getSource("missionPolygons");
      if (!alertSrc && !missionSrc) return false;
      if (alertSrc) {
        alertSrc.setData({
          type: "FeatureCollection",
          features: alerts.map((a) => ({
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [makeCirclePolygon(a.lat, a.lon, alertRadiusMeters(a.surf))],
            },
            properties: {
              id: a.id,
              color:
                a.sev === "critique" || a.sev === "haute"
                  ? "#ef4444"
                  : a.sev === "moyenne"
                    ? "#f59e0b"
                    : "#38bdf8",
            },
          })),
        });
      }
      if (missionSrc) {
        missionSrc.setData({
          type: "FeatureCollection",
          features: missions
            .filter((m) => Array.isArray(m.zone) && m.zone.length >= 3)
            .map((m) => {
              const ring = m.zone.map(([lat, lon]) => [lon, lat]);
              ring.push(ring[0]);
              return {
                type: "Feature",
                geometry: { type: "Polygon", coordinates: [ring] },
                properties: {
                  id: m.mission,
                  color: m.status === "completed" ? "#38bdf8" : "#a855f7",
                },
              };
            }),
        });
      }
      return true;
    };

    if (!apply()) {
      map.once("load", apply);
      return () => map.off("load", apply);
    }
  }, [alerts, missions]);

  // Étiquettes des zones (nom, espèce ou niveau du Transformer, évolution) : marqueurs HTML cliquables
  const labelMarkersRef = useRef(new Map());
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const vus = new Set();
    for (const l of labels) {
      vus.add(l.id);
      let m = labelMarkersRef.current.get(l.id);
      if (!m) {
        const el = document.createElement("button");
        el.className = "zone-label";
        el.type = "button";
        el.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const cb = el._onClick;
          if (cb) cb();
        });
        m = new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -12] }).setLngLat([l.lon, l.lat]).addTo(map);
        labelMarkersRef.current.set(l.id, m);
      }
      const el = m.getElement();
      el._onClick = () => onSelectSiteForMission && onSelectSiteForMission({ pg_id: l.pg_id });
      el.style.setProperty("--c", l.color);
      el.innerHTML = `<b></b><span></span>`;
      el.querySelector("b").textContent = l.titre;
      el.querySelector("span").textContent = l.detail;
      m.setLngLat([l.lon, l.lat]);
    }
    for (const [id, m] of labelMarkersRef.current) {
      if (!vus.has(id)) {
        m.remove();
        labelMarkersRef.current.delete(id);
      }
    }
  }, [labels, onSelectSiteForMission]);

  // Bateaux à rideaux, rideaux posés, panache de phosphogypse (agents IA)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const b = map.getSource("boatPoints"), c = map.getSource("curtainLines"), p = map.getSource("plumeZone"), r = map.getSource("plannedRoute");
      if (!b || !c || !p || !r) return false;
      r.setData({
        type: "FeatureCollection",
        features: route.length > 1 ? [{ type: "Feature", geometry: { type: "LineString", coordinates: route.map(([la, lo]) => [lo, la]) }, properties: {} }] : [],
      });
      b.setData({
        type: "FeatureCollection",
        features: boats.map((x) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [x.lon, x.lat] },
          properties: { label: `${x.id}${x.statut && x.statut !== "au_port" ? " · " + x.statut.replace("_", " ") : ""}` },
        })),
      });
      c.setData({
        type: "FeatureCollection",
        features: curtains.map((ln) => ({
          type: "Feature",
          geometry: { type: "LineString", coordinates: ln.map(([la, lo]) => [lo, la]) },
          properties: {},
        })),
      });
      p.setData({
        type: "FeatureCollection",
        features: plume
          ? [{ type: "Feature", geometry: { type: "Polygon", coordinates: [makeCirclePolygon(plume.lat, plume.lon, plume.r || 900)] }, properties: {} }]
          : [],
      });
      return true;
    };
    if (!apply()) {
      map.once("load", apply);
      return () => map.off("load", apply);
    }
  }, [boats, curtains, plume, route]);

  // Sync Drone & 600-point Trail
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const trailSrc = map.getSource("droneTrail");
      const ptSrc = map.getSource("dronePoint");
      if (!trailSrc && !ptSrc) return false;
      if (trailSrc && trail.length >= 2) {
        trailSrc.setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: trail.map((p) => [p.lon, p.lat]),
              },
              properties: {},
            },
          ],
        });
      }
      if (ptSrc && telemetry?.drone) {
        ptSrc.setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "Point",
                coordinates: [telemetry.drone.lon, telemetry.drone.lat],
              },
              properties: { cap: telemetry.drone.cap_deg },
            },
          ],
        });
      }
      return true;
    };

    if (!apply()) {
      map.once("load", apply);
      return () => map.off("load", apply);
    }
  }, [telemetry, trail]);

  const handleSaveUnderDrone = () => {
    if (!telemetry?.drone) return;
    onSavePosidonia({
      name: `Détection Drone (${newPinStatus})`,
      status: newPinStatus,
      lat: Number(telemetry.drone.lat.toFixed(6)),
      lon: Number(telemetry.drone.lon.toFixed(6)),
      depth_m: 6.0,
      surf_ha: 1.8,
      confidence: 0.91,
      infection_cause:
        newPinStatus === "infected" ? "Stress phosphorique / efflorescence détectée par drone" : "",
      notes: "Position GPS capturée directement sous le drone.",
      detected_by: "Drone Live",
    });
  };

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <div ref={mapContainerRef} className="map-container" />

      {/* Top-right Map Controls */}
      <div className="map-toolbar">
        <button
          className={`btn ${toolsOpen ? "btn-primary" : ""}`}
          onClick={() => setToolsOpen((v) => !v)}
          title="Afficher / masquer les outils de la carte"
        >
          <SlidersHorizontal size={13} />
          Outils de la carte
        </button>
        <div className="filter-bar" style={toolsOpen ? undefined : { display: "none" }}>
          {[
            ["all", "Tous"],
            ["healthy", "Sains"],
            ["infected", "Contaminés"],
            ["dead_matte", "Matte Morte"],
            ["disinfected", "Désinfectés"],
          ].map(([key, label]) => (
            <button
              key={key}
              className={`btn ${statusFilter === key ? "btn-primary" : ""}`}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="filter-bar" style={toolsOpen ? undefined : { display: "none" }}>
          <select
            className="select-field"
            style={{ width: "auto" }}
            value={newPinStatus}
            onChange={(e) => setNewPinStatus(e.target.value)}
          >
            <option value="healthy">Type: Herbier Sain</option>
            <option value="infected">Type: Posidonia Contaminée</option>
            <option value="dead_matte">Type: Matte Morte</option>
          </select>

          <button
            className={`btn ${flyMode ? "btn-amber" : ""}`}
            onClick={() => {
              setPinMode(false);
              setFlyMode((v) => !v);
            }}
          >
            <Navigation size={13} />
            {flyMode ? "Cliquer côte pour voler..." : "Envoyer Drone Ici"}
          </button>

          <button
            className={`btn ${pinMode ? "btn-amber" : ""}`}
            onClick={() => {
              setFlyMode(false);
              setPinMode((v) => !v);
            }}
          >
            <MapPin size={13} />
            {pinMode ? "Cliquer sur la carte..." : "Marquer sur carte"}
          </button>

          <button className="btn btn-primary" onClick={onTriggerGeolocate || handleSaveUnderDrone} disabled={!telemetry?.drone}>
            <PlusCircle size={13} />
            Scanner GPS [G]
          </button>

          <button
            className="btn"
            onClick={() => setBasemap((b) => (b === "satellite" ? "osm" : "satellite"))}
            title="Basculer fond Satellite / OpenStreetMap"
          >
            Fond: {basemap === "satellite" ? "Satellite" : "OSM"}
          </button>

          <button
            className={`btn ${showMask ? "btn-primary" : ""}`}
            onClick={() => setShowMask((v) => !v)}
          >
            <Layers size={13} />
            Masque IA
          </button>

          <a className="btn" href="/api/posidonia/export.geojson" download="posidonia_gabes.geojson">
            <Download size={13} />
            GeoJSON
          </a>
        </div>
      </div>

      {/* Bottom-left Legend & Live Stats */}
      <div className="map-legend">
        <div className="hud-title" style={{ marginBottom: 6 }}>
          <span>Carte Géolocalisée · Posidonia Golfe de Gabès</span>
          <ShieldAlert size={13} />
        </div>
        <div className="legend-row">
          <span className="legend-chip">
            <span className="swatch" style={{ background: "#10b981" }} />
            Herbier Sain (Zone Interdite)
          </span>
          <span className="legend-chip">
            <span className="swatch" style={{ background: "#d9c79b" }} />
            Posidonia Contaminée
          </span>
          <span className="legend-chip">
            <span className="swatch" style={{ background: "#a08660" }} />
            Matte Morte
          </span>
          <span className="legend-chip">
            <span className="swatch" style={{ background: "#38bdf8" }} />
            Désinfectée
          </span>
          <span className="legend-chip">
            <span className="swatch" style={{ background: "#a855f7" }} />
            Mission Épandage
          </span>
          <span className="legend-chip">
            <span className="swatch" style={{ background: "#fbbf24", borderRadius: "50%" }} />
            Drone ({telemetry?.drone ? `${telemetry.drone.lat.toFixed(4)}, ${telemetry.drone.lon.toFixed(4)}` : "—"})
          </span>
        </div>
      </div>
    </div>
  );
}

export default memo(PosidoniaMapView);