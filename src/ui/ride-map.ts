// What the route ride and the no-route ride share: the map, following you, GPS and keeping the screen on.
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { STYLE_URL } from '../map-config.ts';
import { distance } from '../route/geo.ts';
import type { LngLat } from '../route/types.ts';
import { wandrerFeatures, type WandrerRoads } from '../route/wandrer.ts';

maplibregl.setWorkerUrl(workerUrl);

export const COLOURS = { route: '#111111', ridden: '#1340c8', new: '#e00000', done: '#9a9a9a', casing: '#ffffff', avoid: '#a0a0a0', back: '#a800d8', wandrerDone: '#8fdc9a', wandrerNew: '#ff9c9c' };

// Ride this far without touching the map and it goes back to following you.
const RECENTRE_AFTER_M = 100;

export const lineFeature = (coords: LngLat[]) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: coords } });

/** A line width that grows with zoom: `base` pixels at zoom 17. */
export const lineWidth = (base: number) => ['interpolate', ['exponential', 1.6], ['zoom'], 12, base * 0.35, 17, base, 20, base * 2.2] as unknown as number;

export function createRideMap(container: HTMLElement, view: { center: LngLat; zoom: number; bearing: number }): maplibregl.Map {
  const map = new maplibregl.Map({
    container,
    style: STYLE_URL,
    ...view,
    attributionControl: { compact: true },
    pitchWithRotate: false,
    maxPitch: 0,
    // Lets dev screenshots capture the WebGL canvas; off in production for speed.
    canvasContextAttributes: { preserveDrawingBuffer: import.meta.env.DEV },
  });
  map.touchZoomRotate.disableRotation();
  if (import.meta.env.DEV) (window as unknown as { rideMap: unknown }).rideMap = map;
  return map;
}

/** The arrow showing where you are. Add it to the map yourself. */
export function createMarker(): maplibregl.Marker {
  const element = document.createElement('div');
  element.className = 'me';
  element.innerHTML = '<svg viewBox="0 0 40 40"><path d="M20 3 L34 35 L20 27 L6 35 Z" fill="#000" stroke="#fff" stroke-width="3.5" stroke-linejoin="round"/></svg>';
  return new maplibregl.Marker({ element, rotationAlignment: 'map' });
}

/** Darken roads and labels so they survive direct sun. */
export function tuneBasemap(map: maplibregl.Map) {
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

/** The first layer above the roads that isn't one: a street name, or the route or trail. */
export function aboveRoads(map: maplibregl.Map): string | undefined {
  const layers = map.getStyle().layers;
  const lastRoad = layers.map((l) => l.type === 'line' && l['source-layer'] === 'transportation').lastIndexOf(true);
  return layers.slice(lastRoad + 1).find((l) => l.type === 'symbol' || l.id === 'route-casing' || l.id === 'trail-casing')?.id;
}

/** Every road on Wandrer: light green if ridden, light red if not. Under the route and the street names. */
export function addWandrerLayer(map: maplibregl.Map, roads: WandrerRoads) {
  if (map.getSource('wandrer')) return;
  map.addSource('wandrer', { type: 'geojson', data: wandrerFeatures(roads) });
  map.addLayer({
    id: 'wandrer-roads', type: 'line', source: 'wandrer',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['match', ['get', 'status'], 'done', COLOURS.wandrerDone, COLOURS.wandrerNew],
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 12, 2, 15, 5, 17, 9, 20, 20],
    },
  }, aboveRoads(map));
}

/**
 * Whether the map follows you, and at what zoom. Moving or zooming the map stops it, until you
 * tap Recentre or ride 100 m without touching it again.
 */
export function createFollower(map: maplibregl.Map, mapEl: HTMLElement, recenter: HTMLElement, zoom: number, onRecentre: () => void) {
  let last: LngLat | undefined;
  let riddenSince = 0; // metres since you last moved the map
  let riddenFrom: LngLat | undefined;

  const follow = {
    on: true,
    /** What the map follows you at: the zoom you last left it on. */
    zoom,
    /** Set when following starts again, for a screen that would otherwise pick its own zoom. */
    keepZoom: false,
    /** How long the map glides to each new position. */
    ms: 900,
    resume() { follow.on = true; follow.zoom = map.getZoom(); follow.keepZoom = true; recenter.hidden = true; },
    /** Draw without the glide: you can be far away, and each new position restarts it before it arrives. */
    jump(draw: () => void) { follow.ms = 0; draw(); follow.ms = 900; },
    /** Forget where you were, for a jump that isn't riding. */
    forget() { riddenFrom = undefined; },
    /** Count the metres ridden since you moved the map. True once it's time to follow again. */
    riddenEnough(p: LngLat, accuracy: number): boolean {
      last = p;
      if (follow.on) return false;
      riddenFrom ??= p;
      // Only bank bigger moves, so GPS wobble while you're stopped doesn't add up.
      const moved = distance(riddenFrom, p);
      const ridden = riddenSince + moved;
      if (moved >= Math.max(10, Math.min(accuracy, 40))) { riddenSince = ridden; riddenFrom = p; }
      return ridden >= RECENTRE_AFTER_M;
    },
  };

  const pause = () => { follow.on = false; riddenSince = 0; riddenFrom = last; recenter.hidden = false; };
  map.on('dragstart', pause);
  // Watch the gestures themselves, because MapLibre's zoomstart doesn't reliably say whether a
  // person or the follow camera caused it. Double taps are the exception: only zoomstart has them.
  map.on('zoomstart', (e) => { if (e.originalEvent) pause(); });
  const down = new Map<number, { x: number; y: number }>();
  mapEl.addEventListener('wheel', pause, { passive: true });
  mapEl.addEventListener('dblclick', pause);
  mapEl.addEventListener('pointerdown', (e) => { down.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  mapEl.addEventListener('pointermove', (e) => {
    const from = down.get(e.pointerId);
    if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 5) pause();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) mapEl.addEventListener(type, (e) => { down.delete(e.pointerId); });
  recenter.addEventListener('click', () => { follow.resume(); onRecentre(); });
  return follow;
}

export const weakGps = (accuracy: number) => (accuracy > 30 ? `Weak GPS (±${Math.round(accuracy)} m)` : '');

export type OnPosition = (p: LngLat, accuracy: number, gpsHeading?: number | null, speed?: number | null) => void;

/** Follow the phone's position. Returns a function that stops. */
export function watchGps(onPosition: OnPosition, onProblem: (text: string) => void): () => void {
  if (!('geolocation' in navigator)) {
    onProblem('This browser has no GPS access.');
    return () => {};
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onPosition([p.coords.longitude, p.coords.latitude], p.coords.accuracy, p.coords.heading, p.coords.speed),
    (err) => onProblem(err.code === err.PERMISSION_DENIED ? 'Location blocked. Allow location for this site.' : 'No GPS signal yet…'),
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}

/** Keep the screen on. Returns a function that lets it sleep again. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | undefined;
  let stopped = false;
  const request = async () => {
    try {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
      const next = await navigator.wakeLock.request('screen');
      if (stopped) await next.release(); else lock = next;
    } catch { /* not allowed */ }
  };
  document.addEventListener('visibilitychange', request);
  request();
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', request);
    lock?.release().catch(() => {});
  };
}
