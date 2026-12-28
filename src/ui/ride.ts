import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { STYLE_URL } from '../map-config.ts';
import { routeMapAvailable } from '../offline/save.ts';
import { bearing, compass, formatDistance, pointAt, sliceByDistance } from '../route/geo.ts';
import {
  activeChoice, activeDeadEnd, activeParallel, arrowsAhead, nextTurn, OFF_ROUTE_M, oppositeSide, paintStretches, PARALLEL_WARN_M, prepare,
  routeBearing, snap, wrongLane, type PlacedParallel, type PlacedTurn, type Prepared,
} from '../route/nav.ts';
import type { LngLat } from '../route/types.ts';
import { loadSettings, saveSettings } from '../settings.ts';
import type { SavedRoute } from '../store.ts';
import { arrowSvg, turnLabel } from './arrows.ts';
import { h } from './dom.ts';
import { cap, the } from './words.ts';

maplibregl.setWorkerUrl(workerUrl);

const COLOURS = { route: '#111111', ridden: '#1340c8', new: '#e00000', done: '#9a9a9a', casing: '#ffffff', avoid: '#8c8c8c' };

/** A red ✕ with a white outline, repeated along lanes the rider must not take. */
function crossImage(): ImageData {
  const size = 48;
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.canvas.width = ctx.canvas.height = size;
  ctx.lineCap = 'round';
  const cross = () => { ctx.beginPath(); ctx.moveTo(12, 12); ctx.lineTo(36, 36); ctx.moveTo(36, 12); ctx.lineTo(12, 36); ctx.stroke(); };
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 16; cross();
  ctx.strokeStyle = COLOURS.new; ctx.lineWidth = 9; cross();
  return ctx.getImageData(0, 0, size, size);
}

/** A white chevron pointing up, for the direction arrows. */
function arrowImage(): ImageData {
  const size = 44;
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.canvas.width = ctx.canvas.height = size;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 12;
  ctx.beginPath(); ctx.moveTo(8, 32); ctx.lineTo(22, 13); ctx.lineTo(36, 32); ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

/** Darken roads and labels so they survive direct sun. */
function tuneBasemap(map: maplibregl.Map) {
  const set = (id: string, prop: string, value: unknown) => { if (map.getLayer(id)) map.setPaintProperty(id, prop as 'line-color', value as string); };
  set('background', 'background-color', '#ffffff');
  set('highway_minor', 'line-color', '#bdbdbd');
  set('highway_path', 'line-color', '#9e9e9e');
  set('highway_major_casing', 'line-color', '#8a8a8a');
  set('highway_major_inner', 'line-color', '#e6e6e6');
  set('building', 'fill-color', '#ececec');
  for (const layer of map.getStyle().layers) {
    if (layer.type !== 'symbol') continue;
    set(layer.id, 'text-color', '#000000');
    set(layer.id, 'text-halo-color', '#ffffff');
    set(layer.id, 'text-halo-width', 2);
  }
}

const lineFeature = (coords: LngLat[]) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: coords } });

/** Draw the crossed-out lane and the emphasised route section for these parallels only. */
function showParallels(map: maplibregl.Map, prep: Prepared, shown: PlacedParallel[]) {
  (map.getSource('avoid') as GeoJSONSource | undefined)?.setData({
    type: 'FeatureCollection', features: shown.filter((p) => p.avoidLine.length >= 2).map((p) => lineFeature(p.avoidLine)),
  });
  (map.getSource('parallel') as GeoJSONSource | undefined)?.setData({
    type: 'FeatureCollection', features: shown.map((p) => lineFeature(prep.line.slice(p.i, p.j + 1))),
  });
}

/** The route's coloured stretches when the rider is at `at`. `order` is the drawing order. */
const routePaint = (prep: Prepared, at?: number) => ({
  type: 'FeatureCollection' as const,
  features: paintStretches(prep, at).map((s, order) => ({ ...lineFeature(sliceByDistance(prep.line, prep.cum, s.from, s.to)), properties: { kind: s.kind, order } })),
});

