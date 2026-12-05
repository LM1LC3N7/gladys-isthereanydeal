// -----------------------------------------------------------------------------
// Test material: an API key made at run time (never a real one), synthetic
// IsThereAnyDeal answers shaped after the official API documentation (never
// captured answers), a fake fetch, a memory /data and a logger that keeps
// every line.
// -----------------------------------------------------------------------------

import { setFetch } from '../../src/http.js';

/** A key built at run time (never a literal of a real format). */
export const makeKey = (seed) => [seed, 'k'.repeat(6), '42'].join('').repeat(5).slice(0, 40);
export const KEY = makeKey('a1f0');
export const KEY_2 = makeKey('d2e7');

/** Synthetic game ids (UUID shaped, not real ones). */
export const gid = (n) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;

export const GAMES = {
  220: { id: gid(220), title: 'Test Game Two' },
  hades: { id: gid(1), title: 'Hades Test' },
  celeste: { id: gid(2), title: 'Celeste Test' },
};

export const CONFIG = { api_key: KEY, games: '220; Hades; Celeste', country: 'FR' };

export const json = (body, { status = 200, headers = {} } = {}) => ({
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: {
    'content-type': 'application/json',
    date: 'Wed, 11 Nov 2026 10:00:00 GMT',
    ...headers,
  },
});

/** The documented error envelope of IsThereAnyDeal. */
export const apiError = (status, reason = 'Invalid api key') =>
  json({ status_code: status, reason_phrase: reason }, { status });

export const price = (amount, currency = 'EUR') => ({
  amount,
  amountInt: Math.round(amount * 100),
  currency,
});

/** One deal of the prices answer (obj.deal2 of the documentation). */
export function deal(shop, amount, { regular = 19.99, cut, currency = 'EUR' } = {}) {
  return {
    shop: { id: shop.length, name: shop },
    price: price(amount, currency),
    regular: price(regular, currency),
    cut: cut ?? Math.round((1 - amount / regular) * 100),
    voucher: null,
    storeLow: null,
    flag: null,
    drm: [],
    platforms: [{ id: 1, name: 'Windows' }],
    timestamp: '2026-11-11T09:00:00+01:00',
    expiry: null,
    url: `https://itad.link/test/${shop.toLowerCase()}/`,
  };
}

/**
 * A fake IsThereAnyDeal: `market[id]` = { deals: [...], low } per game id,
 * changed by the tests between two cycles.
 */
export function fakeItad(market = defaultMarket()) {
  const handler = (call) => {
    const path = call.url.pathname;
    if (path === '/games/lookup/v1') {
      const appid = call.url.searchParams.get('appid');
      const title = call.url.searchParams.get('title');
      const game = appid ? GAMES[appid] : GAMES[title?.toLowerCase()];
      return json(
        game ? { found: true, game: { ...game, slug: 'x', type: 'game' } } : { found: false },
      );
    }
    if (path === '/games/prices/v3' && call.init.method === 'POST') {
      const ids = JSON.parse(call.init.body);
      return json(
        ids
          .filter((id) => market[id])
          .map((id) => ({
            id,
            historyLow: { all: market[id].low ?? null, y1: null, m3: null },
            deals: market[id].deals,
          })),
      );
    }
    return json({ status_code: 404, reason_phrase: 'Not Found' }, { status: 404 });
  };
  handler.market = market;
  return handler;
}

export function defaultMarket() {
  return {
    [gid(220)]: { deals: [deal('Steam', 9.99), deal('GOG', 7.49)], low: price(1.99) },
    [gid(1)]: { deals: [deal('Steam', 24.5, { regular: 24.5, cut: 0 })], low: price(9.99) },
    [gid(2)]: { deals: [deal('Humble', 4.99)], low: price(4.99) },
  };
}

/**
 * Replace fetch: `handler(call)` returns `{ status, body, headers }`, throws,
 * or never resolves (the request then ends on its AbortSignal).
 */
export function installFetch(handler, clock) {
  const calls = [];
  const previous = setFetch(async (url, init) => {
    const call = { url: new URL(url), init, at: clock?.monotonic() };
    calls.push(call);
    const result = await Promise.race([
      handler(call),
      new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
    ]);
    const status = result.status ?? 200;
    return new Response(status === 204 ? null : (result.body ?? ''), {
      status,
      headers: result.headers ?? {},
    });
  });
  return { calls, restore: () => setFetch(previous) };
}

/**
 * A /data in memory; `broken`/`slow` make reads fail or hang; `failWrites`
 * makes writes fail; `hold` (a function returning a promise) delays each write.
 */
export function memoryFs(initial) {
  const files = new Map(initial ? [['/data/state.json', JSON.stringify(initial)]] : []);
  const fs = {
    files,
    reads: 0,
    writes: [],
    broken: false,
    slow: false,
    failWrites: false,
    hold: null,
    writeStarts: 0,
    async stat(path) {
      if (fs.slow) return new Promise(() => {});
      // broken: the read itself fails (and is counted)
      if (fs.broken) return { size: 0, isDirectory: () => false };
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { size: files.get(path).length, isDirectory: () => false };
    },
    async readFile(path) {
      fs.reads += 1;
      if (fs.slow) return new Promise(() => {});
      if (fs.broken) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(path);
    },
    async writeFile(path, text) {
      fs.writeStarts += 1;
      if (fs.hold) await fs.hold();
      if (fs.failWrites) throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      fs.writes.push(text);
      files.set(path, text);
    },
    async rename(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
    },
    state: () => JSON.parse(files.get('/data/state.json') ?? '{}'),
  };
  return fs;
}

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')}`,
      );
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}
