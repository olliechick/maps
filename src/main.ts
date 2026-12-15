import './style.css';
import { importFiles, importFromUrl, importShareInbox, importText, type ImportResult } from './importer.ts';
import { formatDistance } from './route/geo.ts';
import { toGpx } from './route/parse.ts';
import { loadSettings, saveSettings } from './settings.ts';
import { deleteRoute, exportBackup, getRoute, listRoutes, renameRoute, type SavedRoute } from './store.ts';
import { download, h, safeName, toast } from './ui/dom.ts';

const app = document.getElementById('app')!;

function report(r: ImportResult) {
  if (r.messages.length) toast(r.messages.join(' '));
}

async function showList() {
  history.replaceState(null, '', location.pathname);
  const routes = await listRoutes();
  const settings = loadSettings();

  const fileInput = h('input', { type: 'file', accept: '.gpx,.json,.geojson,application/gpx+xml,application/json,application/geo+json', multiple: true, hidden: true });
  fileInput.addEventListener('change', async () => {
    if (fileInput.files?.length) { report(await importFiles(fileInput.files)); showList(); }
  });

  const linkInput = h('input', { type: 'url', placeholder: 'https://… link to a GPX or route file', 'aria-label': 'Route link' });
  const loadLink = async () => {
    if (!linkInput.value.trim()) return;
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

  const backupInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  backupInput.addEventListener('change', async () => {
    if (backupInput.files?.length) { report(await importFiles(backupInput.files)); showList(); }
  });

  app.replaceChildren(
    h('main', { class: 'list' },
      h('header', {},
        h('h1', {}, 'Maps'),
        h('p', { class: 'tag' }, 'Your routes never leave your phone.')),
      h('section', { class: 'load' },
        h('button', { class: 'big', onclick: () => fileInput.click() }, 'Open a route file'),
        fileInput,
        h('p', { class: 'hint' }, 'GPX from OsmAnd, Komoot, Strava or Ride with GPS, GeoJSON, or a route file. You can also drop files here, or share them to Maps on Android.'),
        h('div', { class: 'row' }, linkInput, h('button', { onclick: loadLink }, 'Load'))),
      h('section', {},
        h('h2', {}, 'Routes'),
        routes.length
          ? h('ul', { class: 'routes' }, ...routes.map(routeItem))
          : h('p', { class: 'empty' }, 'No routes yet. ', h('button', { class: 'link', onclick: loadDemo }, 'Try the demo route'), '.')),
      h('section', { class: 'settings' },
        h('h2', {}, 'Settings'),
        h('label', {}, 'Map ', orient),
        h('label', {}, voice, ' Speak turns (for riding without a mount)')),
      h('section', { class: 'backup' },
        h('h2', {}, 'Backup'),
        h('div', { class: 'row' },
          h('button', { onclick: async () => download(`maps-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportBackup()), 'application/json') }, 'Export all'),
          h('button', { onclick: () => backupInput.click() }, 'Import all'), backupInput)),
      h('footer', {},
        h('p', {}, 'Routes are read and stored in this browser only. Map data © ', h('a', { href: 'https://www.openstreetmap.org/copyright' }, 'OpenStreetMap contributors'), ', tiles by ', h('a', { href: 'https://openfreemap.org' }, 'OpenFreeMap'), '.'))),
  );
}

function routeItem(r: SavedRoute) {
  const meta = [formatDistance(r.distance_m), r.new_m ? `${(r.new_m / 1000).toFixed(1)} km new` : null, new Date(r.added).toLocaleDateString('en-NZ')].filter(Boolean).join(' · ');
  const more = h('details', { class: 'more' },
    h('summary', { 'aria-label': `More actions for ${r.name}` }, '⋯'),
    h('div', { class: 'menu' },
      h('button', { onclick: async () => { const n = prompt('Rename route', r.name); if (n?.trim()) { await renameRoute(r.id, n.trim()); showList(); } } }, 'Rename'),
      h('button', { onclick: () => download(`${safeName(r.name)}.gpx`, toGpx(r.doc), 'application/gpx+xml') }, 'Export GPX (for OsmAnd)'),
      h('button', { onclick: () => download(`${safeName(r.name)}.json`, JSON.stringify(r.doc), 'application/json') }, 'Export route file'),
      h('button', { onclick: () => ride(r.id, true) }, 'Simulate ride'),
      h('button', { class: 'danger', onclick: async () => { if (confirm(`Delete "${r.name}"?`)) { await deleteRoute(r.id); showList(); } } }, 'Delete')));
  return h('li', {},
    h('button', { class: 'route', onclick: () => ride(r.id) },
      h('span', { class: 'name' }, r.name),
      h('span', { class: 'meta' }, meta),
      !r.doc.turns?.length && h('span', { class: 'meta' }, 'No turn data: follow-the-line mode')),
    more);
}

async function ride(id: string, simulate = false) {
  const r = await getRoute(id);
  if (!r) return showList();
  history.pushState({ ride: id }, '', `?ride=${id}${simulate ? '&sim=1' : ''}`);
  const { startRide } = await import('./ui/ride.ts');
  startRide(app, r, { simulate, onExit: () => showList() });
}

window.addEventListener('popstate', () => showList());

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
    if (q.get('ride')) return ride(q.get('ride')!, q.has('sim'));
  } catch (e) {
    toast((e as Error).message);
  }
  showList();
}

boot();
