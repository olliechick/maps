// Auto-loading: a private folder of routes that this browser checks when the app opens. Its address
// is only ever in the setup link and this browser's storage. Never put one in the code or the docs.
import { importText, type ImportResult } from './importer.ts';

const KEY = 'maps.feed';
interface Feed { url: string; seen: Record<string, string>; checked?: string }
export interface FeedFile { file: string; hash: string }

/** The list's address from a setup link (`…/#feed=<https url>`), or undefined if it isn't one. */
export function feedFromLink(link: string): string | undefined {
  const at = link.indexOf('#');
  const value = at < 0 ? null : new URLSearchParams(link.slice(at + 1)).get('feed');
  if (!value) return undefined;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.hostname === 'localhost' ? u.href : undefined;
  } catch { return undefined; }
}

/** The files a list offers. Names only, so a list can't point anywhere outside its own folder. */
export function parseFeed(json: unknown): FeedFile[] {
  const o = json as { format?: unknown; version?: unknown; files?: unknown } | null;
  if (o?.format !== 'maps-feed' || o.version !== 1 || !Array.isArray(o.files)) throw new Error('Not a route list.');
  return o.files.filter((f): f is FeedFile => typeof f?.file === 'string' && /^\w[\w.-]*$/.test(f.file) && typeof f.hash === 'string');
}

function load(): Feed | undefined {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? undefined; } catch { return undefined; }
}
const save = (f: Feed) => localStorage.setItem(KEY, JSON.stringify(f));

export const feedStatus = () => { const f = load(); return f && { host: new URL(f.url).hostname, checked: f.checked }; };
export function setFeed(url: string) { if (load()?.url !== url) save({ url, seen: {} }); }
export const removeFeed = () => localStorage.removeItem(KEY);

async function get(url: string | URL): Promise<string> {
  const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-cache' });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.text();
}

let running: Promise<ImportResult> | undefined;

/** Load anything new. Each version of a file loads once, so a route you delete stays deleted. */
export function syncFeed(): Promise<ImportResult> {
  running ??= sync().finally(() => { running = undefined; });
  return running;
}

async function sync(): Promise<ImportResult> {
  const out: ImportResult = { routes: [], messages: [] };
  const feed = load();
  if (!feed) return out;
  const files = parseFeed(JSON.parse(await get(feed.url)));
  let failed = false;
  for (const { file, hash } of files) {
    if (feed.seen[file] === hash) continue;
    try {
      const r = await importText(await get(new URL(file, feed.url)), file);
      out.routes.push(...r.routes);
      out.messages.push(...r.messages.filter((m) => !m.endsWith('is already saved.')));
      feed.seen[file] = hash;
    } catch { failed = true; continue; } // try it again next time
    if (load()?.url !== feed.url) return out; // turned off, or changed, while loading
    save(feed);
  }
  if (load()?.url !== feed.url) return out;
  if (!failed) feed.checked = new Date().toISOString();
  save(feed);
  if (failed) out.messages.push("Some new routes couldn't load. They'll be tried again next time.");
  return out;
}
