import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { STYLE_URL } from '../map-config.ts';
import { routeMapAvailable } from '../offline/save.ts';
import { CROSS_GAP_M, lineKind, linesBeside, linesToCheck, type Beside, type MapLine } from '../route/beside.ts';
import { bearing, compass, cumulative, distance, formatDistance, pointAt, sliceByDistance } from '../route/geo.ts';
import {
  activeChoice, activeDeadEnd, activeParallel, arrowsAhead, distanceToLine, nextTurn, OFF_ROUTE_M, oppositeSide, paintStretches, PARALLEL_WARN_M, prepare,
  routeBearing, snap, wrongLane, type PlacedParallel, type PlacedTurn, type Prepared,
} from '../route/nav.ts';
import type { LngLat } from '../route/types.ts';
import { loadSettings, saveSettings } from '../settings.ts';
import { wandrerFeatures, type WandrerRoads } from '../route/wandrer.ts';
import { getWandrer, type SavedRoute } from '../store.ts';
import { arrowSvg, turnLabel } from './arrows.ts';
import { h } from './dom.ts';
import { cap, the } from './words.ts';

maplibregl.setWorkerUrl(workerUrl);

const COLOURS = { route: '#111111', ridden: '#1340c8', new: '#e00000', done: '#9a9a9a', casing: '#ffffff', avoid: '#a0a0a0', wandrerDone: '#8fdc9a', wandrerNew: '#ff9c9c' };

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