const routeArrows = (prep: Prepared, at?: number) => ({
  type: 'FeatureCollection' as const,
  features: arrowsAhead(prep, at).map((a) => ({
    type: 'Feature' as const, properties: { bearing: a.bearing, metres: a.metres }, geometry: { type: 'Point' as const, coordinates: a.point },
  })),
});

function addRouteLayers(map: maplibregl.Map, prep: Prepared, at?: number) {
  const hasSegments = !!prep.doc.segments?.length;
  map.addSource('route', { type: 'geojson', data: lineFeature(prep.line) });
  map.addSource('paint', { type: 'geojson', data: routePaint(prep, at) });
  map.addSource('arrows', { type: 'geojson', data: routeArrows(prep, at) });
  // Filled by showParallels() for the section being approached or ridden only: on an
  // out-and-back, one leg's lane to avoid is the route's own line on the other leg.
  map.addSource('avoid', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('parallel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  if (!map.hasImage('maps-route-arrow')) map.addImage('maps-route-arrow', arrowImage(), { pixelRatio: 4 });
  if (!map.hasImage('maps-avoid-cross')) map.addImage('maps-avoid-cross', crossImage(), { pixelRatio: 2 });
  map.addSource('back', { type: 'geojson', data: lineFeature([]) });
  const lineLayout = { 'line-cap': 'round' as const, 'line-join': 'round' as const };
  const w = (base: number) => ['interpolate', ['exponential', 1.6], ['zoom'], 12, base * 0.35, 17, base, 20, base * 2.2] as unknown as number;
  map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: lineLayout, paint: { 'line-color': COLOURS.casing, 'line-width': w(17) } });
  // The route's own lane beside a parallel: drawn a little thicker, with a black edge.
  map.addLayer({ id: 'parallel-casing', type: 'line', source: 'parallel', layout: lineLayout, paint: { 'line-color': COLOURS.casing, 'line-width': w(23) } });
  map.addLayer({ id: 'parallel-edge', type: 'line', source: 'parallel', layout: lineLayout, paint: { 'line-color': COLOURS.route, 'line-width': w(17) } });
  map.addLayer({
    id: 'route-line', type: 'line', source: 'paint',
    layout: { ...lineLayout, 'line-sort-key': ['get', 'order'] },
    paint: {
      'line-color': ['match', ['get', 'kind'], 'done', COLOURS.done, 'new', COLOURS.new, hasSegments ? COLOURS.ridden : COLOURS.route],
      'line-width': w(11),
    },
  });
  // Which way to go, on the road just ahead. Zoomed out, only every second or fourth arrow fits.
  map.addLayer({
    id: 'route-arrows', type: 'symbol', source: 'arrows',
    filter: ['==', ['%', ['get', 'metres'], ['step', ['zoom'], 100, 15, 50, 16, 25]], 0],
    layout: {
      'icon-image': 'maps-route-arrow', 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': w(1), // as wide as the line
    },
  });
  // The lane not to take: thick grey, crossed out with red ✕s. Drawn over the route, since it can be
  // the route's other leg.
  map.addLayer({ id: 'avoid-line', type: 'line', source: 'avoid', layout: lineLayout, paint: { 'line-color': COLOURS.avoid, 'line-width': w(13) } });
  map.addLayer({
    id: 'avoid-cross', type: 'symbol', source: 'avoid',
    layout: {
      'symbol-placement': 'line', 'symbol-spacing': 60, 'icon-image': 'maps-avoid-cross', 'icon-allow-overlap': true,
      'icon-ignore-placement': true, 'icon-rotation-alignment': 'map',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.7, 17, 1.5, 20, 2.4] as unknown as number,
    },
  });
  map.addLayer({ id: 'back-line', type: 'line', source: 'back', layout: lineLayout, paint: { 'line-color': COLOURS.new, 'line-width': w(6), 'line-dasharray': [1, 1.5] } });
}

