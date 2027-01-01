import './style.css';
import { feedFromLink, feedStatus, removeFeed, setFeed, syncFeed } from './feed.ts';
import { importFiles, importFromUrl, importShareInbox, importText, type ImportResult } from './importer.ts';
import {
  offlineSupported, pruneSavedTiles, regionStatus, removeRegionMap, routeMapAvailable, saveRegionMap, saveRouteMap, storageUsed,
} from './offline/save.ts';
import { formatDistance } from './route/geo.ts';
import { toGpx } from './route/parse.ts';
import { loadSettings, saveSettings } from './settings.ts';
import { deleteRoute, deleteWandrer, exportBackup, getRoute, getWandrer, listRoutes, renameRoute, type SavedRoute } from './store.ts';
import { download, h, safeName, toast } from './ui/dom.ts';

declare const __BUILD_TIME__: string;

const app = document.getElementById('app')!;

function report(r: ImportResult) {
  if (r.messages.length) toast(r.messages.join(' '));
  saveMaps(r.routes);
}

// Offline maps: each new route's map is saved in the background, one route at a time.
const saving = new Map<string, string>(); // route id → progress text
let saveChain = Promise.resolve();
let regionProgress: string | undefined;

function setStatus(selector: string, text: string) {
  const el = document.querySelector(selector);
  if (el) el.textContent = text;
}

function saveMaps(routes: SavedRoute[], force = false) {
  if (!offlineSupported()) return;
  if (!navigator.onLine) {
    if (force) toast("You're offline. The map will save next time you open Maps online.");
    return;
  }
  for (const r of routes) {
    if ((r.offline && !force) || saving.has(r.id)) continue;
    saving.set(r.id, 'Saving map…');
    saveChain = saveChain.then(async () => {
      const current = await getRoute(r.id);
      if (!current) return;
      try {
        await saveRouteMap(current, (done, total) => {
          saving.set(r.id, `Saving map ${done}/${total}`);
          setStatus(`[data-offline="${r.id}"]`, saving.get(r.id)!);
        });
      } catch {
        if (force) toast(`Couldn't save the map for "${current.name}". Check your connection.`);
      } finally {
        saving.delete(r.id);
        if (document.querySelector('.list')) showList();
      }
    });
  }
}

// New routes from your private folder, if you've set one up.
let feedChecked = 0;
async function checkFeed(tellMe = false) {
  if (!feedStatus()) return;
  if (!navigator.onLine) { if (tellMe) toast("You're offline. New routes will load next time you open Maps online."); return; }
  feedChecked = Date.now();
  try {
    const r = await syncFeed();
    report(r);
    if (tellMe && !r.messages.length) toast('No new routes.');
    if ((tellMe || r.messages.length) && document.querySelector('.list')) showList();
  } catch {
    if (tellMe) toast("Couldn't check for new routes. Try again later.");
  }
}

/** Follow a setup link. Asks first, because a link could come from anyone. */
function setUpFeed(url: string): boolean {
  if (!confirm(`Load new routes automatically from ${new URL(url).hostname}?`)) return false;
  setFeed(url);
  return true;
}

/** If the page was opened with a setup link, set it up. */
async function openFeedLink(): Promise<boolean> {
  const url = feedFromLink(location.hash);
  if (!url) return false;
  history.replaceState(null, '', location.pathname); // keep the private address out of sight
  const on = setUpFeed(url);
  await showList();
  if (on) checkFeed(true);
  return true;
}
// Coming back to an app that was already open counts as opening it.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && document.querySelector('.list') && Date.now() - feedChecked > 60000) checkFeed();
});

function offlineStatus(r: SavedRoute): string {
  return saving.get(r.id) ?? (r.offline ? 'Map saved offline' : routeMapAvailable(r) ? 'Map saved (Christchurch)' : 'Map not saved offline');
}

// Stops the ride on screen, if there is one. The back button leaves a ride as well as ✕.
let stopRide: (() => void) | undefined;
function endRide() {
  stopRide?.();
  stopRide = undefined;
}

