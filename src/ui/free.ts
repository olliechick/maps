// Riding without a route: a map that follows you, with your Wandrer roads and a trail of where you've been.
import type { GeoJSONSource } from 'maplibre-gl';
import { regionStatus } from '../offline/save.ts';
import { CHRISTCHURCH, lineInBox } from '../offline/tiles.ts';
import { formatDistance } from '../route/geo.ts';
import { addToTrail, continueTrail, headingTracker, newTrail, trailFeature, type Trail } from '../route/trail.ts';
import type { LngLat } from '../route/types.ts';
import type { WandrerRoads } from '../route/wandrer.ts';
import { loadSettings, saveSettings } from '../settings.ts';
import { getTrail, getWandrer, putTrail } from '../store.ts';
import { h, toast } from './dom.ts';
import {
  aboveRoads, addWandrerLayer, COLOURS, createFollower, createMarker, createRideMap, keepAwake, lineWidth, tuneBasemap, watchGps, weakGps,
} from './ride-map.ts';

const SAVE_EVERY_MS = 5000;

/** Start riding without a route. Returns a function that stops GPS and saves the trail. */
export function startFree(app: HTMLElement, opts: { onExit: () => void }): () => void {
  const settings = loadSettings();
  const mapEl = h('div', { class: 'ride-map' });
  const status = h('div', { class: 'gps-status' });
  const recenter = h('button', { class: 'recenter', hidden: true }, 'Recentre');
  const ridden = h('div', { class: 'remaining' });
  const orientBtn = h('button', { 'aria-label': 'Map orientation' });
  const exitBtn = h('button', { 'aria-label': 'End ride', onclick: opts.onExit }, '✕');
  app.replaceChildren(h('div', { class: 'ride free' },
    h('div', { class: 'map-wrap' }, mapEl, status, recenter),
    h('div', { class: 'ride-bar' }, exitBtn, ridden, orientBtn)));

  let pos: LngLat | undefined;
  let heading = 0;
  let trail: Trail = newTrail();
  let loaded = false;
  let stopped = false;
  let gpsText = 'Waiting for GPS…';

  // Until GPS finds you, show the whole city.
  const [w, s, e, n] = CHRISTCHURCH.bbox;
  const map = createRideMap(mapEl, { center: [(w + e) / 2, (s + n) / 2], zoom: 11, bearing: 0 });
  const marker = createMarker();
  const follow = createFollower(map, mapEl, recenter, settings.freeZoom, () => { keepZoom(); follow.jump(render); });
  const keepZoom = () => { settings.freeZoom = follow.zoom; saveSettings(settings); };

  const updateStatus = () => {
    const saved = regionStatus() && (!pos || lineInBox([pos], CHRISTCHURCH.bbox));
    const offline = navigator.onLine ? '' : saved ? 'Offline' : regionStatus() ? 'Offline: outside the saved map' : 'Offline: map not saved';
    status.textContent = [gpsText, offline].filter(Boolean).join(' · ');
    status.hidden = !status.textContent;
  };
  window.addEventListener('online', updateStatus);
  window.addEventListener('offline', updateStatus);

  let roads: WandrerRoads | undefined;
  if (settings.wandrer) {
    getWandrer().then((found) => {
      if (stopped) return;
      roads = found;
      if (!found) toast('To see ridden and unridden roads, open a Wandrer roads file on the home screen.');
      else if (loaded) addWandrerLayer(map, found);
    }).catch(() => { /* ride without them */ });
  } else toast('Wandrer roads are hidden. Turn them on in Settings.');

  map.on('load', () => {
    tuneBasemap(map);
    map.addSource('trail', { type: 'geojson', data: trailFeature(trail, pos) });
    const layout = { 'line-cap': 'round' as const, 'line-join': 'round' as const };
    const above = aboveRoads(map);
    map.addLayer({ id: 'trail-casing', type: 'line', source: 'trail', layout, paint: { 'line-color': COLOURS.casing, 'line-width': lineWidth(13) } }, above);
    map.addLayer({ id: 'trail-line', type: 'line', source: 'trail', layout, paint: { 'line-color': COLOURS.ridden, 'line-width': lineWidth(8) } }, above);
    if (roads) addWandrerLayer(map, roads);
    loaded = true;
    render();
  });

  function render() {
    orientBtn.textContent = settings.orientation === 'heading' ? '⬆ Ahead' : 'N Up';
    ridden.textContent = `${formatDistance(trail.metres)} ridden`;
    if (loaded) (map.getSource('trail') as GeoJSONSource).setData(trailFeature(trail, pos));
    if (!pos) return;
    marker.setLngLat(pos).setRotation(heading);
    if (!follow.on) return;
    const ahead = settings.orientation === 'heading';
    map.easeTo({
      center: pos,
      bearing: ahead ? heading : 0,
      zoom: follow.zoom,
      // Heading up, sit low on the screen to show more of what's ahead.
      padding: { top: ahead ? Math.round(mapEl.clientHeight * 0.35) : 0, bottom: 0, left: 0, right: 0 },
      duration: follow.ms,
      easing: (t: number) => t,
    });
  }
  orientBtn.addEventListener('click', () => {
    settings.orientation = settings.orientation === 'heading' ? 'north' : 'heading';
    saveSettings(settings);
    render();
  });

  let savedAt = 0;
  let unsaved = false;
  const saveTrail = () => {
    if (!unsaved) return;
    unsaved = false;
    savedAt = Date.now();
    putTrail(trail).catch(() => { unsaved = true; });
  };
  // The phone can close the app any time after it's hidden.
  const onHidden = () => { if (document.visibilityState === 'hidden') saveTrail(); };
  document.addEventListener('visibilitychange', onHidden);

  const nextHeading = headingTracker();
  function onPosition(p: LngLat, accuracy: number, gpsHeading?: number | null, speed?: number | null) {
    const first = !pos;
    pos = p;
    heading = nextHeading(p, accuracy, gpsHeading, speed);
    if (addToTrail(trail, p, accuracy, Date.now())) unsaved = true;
    if (Date.now() - savedAt > SAVE_EVERY_MS) saveTrail();
    gpsText = weakGps(accuracy);
    updateStatus();
    if (first) marker.setLngLat(p).addTo(map);
    const again = follow.riddenEnough(p, accuracy);
    if (again) { follow.resume(); keepZoom(); }
    if (first || again) follow.jump(render); else render();
  }

  // Load the trail before the first position, so that position goes on the end of it.
  let stopGps = () => {};
  getTrail().catch(() => undefined).then((saved) => {
    if (stopped) return;
    trail = continueTrail(saved, Date.now());
    render();
    stopGps = watchGps(onPosition, (text) => { gpsText = text; updateStatus(); });
    if (import.meta.env.DEV) Object.assign(window, { rideDebug: { onPosition, stopGps, trail } });
  });
  const letSleep = keepAwake();
  updateStatus();
  render();

  return () => {
    stopped = true;
    window.removeEventListener('online', updateStatus);
    window.removeEventListener('offline', updateStatus);
    document.removeEventListener('visibilitychange', onHidden);
    stopGps();
    letSleep();
    saveTrail();
    map.remove();
  };
}
