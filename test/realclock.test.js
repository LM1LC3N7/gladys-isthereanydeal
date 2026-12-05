// -----------------------------------------------------------------------------
// Real clock, sped up, against a real local HTTP server (the kit's): the
// spacing of the calls, the refresh period and the /data re-read period are
// measured on real timers (late under load, never early), the key arrives in
// its header, and stop() leaves nothing running.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { IsThereAnyDealApp } from '../src/app.js';
import { API_BASE, CALL_GAP } from '../src/constants.js';
import { setFetch } from '../src/http.js';
import { Store } from '../src/store.js';
import { CONFIG, GAMES, KEY, defaultMarket, memoryFs, memoryLogger } from './helpers/fixtures.js';
import { httpServer } from './kit/http.mjs';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';

/** The fake IsThereAnyDeal on a real HTTP server; fetch is pointed at it. */
async function fakeServer(t) {
  const market = defaultMarket();
  const srv = await httpServer({
    routes: {
      'GET /games/lookup/v1': (r) => {
        const game = r.query.appid ? GAMES[r.query.appid] : GAMES[r.query.title?.toLowerCase()];
        return game ? { found: true, game } : { found: false };
      },
      'POST /games/prices/v3': (r) =>
        r.json
          .filter((id) => market[id])
          .map((id) => ({ id, historyLow: { all: market[id].low }, deals: market[id].deals })),
    },
  });
  // `sent`: the instants (simulated) the requests leave, read on the app clock.
  srv.sent = [];
  const previous = setFetch((url, init) => {
    srv.sent.push(srv.clock?.monotonic());
    return globalThis.fetch(String(url).replace(API_BASE, srv.url), init);
  });
  t.after(async () => {
    setFetch(previous);
    await srv.close();
  });
  return srv;
}

async function makeApp(t, { speed, fs = memoryFs(), config = CONFIG }) {
  const clock = realClock({ speed });
  const gladys = createFakeGladys({ selector: 'itad', config });
  const app = new IsThereAnyDealApp({
    gladys,
    logger: memoryLogger(),
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: new Store({ fs }),
  });
  // Cleanup in t.after: a failed assertion never leaves the app running.
  t.after(async () => {
    await app.stop();
    clock.close();
  });
  await gladys.connect();
  return { app, gladys, clock, fs };
}

async function until(check, label, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(label());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('the calls of a cycle are spaced by more than 1 s (measured), key in its header', async (t) => {
  const SPEED = 20;
  const srv = await fakeServer(t);
  const { app, clock } = await makeApp(t, { speed: SPEED });
  srv.clock = clock;
  await app.onConnected();
  await until(
    () => srv.requests.length >= 4,
    () => `only ${srv.requests.length} requests`,
  );
  assert.deepEqual(
    srv.requests.map((r) => `${r.method} ${r.path}`),
    [
      'GET /games/lookup/v1',
      'GET /games/lookup/v1',
      'GET /games/lookup/v1',
      'POST /games/prices/v3',
    ],
  );
  for (const r of srv.requests) {
    assert.equal(r.headers['itad-api-key'], KEY);
    assert.ok(!r.url.includes(KEY));
  }
  // Gaps between the instants the requests leave: never under 1 s (the
  // timers of the sped-up clock may fire a few simulated ms early).
  const gaps = srv.sent.slice(1).map((at, i) => at - srv.sent[i]);
  assert.ok(CALL_GAP > 1_000);
  for (const gap of gaps) assert.ok(gap >= 1_000 && gap < 10_000, `gaps ${gaps.map(Math.round)}`);
  await app.stop();
  assert.equal(srv.requests.length, 4);
  clock.close();
});

test('the refresh period is the interval (measured on 3 cycles)', async (t) => {
  const srv = await fakeServer(t);
  const { app, clock } = await makeApp(t, {
    speed: 600,
    config: { ...CONFIG, games: '220', refresh_minutes: 60 },
  });
  const spy = spyOn(app, 'runCycle', clock);
  await app.onConnected();
  await measurePeriod(spy, { count: 3, period: 3_600_000 });
  await app.stop();
  // Counted when they leave (one may still be on its way to the server).
  const count = srv.sent.length;
  assert.ok(count >= 3 && count <= 1 + spy.calls.length, `${count} calls`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(srv.sent.length, count, 'nothing leaves after stop()');
  clock.close();
});

test('/data unreadable: read again every 10 s (measured), stop leaves no timer', async (t) => {
  const SPEED = 20;
  await fakeServer(t);
  const fs = memoryFs();
  fs.broken = true;
  const { app, clock } = await makeApp(t, { speed: SPEED, fs });
  const reads = [];
  const readFile = fs.readFile;
  fs.readFile = (...args) => {
    reads.push(clock.monotonic());
    return readFile(...args);
  };
  await app.onConnected();
  await until(
    () => reads.length >= 4,
    () => `only ${reads.length} reads`,
  );
  const gaps = reads.slice(1).map((r, i) => r - reads[i]);
  for (const gap of gaps) {
    assert.ok(gap >= 9_000 && gap <= 25_000, `gaps ${gaps.map(Math.round)}`);
  }
  await app.stop();
  const count = reads.length;
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(reads.length, count);
  clock.close();
});
