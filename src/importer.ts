import { NotARouteError, parseRouteText } from './route/parse.ts';
import { isWandrerFile, parseWandrer } from './route/wandrer.ts';
import { putRoute, putWandrer, saveDoc, type Backup, type SavedRoute } from './store.ts';

export interface ImportResult { routes: SavedRoute[]; messages: string[] }

export async function importText(text: string, filename: string): Promise<ImportResult> {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    let json: unknown;
    try { json = JSON.parse(trimmed); } catch { /* the parser below explains */ }
    if (isWandrerFile(json)) {
      const roads = parseWandrer(json);
      await putWandrer(roads);
      return { routes: [], messages: ['Wandrer roads updated.'] };
    }
    try {
      const o = (json ?? {}) as Partial<Backup>;
      if (o.format === 'maps-backup' && Array.isArray(o.routes)) {
        // A backup from another device doesn't bring that device's saved maps with it.
        const routes = o.routes.map((r) => ({ ...r, offline: undefined }));
        for (const r of routes) await putRoute(r);
        return { routes, messages: [`Restored ${routes.length} route${routes.length === 1 ? '' : 's'} from backup.`] };
      }
    } catch { /* fall through to the parser's error */ }
  }
  const doc = parseRouteText(text, filename);
  const { route, existed, updated } = await saveDoc(doc);
  return { routes: [route], messages: [updated ? `Updated "${route.name}".` : existed ? `"${route.name}" is already saved.` : `Added "${route.name}".`] };
}

export async function importFiles(files: Iterable<File>): Promise<ImportResult> {
  const out: ImportResult = { routes: [], messages: [] };
  for (const f of files) {
    try {
      const r = await importText(await f.text(), f.name);
      out.routes.push(...r.routes);
      out.messages.push(...r.messages);
    } catch (e) {
      out.messages.push(`${f.name}: ${e instanceof NotARouteError ? e.message : 'could not be read.'}`);
    }
  }
  return out;
}

/** Fetch a route from a CORS-enabled URL, in the browser only. */
export async function importFromUrl(url: string): Promise<ImportResult> {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.hostname !== 'localhost') throw new Error('Route links must use https.');
  let res: Response;
  try {
    res = await fetch(u, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('Could not fetch that link. The server may not allow cross-site loading (CORS).');
  }
  if (!res.ok) throw new Error(`The link returned ${res.status}.`);
  const name = decodeURIComponent(u.pathname.split('/').pop() || 'Route');
  return importText(await res.text(), name);
}

/** Read files the service worker received through the Android share sheet. */
export async function importShareInbox(): Promise<ImportResult> {
  const out: ImportResult = { routes: [], messages: [] };
  if (!('caches' in window)) return out;
  const cache = await caches.open('share-inbox');
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    const name = new URL(req.url).searchParams.get('name') ?? 'Shared route';
    await cache.delete(req);
    if (!res) continue;
    const r = await importFiles([new File([await res.blob()], name)]);
    out.routes.push(...r.routes);
    out.messages.push(...r.messages);
  }
  return out;
}