// Simulated riding speeds in km/h. The fast ones are for skipping through long routes.
const SIM_SPEEDS = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
const SIM_DEFAULT = SIM_SPEEDS.indexOf(30);
const SIM_TICK_MS = 500;
const SEEK_THUMB_PX = 28; // same as --thumb in style.css

export interface RideOptions { simulate?: boolean; onExit: () => void }

export function startRide(app: HTMLElement, saved: SavedRoute, opts: RideOptions) {
  const prep = prepare(saved.doc);
  const settings = loadSettings();

  const arrow = h('div', { class: 'arrow' });
  const dist = h('div', { class: 'dist' });
  const street = h('div', { class: 'street' });
  const panel = h('div', { class: 'turn-panel' }, arrow, h('div', { class: 'turn-text' }, dist, street));
  const banner = h('div', { class: 'banner', hidden: true });
  const mapEl = h('div', { class: 'ride-map' });
  const inset = h('div', { class: 'inset', hidden: true });
  const status = h('div', { class: 'gps-status' });
  // GPS state plus, with no signal, whether this route's map is saved.
  let gpsText = opts.simulate ? 'Simulating' : 'Waiting for GPS…';
  const updateStatus = () => {
    const offline = navigator.onLine ? '' : routeMapAvailable(saved) ? 'Offline' : 'Offline: map not saved';
    status.textContent = [gpsText, offline].filter(Boolean).join(' · ');
    status.hidden = !status.textContent;
  };
  window.addEventListener('online', updateStatus);
  window.addEventListener('offline', updateStatus);
  updateStatus();
  const remaining = h('div', { class: 'remaining' });
  const recenter = h('button', { class: 'recenter', hidden: true }, 'Recentre');
  const orientBtn = h('button', { 'aria-label': 'Map orientation' });
  const voiceBtn = h('button', { 'aria-label': 'Voice' });
  const exitBtn = h('button', { 'aria-label': 'End ride' }, '✕');
  const bar = h('div', { class: 'ride-bar' }, exitBtn, remaining, orientBtn, voiceBtn);
  const slower = h('button', { 'aria-label': 'Slower' }, '−');
  const faster = h('button', { 'aria-label': 'Faster' }, '+');
  const simSpeed = h('div', { class: 'sim-speed', role: 'status' });
  const simControls = h('div', { class: 'sim-controls', hidden: !opts.simulate }, slower, simSpeed, faster);
  // Progress bar for simulated rides. The wrapper handles touches, because iOS ignores taps on a
  // range input's track; the input itself is for the keyboard and screen readers.
  const seekInput = h('input', { type: 'range', min: '0', max: String(Math.ceil(prep.total / 10) * 10), step: '10', value: '0', 'aria-label': 'Position along route' });
  const seek = h('div', { class: 'seek', hidden: !opts.simulate }, seekInput);
  const root = h('div', { class: 'ride' }, panel, banner, h('div', { class: 'map-wrap' }, mapEl, inset, status, simControls, recenter), seek, bar);
  app.replaceChildren(root);

  const map = new maplibregl.Map({
    container: mapEl,
    style: STYLE_URL,
    center: prep.line[0],
    zoom: 17,
    bearing: settings.orientation === 'heading' ? routeBearing(prep, 0) : 0,
    attributionControl: { compact: true },
    pitchWithRotate: false,
    maxPitch: 0,
    // Lets dev screenshots capture the WebGL canvas; off in production for speed.
    canvasContextAttributes: { preserveDrawingBuffer: import.meta.env.DEV },
  });
  map.touchZoomRotate.disableRotation();
  if (import.meta.env.DEV) (window as unknown as { rideMap: unknown }).rideMap = map;
  const markerEl = h('div', { class: 'me' });
  markerEl.innerHTML = '<svg viewBox="0 0 40 40"><path d="M20 3 L34 35 L20 27 L6 35 Z" fill="#000" stroke="#fff" stroke-width="3.5" stroke-linejoin="round"/></svg>';
  const marker = new maplibregl.Marker({ element: markerEl, rotationAlignment: 'map' }).setLngLat(prep.line[0]).addTo(map);
  let loaded = false;
  map.on('load', () => { tuneBasemap(map); addRouteLayers(map, prep); loaded = true; render(); });

  // State
  let at: number | undefined;
  let pos: LngLat | undefined;
  let heading = 0;
  let offRoute = false;
  let offCount = 0;
  let wrong: PlacedParallel | undefined;
  let wrongCount = 0;
  let shownParallels = '';
  let followPausedUntil = 0;
  let arrived = false;
  let scrubbing = false; // dragging the progress bar: hold the ride and stay quiet
  let cameraMs = 900;
  const spoken = new Set<string>();

  // Moving the map stops it following you. On a real ride it comes back by itself after 15 s;
  // a simulated one waits for Recentre, so you can watch the whole route while you drag along it.
  const pauseFollow = () => { followPausedUntil = opts.simulate ? Infinity : Date.now() + 15000; recenter.hidden = false; };
  map.on('dragstart', pauseFollow);
  if (opts.simulate) {
    // Zooming counts too. Watch the gestures themselves, because MapLibre's zoomstart
    // doesn't reliably say whether a person or the follow camera caused it.
    const down = new Map<number, { x: number; y: number }>();
    mapEl.addEventListener('wheel', pauseFollow, { passive: true });
    mapEl.addEventListener('dblclick', pauseFollow);
    mapEl.addEventListener('pointerdown', (e) => { down.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
    mapEl.addEventListener('pointermove', (e) => {
      const from = down.get(e.pointerId);
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 5) { down.delete(e.pointerId); pauseFollow(); }
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) mapEl.addEventListener(type, (e) => { down.delete(e.pointerId); });
  }
  recenter.addEventListener('click', () => { followPausedUntil = 0; recenter.hidden = true;
    // Jump: you can be far away, and each new position restarts the glide before it arrives.
    cameraMs = 0; render(); cameraMs = 900;
  });

  function updateButtons() {
    orientBtn.textContent = settings.orientation === 'heading' ? '⬆ Ahead' : 'N Up';
    voiceBtn.textContent = settings.voice ? '🔊' : '🔇';
  }
  orientBtn.addEventListener('click', () => { settings.orientation = settings.orientation === 'heading' ? 'north' : 'heading'; saveSettings(settings); updateButtons(); render(); });
  voiceBtn.addEventListener('click', () => {
    settings.voice = !settings.voice; saveSettings(settings); updateButtons();
    if (settings.voice) say('Voice on');
    else speechSynthesis?.cancel();
  });
  updateButtons();

  function say(text: string) {
    if (!settings.voice || !('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-NZ';
    u.rate = 1.05;
    speechSynthesis.speak(u);
  }
  const sayOnce = (key: string, text: string) => { if (!scrubbing && !spoken.has(key)) { spoken.add(key); say(text); } };

  function turnWords(t: PlacedTurn): { main: string; sub: string; speech: string } {
    if (t.deadEnd) return { main: 'Dead end', sub: 'Ride to the end and come back', speech: `Dead end${t.street ? ` on ${t.street}` : ''}. Ride to the end and come back.` };
    if (t.type === 'arrive') return { main: 'Arrive', sub: 'End of route', speech: 'You have arrived.' };
    const label = t.type === 'roundabout' ? `Roundabout exit ${t.exit ?? 1}` : turnLabel(t.type);
    return { main: t.street || label, sub: t.street ? label : '', speech: t.instruction || `${label}${t.street ? ` onto ${t.street}` : ''}` };
  }

  function render() {
    // Turn panel
    if (arrived) {
      arrow.innerHTML = arrowSvg('arrive');
      dist.textContent = 'Arrived';
      street.textContent = saved.name;
    } else if (at === undefined) {
      arrow.innerHTML = arrowSvg('follow');
      dist.textContent = formatDistance(prep.total);
      street.textContent = 'Start: ride to the line';
    } else if ((offRoute || wrong) && pos) {
      const fix = snap(prep, pos, at);
      const b = bearing(pos, fix.point);
      arrow.innerHTML = arrowSvg('follow');
      // Relative to where the camera is heading, not its mid-animation bearing.
      const viewBearing = settings.orientation === 'heading' ? heading : 0;
      arrow.style.transform = `rotate(${b - viewBearing}deg)`;
      dist.textContent = formatDistance(fix.dist);
      street.textContent = wrong ? `Move ${oppositeSide(wrong.avoidSide)} to ${the(wrong.use)}` : `Route is ${compass(b)}`;
    } else {
      arrow.style.transform = '';
      const t = nextTurn(prep, at);
      if (t) {
        const w = turnWords(t);
        arrow.innerHTML = arrowSvg(t.type);
        dist.textContent = formatDistance(Math.max(0, t.at - at));
        street.textContent = cap(w.main) + (w.sub ? ` · ${w.sub}` : '');
        const d = t.at - at;
        if (d < 200 && d > 80) sayOnce(`far-${t.at}`, `In ${Math.round(d / 50) * 50} metres, ${w.speech}`);
        if (d <= 40) sayOnce(`near-${t.at}`, w.speech);
      } else {
        arrow.innerHTML = arrowSvg('follow');
        dist.textContent = formatDistance(prep.total - at);
        street.textContent = prep.turns.length ? 'To the finish' : 'Follow the line';
      }
    }
    if (!offRoute && !wrong) arrow.style.transform = '';
    remaining.textContent = at === undefined ? formatDistance(prep.total) : `${formatDistance(Math.max(0, prep.total - at))} left`;

    // Banner: wrong lane > off route > path choice > stay on lane > dead end
    const lost = offRoute || !!wrong;
    const choice = at !== undefined && !lost ? activeChoice(prep, at) : undefined;
    const parallel = at !== undefined && !lost && !choice ? activeParallel(prep, at) : undefined;
    const dead = at !== undefined && !lost ? activeDeadEnd(prep, at) : undefined;
    if (wrong) {
      const side = oppositeSide(wrong.avoidSide);
      showBanner('off', 'Wrong lane', `${cap(the(wrong.use))} is on your ${side}`);
      sayOnce(`wrong-${wrong.i}-${Math.round((at ?? 0) / 100)}`, `Wrong lane. ${cap(the(wrong.use))} is on your ${side}.`);
    } else if (offRoute) {
      showBanner('off', 'Off route', 'Follow the dashed line back');
      sayOnce(`off-${Math.round((at ?? 0) / 100)}`, 'Off route.');
    } else if (choice) {
      showBanner('choice', `Take ${the(choice.chosen)}`, `Not ${the(choice.other)} on your ${choice.otherSide}`);
      sayOnce(`choice-${choice.at}`, `Path choice. Take ${the(choice.chosen)}, not ${the(choice.other)} on your ${choice.otherSide}.`);
      showInset(prep.line[choice.i]);
    } else if (parallel) {
      showBanner('choice', `Stay on ${the(parallel.use)}`, `Not ${the(parallel.avoid)} on your ${parallel.avoidSide}`);
      sayOnce(`parallel-${parallel.i}`, `Stay on ${the(parallel.use)}, not ${the(parallel.avoid)} on your ${parallel.avoidSide}.`);
    } else if (dead) {
      showBanner('dead', 'Dead end ahead', `${dead.street ? `${dead.street}: ` : ''}ride to the end and come back`);
    } else {
      banner.hidden = true;
    }
    if (!choice) hideInset();

    if (!loaded) return;
    // Map layers
    if (at !== undefined) {
      const paint = routePaint(prep, at), arrows = routeArrows(prep, at);
      for (const m of [map, insetMap]) {
        (m?.getSource('paint') as GeoJSONSource | undefined)?.setData(paint);
        (m?.getSource('arrows') as GeoJSONSource | undefined)?.setData(arrows);
      }
    }
    // Cross out the other lane only near the section it belongs to.
    // The section you're in, or else the next one within 300 m. Never two at once: on an
    // out-and-back the return section crosses out the lane you're riding now.
    const current = at === undefined ? undefined : prep.parallels.find((p) => at! > p.iAt - PARALLEL_WARN_M && at! < p.jAt + 20);
    const upcoming = current || at === undefined ? undefined : prep.parallels.find((p) => p.iAt > at! && p.iAt - at! < 300);
    const near = current ? [current] : upcoming ? [upcoming] : [];
    const nearKey = near.map((p) => p.i).join(',');
    if (nearKey !== shownParallels) { shownParallels = nearKey; showParallels(map, prep, near); }

    const offFix = lost && pos && at !== undefined ? snap(prep, pos, at) : undefined;
    const back = offFix && pos ? [pos, offFix.point] : [];
    (map.getSource('back') as GeoJSONSource).setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: back } });

    // Camera: when off route, zoom out far enough to show the way back.
    const offZoom = offFix ? Math.max(13, Math.min(17, 17 - Math.log2(Math.max(60, offFix.dist) / 60))) : undefined;
    if (pos) {
      marker.setLngLat(pos).setRotation(heading);
      if (Date.now() > followPausedUntil) {
        map.easeTo({
          center: pos,
          bearing: settings.orientation === 'heading' ? heading : 0,
          zoom: offZoom ?? Math.max(map.getZoom() < 15 ? 17 : map.getZoom(), 15),
          padding: { top: Math.round(mapEl.clientHeight * 0.35), bottom: 0, left: 0, right: 0 },
          duration: cameraMs,
          easing: (t: number) => t,
        });
      }
    }
  }

  function showBanner(kind: string, title: string, detail: string) {
    banner.hidden = false;
    banner.className = `banner ${kind}`;
    banner.replaceChildren(h('strong', {}, title), h('span', {}, detail));
  }

  let insetMap: maplibregl.Map | undefined;
  function showInset(center: LngLat) {
    inset.hidden = false;
    if (insetMap) {
      // Jumping along the route can go straight from one path choice to another.
      const c = insetMap.getCenter();
      if (Math.abs(c.lng - center[0]) > 1e-6 || Math.abs(c.lat - center[1]) > 1e-6) insetMap.jumpTo({ center, bearing: map.getBearing() });
      return;
    }
    insetMap = new maplibregl.Map({ container: inset, style: STYLE_URL, center, zoom: 18.5, interactive: false, attributionControl: false, bearing: map.getBearing() });
    insetMap.on('load', () => { if (insetMap) { tuneBasemap(insetMap); addRouteLayers(insetMap, prep, at); } });
  }
  function hideInset() {
    inset.hidden = true;
    insetMap?.remove();
    insetMap = undefined;
  }

  function onPosition(p: LngLat, accuracy: number, gpsHeading?: number | null, speed?: number | null) {
    pos = p;
    const fix = snap(prep, p, at);
    const threshold = Math.max(OFF_ROUTE_M, Math.min(accuracy, 40));
    // Two fixes in a row before warning, so one noisy fix doesn't flash a banner.
    const inWrongLane = wrongLane(prep, p, fix);
    wrongCount = inWrongLane ? wrongCount + 1 : 0;
    wrong = wrongCount >= 2 ? inWrongLane : undefined;
    if (fix.dist > threshold) offCount++; else offCount = 0;
    offRoute = offCount >= 2 && !wrong;
    if (!offRoute) {
      // Don't let a single noisy fix drag progress backwards.
      at = at === undefined ? fix.at : fix.at < at - 30 ? fix.at : Math.max(fix.at, at - 5);
      heading = routeBearing(prep, at);
    } else if (gpsHeading != null && (speed ?? 0) > 1) {
      heading = gpsHeading;
    }
    if (at !== undefined && at > prep.total - 20 && !offRoute) {
      if (!arrived && !scrubbing) say('You have arrived.');
      arrived = true;
    }
    gpsText = opts.simulate ? 'Simulating' : accuracy > 30 ? `Weak GPS (±${Math.round(accuracy)} m)` : '';
    updateStatus();
    render();
  }

  if (import.meta.env.DEV) Object.assign(window, { rideDebug: { onPosition, prep } });

  // Position source
  let watchId: number | undefined;
  let simTimer: ReturnType<typeof setInterval> | undefined;
  if (opts.simulate) {
    let s = 0;
    let speedIndex = SIM_DEFAULT;
    const setSpeed = (i: number) => {
      speedIndex = Math.max(0, Math.min(SIM_SPEEDS.length - 1, i));
      simSpeed.replaceChildren(h('strong', {}, String(SIM_SPEEDS[speedIndex])), ' km/h');
      slower.disabled = speedIndex === 0;
      faster.disabled = speedIndex === SIM_SPEEDS.length - 1;
    };
    slower.addEventListener('click', () => setSpeed(speedIndex - 1));
    faster.addEventListener('click', () => setSpeed(speedIndex + 1));
    setSpeed(speedIndex);

    const moveTo = (metres: number) => {
      s = metres;
      seekInput.value = String(s);
      seekInput.setAttribute('aria-valuetext', `${formatDistance(s)} of ${formatDistance(prep.total)}`);
      seek.style.setProperty('--progress', String(s / prep.total));
      onPosition(pointAt(prep.line, prep.cum, s).point, 5);
    };
    // Jump anywhere on the route, as if the ride had just reached that point.
    const seekTo = (metres: number) => {
      const to = Math.max(0, Math.min(prep.total, metres));
      at = to;
      arrived = false;
      offCount = wrongCount = 0;
      spoken.clear();
      if ('speechSynthesis' in window) speechSynthesis.cancel();
      cameraMs = 0;
      moveTo(to);
      cameraMs = 900;
    };
    const seekToPointer = (e: PointerEvent) => {
      const track = seekInput.getBoundingClientRect();
      seekTo(((e.clientX - track.left - SEEK_THUMB_PX / 2) / (track.width - SEEK_THUMB_PX)) * prep.total);
    };
    seek.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      seek.setPointerCapture(e.pointerId);
      scrubbing = true;
      seekToPointer(e);
    });
    seek.addEventListener('pointermove', (e) => { if (scrubbing && e.isPrimary) seekToPointer(e); });
    // Fires on release and on cancel.
    seek.addEventListener('lostpointercapture', () => { scrubbing = false; });
    seekInput.addEventListener('input', () => seekTo(Number(seekInput.value)));

    simTimer = setInterval(() => {
      if (scrubbing || s >= prep.total) return; // at the end, wait in case you drag back
      moveTo(Math.min(prep.total, s + (SIM_SPEEDS[speedIndex] / 3.6) * (SIM_TICK_MS / 1000)));
    }, SIM_TICK_MS);
  } else if ('geolocation' in navigator) {
    watchId = navigator.geolocation.watchPosition(
      (p) => onPosition([p.coords.longitude, p.coords.latitude], p.coords.accuracy, p.coords.heading, p.coords.speed),
      (err) => {
        gpsText = err.code === err.PERMISSION_DENIED ? 'Location blocked. Allow location for this site.' : 'No GPS signal yet…';
        updateStatus();
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 },
    );
  } else {
    gpsText = 'This browser has no GPS access.';
    updateStatus();
  }

  // Keep the screen on
  let wakeLock: WakeLockSentinel | undefined;
  const requestWake = async () => {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not allowed */ }
  };
  const onVisible = () => { if (document.visibilityState === 'visible') requestWake(); };
  document.addEventListener('visibilitychange', onVisible);
  requestWake();

  exitBtn.addEventListener('click', () => {
    window.removeEventListener('online', updateStatus);
    window.removeEventListener('offline', updateStatus);
    if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
    clearInterval(simTimer);
    document.removeEventListener('visibilitychange', onVisible);
    wakeLock?.release().catch(() => {});
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    hideInset();
    map.remove();
    opts.onExit();
  });

  render();
}