/** A no-entry sign, for where another road or path splits off from the route. */
function noEntryImage(): ImageData {
  const size = 72;
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.canvas.width = ctx.canvas.height = size;
  const disc = (r: number, colour: string) => { ctx.fillStyle = colour; ctx.beginPath(); ctx.arc(36, 36, r, 0, 2 * Math.PI); ctx.fill(); };
  disc(36, '#ffffff'); disc(31, COLOURS.new);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(18, 30, 36, 12);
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

const pointFeature = (point: LngLat, properties: Record<string, unknown>) => ({ type: 'Feature' as const, properties, geometry: { type: 'Point' as const, coordinates: point } });

/** Roads and paths in the map tiles on screen. These work offline, like the tiles. */
function mapLines(map: maplibregl.Map): MapLine[] {
  const source = map.getLayer('highway_minor')?.source;
  if (!source) return [];
  return map.querySourceFeatures(source, { sourceLayer: 'transportation' }).flatMap((f): MapLine[] => {
    const kind = lineKind(f.properties);
    if (!kind) return [];
    if (f.geometry.type === 'LineString') return [{ kind, line: f.geometry.coordinates as LngLat[] }];
    if (f.geometry.type === 'MultiLineString') return (f.geometry.coordinates as LngLat[][]).map((line) => ({ kind, line }));
    return [];
  });
}

/**
 * Grey out the roads and paths beside the route, with red crosses, and a no-entry sign where one
 * splits off. Parallels the route file flags are always shown; the rest come from its
 * `nearby` lines or, without those, the map.
 */
function showAvoid(map: maplibregl.Map, prep: Prepared, flagged: PlacedParallel[], beside: Beside[]) {
  const lines = flagged.map((p) => p.avoidLine).filter((l) => l.length >= 2);
  // The map usually has the flagged line too. Draw it once.
  const isFlagged = (b: Beside) => lines.some((l) => b.line.filter((p) => distanceToLine(p, l) < 4).length > b.line.length / 2);
  const found = beside.filter((b) => !isFlagged(b));
  const crosses = [
    ...found.flatMap((b) => b.crosses),
    ...lines.flatMap((l) => {
      const cum = cumulative(l), marks: Beside['crosses'] = [];
      for (let d = CROSS_GAP_M / 2; d < cum[cum.length - 1]; d += CROSS_GAP_M) {
        const { point, seg } = pointAt(l, cum, d);
        marks.push({ point, bearing: bearing(l[seg], l[seg + 1]) });
      }
      return marks;
    }),
  ];
  // A flagged line keeps the sign the map gave it.
  const signs = beside.flatMap((b) => (b.sign ? [b.sign] : []));
  (map.getSource('avoid') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [...lines, ...found.map((b) => b.line)].map(lineFeature) });
  (map.getSource('avoid-marks') as GeoJSONSource | undefined)?.setData({
    type: 'FeatureCollection',
    features: [
      ...crosses.filter((c) => signs.every((p) => distance(p, c.point) > 10)).map((c) => pointFeature(c.point, { kind: 'cross', bearing: c.bearing })),
      ...signs.map((p) => pointFeature(p, { kind: 'sign' })),
    ],
  });
  (map.getSource('parallel') as GeoJSONSource | undefined)?.setData({
    type: 'FeatureCollection', features: flagged.map((p) => lineFeature(prep.line.slice(p.i, p.j + 1))),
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

/** Every road on Wandrer: light green if ridden, light red if not. Under the route and the street names. */
function addWandrerLayer(map: maplibregl.Map, roads: WandrerRoads) {
  if (map.getSource('wandrer')) return;
  map.addSource('wandrer', { type: 'geojson', data: wandrerFeatures(roads) });
  const layers = map.getStyle().layers;
  const lastRoad = layers.map((l) => l.type === 'line' && l['source-layer'] === 'transportation').lastIndexOf(true);
  // The first thing above the roads that isn't one: a street name, or the route.
  const above = layers.slice(lastRoad + 1).find((l) => l.type === 'symbol' || l.id === 'route-casing')?.id;
  map.addLayer({
    id: 'wandrer-roads', type: 'line', source: 'wandrer',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['match', ['get', 'status'], 'done', COLOURS.wandrerDone, COLOURS.wandrerNew],
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 12, 2, 15, 5, 17, 9, 20, 20],
    },
  }, above);
}

function addRouteLayers(map: maplibregl.Map, prep: Prepared, at?: number) {
  const hasSegments = !!prep.doc.segments?.length;
  map.addSource('route', { type: 'geojson', data: lineFeature(prep.line) });
  map.addSource('paint', { type: 'geojson', data: routePaint(prep, at) });
  map.addSource('arrows', { type: 'geojson', data: routeArrows(prep, at) });
  // Filled by showAvoid() for the stretch around the rider only: on an out-and-back, one leg's
  // line to avoid is the route's own line on the other leg.
  map.addSource('avoid', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('avoid-marks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('parallel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  if (!map.hasImage('maps-route-arrow')) map.addImage('maps-route-arrow', arrowImage(), { pixelRatio: 4 });
  if (!map.hasImage('maps-avoid-cross')) map.addImage('maps-avoid-cross', crossImage(), { pixelRatio: 2 });
  if (!map.hasImage('maps-no-entry')) map.addImage('maps-no-entry', noEntryImage(), { pixelRatio: 2 });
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
  // Lines not to take: grey, with a few red crosses and a no-entry sign where one splits off.
  // Drawn over the route, since one can be the route's other leg.
  map.addLayer({ id: 'avoid-line', type: 'line', source: 'avoid', minzoom: 14, layout: lineLayout, paint: { 'line-color': COLOURS.avoid, 'line-width': w(7.5) } });
  const markSize = ['interpolate', ['linear'], ['zoom'], 15, 0.5, 18, 0.95, 20, 1.5] as unknown as number;
  map.addLayer({
    id: 'avoid-crosses', type: 'symbol', source: 'avoid-marks', minzoom: 15, filter: ['==', ['get', 'kind'], 'cross'],
    layout: {
      'icon-image': 'maps-avoid-cross', 'icon-size': markSize, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
    },
  });
  // Signs stay upright whichever way the map is turned.
  map.addLayer({
    id: 'avoid-signs', type: 'symbol', source: 'avoid-marks', minzoom: 15, filter: ['==', ['get', 'kind'], 'sign'],
    layout: {
      'icon-image': 'maps-no-entry', 'icon-size': markSize, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'icon-rotation-alignment': 'viewport',
    },
  });
  map.addLayer({ id: 'back-line', type: 'line', source: 'back', layout: lineLayout, paint: { 'line-color': COLOURS.new, 'line-width': w(6), 'line-dasharray': [1, 1.5] } });
}

// Close enough that a cycleway and the road beside it are drawn apart.
const RIDE_ZOOM = 18;
// The lines beside the route are worked out again every so often, not on every GPS fix.
const BESIDE_STEP_M = 25;
// Ride this far without touching the map and it goes back to following you.
const RECENTRE_AFTER_M = 100;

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
    zoom: RIDE_ZOOM,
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
  let roads: WandrerRoads | undefined;
  if (settings.wandrer) {
    getWandrer().then((w) => { roads = w; if (w && loaded) addWandrerLayer(map, w); }).catch(() => { /* ride without them */ });
  }
  map.on('load', () => { tuneBasemap(map); addRouteLayers(map, prep); if (roads) addWandrerLayer(map, roads); loaded = true; render(); });
  // More of the map has arrived, or you've moved it: look again for lines beside the route. Riding
  // keeps the map moving, so it's rarely idle: the next position picks up new tiles instead.
  map.on('sourcedata', (e) => { if (e.tile && e.sourceId === map.getLayer('highway_minor')?.source) besideStale = true; });
  map.on('idle', () => { if (loaded) { besideStale = true; updateAvoid(); } });

  // State
  let at: number | undefined;
  let pos: LngLat | undefined;
  let heading = 0;
  let offRoute = false;
  let offCount = 0;
  let wrong: PlacedParallel | undefined;
  let wrongCount = 0;
  let flagged: PlacedParallel[] = [];
  let beside: Beside[] = [];
  let besideStep = -1;
  let besideStale = true;
  let shownAvoid = '[[],[]]';
  let rideZoom = RIDE_ZOOM; // what the map follows you at: the zoom you last left it on
  let keepZoom = false; // recentred while off route: leave the zoom alone until you're back on it
  let following = true;
  let riddenSince = 0; // metres since you last moved the map
  let riddenFrom: LngLat | undefined;
  let arrived = false;
  let scrubbing = false; // dragging the progress bar: hold the ride and stay quiet
  let cameraMs = 900;
  const spoken = new Set<string>();

  // Moving or zooming the map stops it following you, until you tap Recentre or ride 100 m
  // without touching it again.
  const pauseFollow = () => { following = false; riddenSince = 0; riddenFrom = pos; recenter.hidden = false; };
  const resumeFollow = () => { following = true; rideZoom = map.getZoom(); keepZoom = true; recenter.hidden = true; };
  map.on('dragstart', pauseFollow);
  // Watch the gestures themselves, because MapLibre's zoomstart doesn't reliably say whether a
  // person or the follow camera caused it. Double taps are the exception: only zoomstart has them.
  map.on('zoomstart', (e) => { if (e.originalEvent) pauseFollow(); });
  const down = new Map<number, { x: number; y: number }>();
  mapEl.addEventListener('wheel', pauseFollow, { passive: true });
  mapEl.addEventListener('dblclick', pauseFollow);
  mapEl.addEventListener('pointerdown', (e) => { down.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  mapEl.addEventListener('pointermove', (e) => {
    const from = down.get(e.pointerId);
    if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 5) pauseFollow();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) mapEl.addEventListener(type, (e) => { down.delete(e.pointerId); });
  // Jump: you can be far away, and each new position restarts the glide before it arrives.
  const jump = (draw: () => void) => { cameraMs = 0; draw(); cameraMs = 900; };
  recenter.addEventListener('click', () => { resumeFollow(); jump(render); });

  /** Count the metres ridden since you moved the map. True once it's time to follow again. */
  function riddenEnough(p: LngLat, accuracy: number): boolean {
    if (following) return false;
    riddenFrom ??= p;
    // Only bank bigger moves, so GPS wobble while you're stopped doesn't add up.
    const moved = distance(riddenFrom, p);
    const ridden = riddenSince + moved;
    if (moved >= Math.max(10, Math.min(accuracy, 40))) { riddenSince = ridden; riddenFrom = p; }
    return ridden >= RECENTRE_AFTER_M;
  }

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
      // Just past where they split, so both ways on are in view.
      showInset(pointAt(prep.line, prep.cum, choice.at + 6).point);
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
    updateAvoid();

    const offFix = lost && pos && at !== undefined ? snap(prep, pos, at) : undefined;
    const back = offFix && pos ? [pos, offFix.point] : [];
    (map.getSource('back') as GeoJSONSource).setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: back } });

    // Camera: when off route, zoom out far enough to show the way back, unless you've since set the
    // zoom yourself. Back on the route, go back to the zoom you had.
    const offZoom = offFix ? Math.max(13, Math.min(RIDE_ZOOM, RIDE_ZOOM - Math.log2(Math.max(30, offFix.dist) / 30))) : undefined;
    if (pos) {
      marker.setLngLat(pos).setRotation(heading);
      if (following) {
        if (offZoom === undefined) keepZoom = false;
        map.easeTo({
          center: pos,
          bearing: settings.orientation === 'heading' ? heading : 0,
          zoom: keepZoom ? rideZoom : offZoom ?? rideZoom,
          padding: { top: Math.round(mapEl.clientHeight * 0.35), bottom: 0, left: 0, right: 0 },
          duration: cameraMs,
          easing: (t: number) => t,
        });
      }
    }
  }

  /** Redraw the lines not to take, if they've changed. */
  function updateAvoid() {
    // The flagged section you're in, or else the next one within 300 m. Never two at once: on an
    // out-and-back the return section crosses out the lane you're riding now.
    const here = at;
    const current = here === undefined ? undefined : prep.parallels.find((p) => here > p.iAt - PARALLEL_WARN_M && here < p.jAt + 20);
    const upcoming = current || here === undefined ? undefined : prep.parallels.find((p) => p.iAt > here && p.iAt - here < 300);
    flagged = current ? [current] : upcoming ? [upcoming] : [];
    const step = Math.floor((here ?? 0) / BESIDE_STEP_M);
    // Zoomed out past 14, the tiles are too coarse to compare: keep what's there.
    if ((besideStale || step !== besideStep) && map.getZoom() >= 14) {
      besideStep = step;
      // After a jump the camera catches up later, and only then are the right tiles here.
      besideStale = pos !== undefined && distance(map.getCenter().toArray(), pos) > 100;
      const from = step * BESIDE_STEP_M;
      beside = linesBeside(prep, from, linesToCheck(prep, from, mapLines(map)));
    }
    const key = JSON.stringify([flagged.map((p) => p.i), beside]);
    if (key === shownAvoid) return; // redrawing makes the map busy, then idle, then here again
    shownAvoid = key;
    showAvoid(map, prep, flagged, beside);
    if (insetMap) showAvoid(insetMap, prep, flagged, beside);
  }

  function showBanner(kind: string, title: string, detail: string) {
    banner.hidden = false;
    banner.className = `banner ${kind}`;
    banner.replaceChildren(h('strong', {}, title), h('span', {}, detail));
  }

  let insetMap: maplibregl.Map | undefined;
  // Keep the inset turned the same way as the map, through every bend and the N Up button.
  map.on('rotate', () => insetMap?.setBearing(map.getBearing()));
  function showInset(center: LngLat) {
    inset.hidden = false;
    if (insetMap) {
      // Jumping along the route can go straight from one path choice to another.
      const c = insetMap.getCenter();
      if (Math.abs(c.lng - center[0]) > 1e-6 || Math.abs(c.lat - center[1]) > 1e-6) insetMap.jumpTo({ center, bearing: map.getBearing() });
      return;
    }
    insetMap = new maplibregl.Map({ container: inset, style: STYLE_URL, center, zoom: 19, interactive: false, attributionControl: false, bearing: map.getBearing() });
    insetMap.on('load', () => { if (insetMap) { tuneBasemap(insetMap); addRouteLayers(insetMap, prep, at); if (roads) addWandrerLayer(insetMap, roads); showAvoid(insetMap, prep, flagged, beside); } });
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
    if (riddenEnough(p, accuracy)) { resumeFollow(); jump(render); } else render();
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
      riddenFrom = undefined; // jumping along the route isn't riding
      jump(() => moveTo(to));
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