async function showList() {
  endRide();
  history.replaceState(null, '', location.pathname);
  const routes = await listRoutes();
  const settings = loadSettings();
  const wandrer = await getWandrer();

  const fileInput = h('input', { type: 'file', accept: '.gpx,.json,.geojson,application/gpx+xml,application/json,application/geo+json', multiple: true, hidden: true });
  fileInput.addEventListener('change', async () => {
    if (fileInput.files?.length) { report(await importFiles(fileInput.files)); showList(); }
  });

  const linkInput = h('input', { type: 'url', placeholder: 'Paste a route link', 'aria-label': 'Route link' });
  const loadLink = async () => {
    if (!linkInput.value.trim()) return;
    const feed = feedFromLink(linkInput.value.trim());
    if (feed) { if (setUpFeed(feed)) { await showList(); checkFeed(true); } return; }
    try { report(await importFromUrl(linkInput.value.trim())); showList(); } catch (e) { toast((e as Error).message); }
  };

  const loadDemo = async () => {
    const res = await fetch('/demo/hagley-loop.json');
    report(await importText(await res.text(), 'demo.json'));
    showList();
  };

  const orient = h('select', { 'aria-label': 'Map orientation' },
    h('option', { value: 'heading', selected: settings.orientation === 'heading' }, 'Heading up'),
    h('option', { value: 'north', selected: settings.orientation === 'north' }, 'North up'));
  orient.addEventListener('change', () => saveSettings({ ...loadSettings(), orientation: orient.value as 'heading' | 'north' }));
  const voice = h('input', { type: 'checkbox', checked: settings.voice });
  voice.addEventListener('change', () => saveSettings({ ...loadSettings(), voice: voice.checked }));

  const showRoads = h('input', { type: 'checkbox', checked: settings.wandrer });
  showRoads.addEventListener('change', () => saveSettings({ ...loadSettings(), wandrer: showRoads.checked }));
  const removeRoads = async () => {
    if (!confirm('Remove the Wandrer roads from this device?')) return;
    await deleteWandrer();
    showList();
  };

  const feed = feedStatus();
  const stopFeed = () => {
    if (!confirm("Stop loading new routes automatically? You'll need the setup link to turn it back on.")) return;
    removeFeed();
    showList();
  };

  const region = regionStatus();
  const saveRegion = async () => {
    regionProgress = 'Saving…';
    showList();
    try {
      await saveRegionMap((done, total) => { regionProgress = `Saving ${done}/${total}`; setStatus('.region-status', regionProgress); });
    } catch {
      toast("Couldn't save the Christchurch map. Check your connection.");
    }
    regionProgress = undefined;
    if (document.querySelector('.list')) showList();
  };
  const removeRegion = async () => {
    if (!confirm('Remove the saved Christchurch map? Routes with their own saved map keep it.')) return;
    await removeRegionMap();
    showList();
  };
  const usage = h('p', { class: 'usage' });
  storageUsed().then((bytes) => { if (bytes) usage.textContent = `Using ${(bytes / 1e6).toFixed(1)} MB on this device.`; });

  const backupInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  backupInput.addEventListener('change', async () => {
    if (backupInput.files?.length) { report(await importFiles(backupInput.files)); showList(); }
  });

  app.replaceChildren(
    h('main', { class: 'list' },
      h('header', {}, h('h1', {}, 'Maps')),
      h('section', { class: 'load' },
        h('button', { class: 'just-ride', onclick: () => freeRide() }, 'Just ride'),
        h('button', { class: 'big', onclick: () => fileInput.click() }, 'Open a route file'),
        fileInput,
        h('div', { class: 'row' }, linkInput, h('button', { onclick: loadLink }, 'Load'))),
      h('section', {},
        h('h2', {}, 'Routes'),
        routes.length
          ? h('ul', { class: 'routes' }, ...routes.map(routeItem))
          : h('p', { class: 'empty' }, 'No routes yet. ', h('button', { class: 'link', onclick: loadDemo }, 'Try the demo route'), '.')),
      feed && h('section', { class: 'feed' },
        h('h2', {}, 'New routes'),
        h('p', {}, 'Loaded automatically when you open Maps.', feed.checked && ` Last checked ${new Date(feed.checked).toLocaleString('en-NZ', { dateStyle: 'short', timeStyle: 'short' })}.`),
        h('div', { class: 'row' },
          h('button', { onclick: () => checkFeed(true) }, 'Check now'),
          h('button', { onclick: stopFeed }, 'Turn off'))),
      h('section', { class: 'settings' },
        h('h2', {}, 'Settings'),
        h('label', {}, 'Map ', orient),
        h('label', {}, voice, ' Speak turns'),
        wandrer && h('label', {}, showRoads, ' Show Wandrer roads'),
        wandrer && h('div', { class: 'row wandrer' },
          h('span', {}, h('i', { class: 'swatch done' }), 'Ridden ', h('i', { class: 'swatch new' }), 'Not ridden',
            wandrer.date && ` · as of ${new Date(`${wandrer.date}T00:00`).toLocaleDateString('en-NZ')}`),
          h('button', { onclick: removeRoads }, 'Remove'))),
      offlineSupported() && h('section', { class: 'offline' },
        h('h2', {}, 'Offline'),
        h('p', {}, 'Each route\'s map is saved when you add it.'),
        h('div', { class: 'row' },
          h('span', { class: 'region-status' }, regionProgress ?? (region ? 'Christchurch map saved' : 'Christchurch map not saved')),
          !regionProgress && (region
            ? h('button', { onclick: removeRegion }, 'Remove')
            : h('button', { onclick: saveRegion }, 'Save'))),
        usage),
      h('section', { class: 'backup' },
        h('h2', {}, 'Backup'),
        h('div', { class: 'row' },
          h('button', { onclick: async () => download(`maps-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportBackup()), 'application/json') }, 'Export all'),
          h('button', { onclick: () => backupInput.click() }, 'Import all'), backupInput)),
      h('footer', {},
        h('p', {}, 'Routes are read and stored in this browser only. Map data © ', h('a', { href: 'https://www.openstreetmap.org/copyright' }, 'OpenStreetMap contributors'), ', tiles by ', h('a', { href: 'https://openfreemap.org' }, 'OpenFreeMap'), '.'),
        h('p', {}, version))),
  );
}

/** When this build was made, in local time: v2026-12-27.14:05 */
const version = (() => {
  const d = new Date(__BUILD_TIME__);
  const two = (n: number) => String(n).padStart(2, '0');
  return `v${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.${two(d.getHours())}:${two(d.getMinutes())}`;
})();

function routeItem(r: SavedRoute) {
  const meta = [formatDistance(r.distance_m), r.new_m ? `${(r.new_m / 1000).toFixed(1)} km new` : null, new Date(r.added).toLocaleDateString('en-NZ')].filter(Boolean).join(' · ');
  const more = h('details', { class: 'more' },
    h('summary', { 'aria-label': `More actions for ${r.name}` }, '⋯'),
    h('div', { class: 'menu' },
      h('button', { onclick: async () => { const n = prompt('Rename route', r.name); if (n?.trim()) { await renameRoute(r.id, n.trim()); showList(); } } }, 'Rename'),
      h('button', { onclick: () => download(`${safeName(r.name)}.gpx`, toGpx(r.doc), 'application/gpx+xml') }, 'Export GPX'),
      h('button', { onclick: () => download(`${safeName(r.name)}.json`, JSON.stringify(r.doc), 'application/json') }, 'Export route file'),
      h('button', { onclick: () => ride(r.id, true) }, 'Simulate ride'),
      offlineSupported() && !r.offline && !saving.has(r.id) && h('button', { onclick: () => { saveMaps([r], true); showList(); } }, 'Save map offline'),
      h('button', { class: 'danger', onclick: async () => { if (confirm(`Delete "${r.name}"?`)) { await deleteRoute(r.id); await pruneSavedTiles(); showList(); } } }, 'Delete')));
  return h('li', {},
    h('button', { class: 'route', onclick: () => ride(r.id) },
      h('span', { class: 'name' }, r.name),
      h('span', { class: 'meta' }, meta),
      !r.doc.turns?.length && h('span', { class: 'meta' }, 'No turns: follow the line'),
      offlineSupported() && h('span', { class: 'meta offline-status', 'data-offline': r.id }, offlineStatus(r))),
    more);
}

async function ride(id: string, simulate = false) {
  const r = await getRoute(id);
  if (!r) return showList();
  history.pushState({ ride: id }, '', `?ride=${id}${simulate ? '&sim=1' : ''}`);
  const { startRide } = await import('./ui/ride.ts');
  endRide();
  stopRide = startRide(app, r, { simulate, onExit: () => showList() });
}

/** Ride with no route: the map follows you and draws where you've been. */
async function freeRide() {
  history.pushState({ free: true }, '', '?free=1');
  const { startFree } = await import('./ui/free.ts');
  endRide();
  stopRide = startFree(app, { onExit: () => showList() });
}

// Going back, or following a setup link with Maps already open, which only changes the hash.
window.addEventListener('popstate', async () => { if (!(await openFeedLink())) showList(); });

// Drag and drop anywhere on the route list.
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  if (e.dataTransfer?.files.length && document.querySelector('.list')) {
    report(await importFiles(e.dataTransfer.files));
    showList();
  }
});

async function boot() {
  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js');
  const q = new URLSearchParams(location.search);
  if (await openFeedLink()) return;
  try {
    if (q.has('shared')) {
      const r = await importShareInbox();
      report(r);
      if (r.routes.length === 1) return ride(r.routes[0].id);
    }
    if (q.get('route')) {
      const r = await importFromUrl(q.get('route')!);
      report(r);
      if (r.routes.length === 1) return ride(r.routes[0].id);
    }
    if (q.has('free')) return await freeRide();
    if (q.get('ride')) return ride(q.get('ride')!, q.has('sim'));
  } catch (e) {
    toast((e as Error).message);
  }
  showList();
  checkFeed();
  if (navigator.onLine) listRoutes().then((routes) => saveMaps(routes));
}

boot();
