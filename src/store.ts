// Routes live in this browser's IndexedDB only. Nothing is uploaded.
import type { RouteDoc } from './route/types.ts';

export interface SavedRoute {
  id: string;
  name: string;
  added: string;
  distance_m: number;
  new_m?: number;
  doc: RouteDoc;
  /** Set once this route's map is saved for offline use. */
  offline?: { savedAt: string; tiles: number };
}

const DB = 'maps';
const STORE = 'routes';
let dbp: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const listRoutes = async () =>
  (await tx<SavedRoute[]>('readonly', (s) => s.getAll())).sort((a, b) => b.added.localeCompare(a.added));
export const getRoute = (id: string) => tx<SavedRoute | undefined>('readonly', (s) => s.get(id));
export const putRoute = (r: SavedRoute) => tx('readwrite', (s) => s.put(r));
export const deleteRoute = (id: string) => tx('readwrite', (s) => s.delete(id));

export async function renameRoute(id: string, name: string) {
  const r = await getRoute(id);
  if (!r) return;
  r.name = name;
  r.doc = { ...r.doc, name };
  await putRoute(r);
}

/** Stable id from the route content, so importing the same route twice doesn't duplicate it. */
export async function routeId(doc: RouteDoc): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(doc.line) + JSON.stringify(doc.turns ?? []));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function saveDoc(doc: RouteDoc): Promise<{ route: SavedRoute; existed: boolean }> {
  const id = await routeId(doc);
  const existing = await getRoute(id);
  if (existing) return { route: existing, existed: true };
  const route: SavedRoute = { id, name: doc.name, added: new Date().toISOString(), distance_m: doc.distance_m ?? 0, new_m: doc.new_m, doc };
  await putRoute(route);
  return { route, existed: false };
}

export interface Backup { format: 'maps-backup'; version: 1; exported: string; routes: SavedRoute[] }

export async function exportBackup(): Promise<Backup> {
  return { format: 'maps-backup', version: 1, exported: new Date().toISOString(), routes: await listRoutes() };
}
