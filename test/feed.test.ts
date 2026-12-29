import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedFromLink, feedStatus, parseFeed, setFeed, syncFeed } from '../src/feed.ts';

test('a setup link gives the list address, and other links do not', () => {
  const url = 'https://example.com/x/index.json';
  assert.equal(feedFromLink(`https://maps.example/#feed=${encodeURIComponent(url)}`), url);
  assert.equal(feedFromLink(`#feed=${encodeURIComponent(url)}`), url);
  for (const l of ['', '#', '#feed=', '#feed=nope', '#feed=http%3A%2F%2Fexample.com%2Fa', '#feed=javascript%3Aalert(1)', 'https://maps.example/?route=https%3A%2F%2Fexample.com']) {
    assert.equal(feedFromLink(l), undefined, l);
  }
});

test('a list only offers plain file names in its own folder', () => {
  const file = (name: unknown) => ({ file: name, hash: 'a' });
  const files = [file('loop.json'), file('../other.json'), file('https://evil.example/x.json'), file('/x.json'), file('..'), file(3), { file: 'x.json' }, null];
  assert.deepEqual(parseFeed({ format: 'maps-feed', version: 1, files }), [file('loop.json')]);
  for (const bad of [null, {}, { format: 'maps-feed', version: 2, files: [] }, { format: 'maps-feed', version: 1 }]) assert.throws(() => parseFeed(bad));
});

test('a file that fails is tried again, and the check is not marked done', async () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } });
  const asked: string[] = [];
  globalThis.fetch = (async (u: string | URL) => {
    asked.push(String(u));
    return String(u).endsWith('index.json') ? new Response(JSON.stringify({ format: 'maps-feed', version: 1, files: [{ file: 'a.json', hash: '1' }] })) : new Response('', { status: 404 });
  }) as typeof fetch;
  assert.deepEqual(await syncFeed(), { routes: [], messages: [] }, 'nothing set up');
  setFeed('https://example.com/k/index.json');
  assert.match((await syncFeed()).messages[0], /tried again/);
  await syncFeed();
  assert.equal(asked.filter((u) => u === 'https://example.com/k/a.json').length, 2);
  assert.equal(feedStatus()?.checked, undefined);
});
