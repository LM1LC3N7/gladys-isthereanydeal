// -----------------------------------------------------------------------------
// The integration against the SDK's fake Gladys, a fake IsThereAnyDeal, a
// memory /data and a clock that advances.
// -----------------------------------------------------------------------------

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { IsThereAnyDealApp, refusalMarks } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { ACTIONS, CALL_GAP, FEATURES, TRIGGERS } from '../src/constants.js';
import { gameDevice } from '../src/devices.js';
import { Store } from '../src/store.js';
import { testClock } from './helpers/clock.js';
import {
  CONFIG,
  KEY,
  KEY_2,
  apiError,
  deal,
  fakeItad,
  gid,
  installFetch,
  json,
  makeKey,
  memoryFs,
  memoryLogger,
  price,
} from './helpers/fixtures.js';

const MIN = 60_000;
const HOUR = 3600_000;
let fake;
const apps = [];
afterEach(async () => {
  fake?.restore();
  for (const { app, clock } of apps.splice(0)) {
    const done = app.stop();
    for (let i = 0; i < 50; i += 1) await clock.advance(100);
    await done;
  }
});

/** The devices the user created from the Discovery tab, for these game ids. */
function created(ids) {
  const g = createFakeGladys({ selector: 'itad' });
  return ids.map((id) => ({ ...gameDevice(g, { id, title: 'x' }, 'EUR'), selector: id }));
}

async function setup({
  config = CONFIG,
  initial,
  fs,
  handler,
  clock,
  devices = [],
  autoStart = true,
} = {}) {
  clock ??= testClock();
  fs ??= memoryFs(initial);
  const itad = handler ?? fakeItad();
  const state = { handler: itad };
  fake?.restore();
  fake = installFetch((call) => state.handler(call), clock);
  const gladys = createFakeGladys({ selector: 'itad', config, devices });
  const logger = memoryLogger();
  const app = new IsThereAnyDealApp({
    gladys,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: new Store({ fs }),
  });
  apps.push({ app, clock });
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());
  gladys.onScanRequest(() => app.onScan());
  gladys.onDeviceCreated((device) => app.onDeviceCreated(device));
  gladys.onDeviceUpdated((device) => app.onDeviceCreated(device));
  await gladys.connect();
  if (autoStart) await app.onConnected();
  await clock.settle();
  return { app, gladys, clock, fs, logger, state, itad };
}

/** Move the clock in small steps (the spacing waits on it). */
async function run(clock, total, step = 100) {
  for (let t = 0; t < total; t += step) await clock.advance(step);
}

async function drive(clock, promise, { total = 30_000, step = 100 } = {}) {
  let done = false;
  const result = promise.finally(() => {
    done = true;
  });
  for (let t = 0; t < total && !done; t += step) await clock.advance(step);
  return result;
}

const paths = () => fake.calls.map((c) => c.url.pathname);
const status = async (gladys) => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return gladys.fake.connectionStatus;
};
const everything = (ctx) =>
  [
    ctx.logger.lines.join('\n'),
    JSON.stringify(ctx.gladys.fake.connectionStatuses),
    JSON.stringify(ctx.gladys.fake.requests),
    [...ctx.fs.files.values()].join('\n'),
    ctx.fs.writes.join('\n'),
    fake.calls.map((c) => c.url.href).join('\n'),
  ].join('\n');
const feature = (id, key) => `ext:itad:game:${id}:${key}`;
const drops = (gladys) =>
  gladys.fake.sceneEvents.filter((e) => (e.key ?? e.trigger_key) === TRIGGERS.PRICE_DROP);

test('not configured: nothing sent, the status says what to enter', async () => {
  const ctx = await setup({ config: {} });
  await run(ctx.clock, 20_000);
  assert.equal(fake.calls.length, 0);
  const s = await status(ctx.gladys);
  assert.equal(s.connected, false);
  assert.match(s.message.en, /Enter the API key/);
});

test('an invalid key is named, never repeated; nothing sent', async () => {
  const bad = `${KEY.slice(0, 20)} x\n`;
  const ctx = await setup({ config: { ...CONFIG, api_key: bad, refresh_minutes: '5' } });
  await run(ctx.clock, 20_000);
  assert.equal(fake.calls.length, 0);
  const s = await status(ctx.gladys);
  assert.match(s.message.en, /Invalid configuration: API key, refresh interval/);
  assert.ok(!everything(ctx).includes(KEY.slice(0, 20)));
});

test('an empty list: nothing sent, the status asks for games', async () => {
  const ctx = await setup({ config: { api_key: KEY } });
  await run(ctx.clock, 20_000);
  assert.equal(fake.calls.length, 0);
  assert.match((await status(ctx.gladys)).message.en, /Enter the games/);
});

test('first cycle: each entry looked up once, one prices call, spaced; devices discovered', async () => {
  const ctx = await setup();
  await run(ctx.clock, 15_000);
  assert.deepEqual(paths(), [
    '/games/lookup/v1',
    '/games/lookup/v1',
    '/games/lookup/v1',
    '/games/prices/v3',
  ]);
  const gaps = fake.calls.slice(1).map((c, i) => c.at - fake.calls[i].at);
  for (const gap of gaps) assert.ok(gap >= CALL_GAP, `gaps ${gaps}`);
  const prices = fake.calls[3];
  assert.equal(prices.url.searchParams.get('country'), 'FR');
  assert.deepEqual(JSON.parse(prices.init.body), [gid(220), gid(1), gid(2)]);
  // The key travels in a header, never in the address.
  for (const call of fake.calls) {
    assert.equal(call.init.headers['ITAD-API-Key'], KEY);
    assert.ok(!call.url.href.includes(KEY));
    assert.match(
      call.init.headers['User-Agent'],
      /^gladys-isthereanydeal\/\d+\.\d+\.\d+ \(\+https/,
    );
    assert.equal(call.init.redirect, 'manual');
  }
  const discovered = ctx.gladys.fake.discoveredDevices;
  assert.deepEqual(
    discovered.map((d) => d.name),
    ['Test Game Two', 'Hades Test', 'Celeste Test'],
  );
  assert.equal(discovered[0].features[0].unit, 'euro');
  const s = await status(ctx.gladys);
  assert.equal(s.connected, true);
  assert.match(s.message.en, /3 game\(s\) followed/);
  // Second cycle: no lookup again, one prices call after the interval only.
  await run(ctx.clock, 6 * HOUR - 30 * MIN, MIN);
  assert.equal(fake.calls.length, 4);
  await run(ctx.clock, 31 * MIN, MIN);
  assert.deepEqual(paths().slice(4), ['/games/prices/v3']);
  assert.ok(
    !everything(ctx)
      .replace(/"ITAD-API-Key":"[^"]+"/g, '')
      .includes(KEY),
  );
});

test('states: only for created devices, cheapest deal, unknown never 0', async () => {
  const handler = fakeItad();
  handler.market[gid(2)] = { deals: [], low: null };
  const ctx = await setup({ handler, devices: created([gid(220), gid(2)]) });
  await run(ctx.clock, 15_000);
  const last = (id, key) => ctx.gladys.fake.lastState(feature(id, key));
  assert.equal(last(gid(220), FEATURES.BEST), 7.49);
  assert.equal(last(gid(220), FEATURES.REGULAR), 19.99);
  assert.equal(last(gid(220), FEATURES.LOW), 1.99);
  assert.equal(last(gid(220), FEATURES.DEAL), 'GOG · 7.49 EUR · -63%');
  // Hades not created: nothing. Celeste without a deal: nothing (not 0).
  const published = ctx.gladys.fake.states.map((s) => s.device_feature_external_id);
  assert.ok(!published.some((id) => id.includes(gid(1))));
  assert.ok(!published.some((id) => id.includes(gid(2))));
});

test('price drop: the first reading never fires, a lower best price fires once', async () => {
  const handler = fakeItad();
  const ctx = await setup({ handler });
  await run(ctx.clock, 15_000);
  assert.equal(drops(ctx.gladys).length, 0);
  // Hades drops from 24.50 to 12.25 at another shop; Celeste goes up.
  handler.market[gid(1)].deals.push(deal('Fanatical', 12.25, { regular: 24.5, cut: 50 }));
  handler.market[gid(2)].deals = [deal('Humble', 6.99)];
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  const events = drops(ctx.gladys);
  assert.equal(events.length, 1);
  const data = events[0].data ?? events[0];
  assert.equal(data.game, `ext:itad:game:${gid(1)}`);
  assert.equal(data.title, 'Hades Test');
  assert.equal(data.price, 12.25);
  assert.equal(data.previous_price, 24.5);
  assert.equal(data.regular_price, 24.5);
  assert.equal(data.cut, 50);
  assert.equal(data.currency, 'EUR');
  assert.equal(data.shop, 'Fanatical');
  assert.equal(data.url, 'https://itad.link/test/fanatical/');
  assert.equal(data.lowest_ever, 'no');
  // The same price again: no event; back up then down to the low: fires, lowest.
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 1);
  handler.market[gid(2)].deals = [deal('Humble', 4.99)];
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  const second = drops(ctx.gladys);
  assert.equal(second.length, 2);
  assert.equal((second[1].data ?? second[1]).lowest_ever, 'yes');
});

test('a drop fires only once its new price is written to /data', async () => {
  const handler = fakeItad();
  const ctx = await setup({ handler });
  await run(ctx.clock, 15_000);
  handler.market[gid(220)].deals = [deal('GOG', 2.49)];
  // The count of the call is written, the baseline after it is not.
  const save = ctx.app.store.save.bind(ctx.app.store);
  let calls = 0;
  ctx.app.store.save = (value) => {
    calls += 1;
    return calls === 2 ? Promise.reject(new Error('EIO')) : save(value);
  };
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 0, 'held back while not written');
  ctx.app.store.save = save;
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 1, 'seen again, fired once');
  assert.equal(ctx.fs.state().games.find((g) => g.id === gid(220)).best.price.amount, 2.49);
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 1);
});

test('a restart neither fires a drop again nor reads sooner than the interval', async () => {
  const handler = fakeItad();
  const fs = memoryFs();
  const clock = testClock();
  const first = await setup({ handler, fs, clock });
  await run(clock, 15_000);
  handler.market[gid(2)].deals = [deal('Humble', 1.99)];
  await run(clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(first.gladys).length, 1);
  await first.app.stop();
  apps.splice(0);
  const second = await setup({ handler, fs, clock }); // a new fake fetch: calls from 0
  await run(clock, HOUR, MIN);
  assert.equal(fake.calls.length, 0, 'no call before the interval');
  await run(clock, 6 * HOUR, MIN);
  assert.deepEqual(paths(), ['/games/prices/v3'], 'lookups kept in /data');
  assert.equal(drops(second.gladys).length, 0, 'same price: no new event');
});

test('a new country: prices never compared across countries', async () => {
  const handler = fakeItad();
  const ctx = await setup({ handler });
  await run(ctx.clock, 15_000);
  handler.market[gid(1)].deals = [deal('Steam', 3.0)];
  await ctx.app.start({ ...CONFIG, country: 'DE' });
  await run(ctx.clock, 20_000);
  assert.equal(fake.calls.at(-1).url.searchParams.get('country'), 'DE');
  assert.equal(drops(ctx.gladys).length, 0);
});

test('config saved while a cycle hangs: the prices are still read at the interval', async () => {
  const inner = fakeItad();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let hung = false;
  const handler = async (call) => {
    if (call.url.searchParams.get('title') === 'Hades' && !hung) {
      hung = true;
      await gate;
    }
    return inner(call);
  };
  const ctx = await setup({ handler });
  await run(ctx.clock, 8000);
  assert.ok(hung, 'the lookup hangs');
  await ctx.app.start({ ...CONFIG, refresh_minutes: 120 }); // saved meanwhile
  await run(ctx.clock, 20_000); // the timer of the new configuration fires first
  release();
  await ctx.clock.settle();
  await run(ctx.clock, 10 * HOUR, MIN);
  const prices = paths().filter((p) => p === '/games/prices/v3').length;
  assert.ok(prices >= 5, `${prices} prices calls in 10 h`);
});

test('a lookup unreadable or in 422 for one title holds that game only', async () => {
  const inner = fakeItad();
  const ctx = await setup({
    config: { ...CONFIG, games: '220; Bad; Hades; Celeste' },
    handler: (call) => {
      const title = call.url.searchParams.get('title');
      if (title === 'Bad') return json({ found: true, game: { id: 'nope', title: 'x' } });
      if (title === 'Hades') return json({ status_code: 422, reason_phrase: 'x' }, { status: 422 });
      return inner(call);
    },
  });
  await run(ctx.clock, 3 * HOUR, MIN);
  const prices = fake.calls.filter((c) => c.url.pathname === '/games/prices/v3');
  assert.equal(prices.length, 1, 'the prices of the others read in the first cycle');
  assert.deepEqual(JSON.parse(prices[0].init.body), [gid(220), gid(2)]);
  assert.equal(ctx.app.pause, null, 'never a pause for one title');
  assert.match((await status(ctx.gladys)).message.en, /2 game\(s\) followed\. Not found: 2/);
});

test('a shop missing from one answer then back is never a drop', async () => {
  const handler = fakeItad();
  const ctx = await setup({ handler, config: { ...CONFIG, games: '220' } });
  await run(ctx.clock, 15_000);
  const full = handler.market[gid(220)].deals; // Steam 9.99, GOG 7.49
  handler.market[gid(220)].deals = [full[0]];
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  handler.market[gid(220)].deals = full;
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 0, 'GOG back at the same price');
  // Missing from two answers in a row: gone, the reference follows (9.99).
  handler.market[gid(220)].deals = [full[0]];
  await run(ctx.clock, 12 * HOUR + 2 * MIN, MIN);
  handler.market[gid(220)].deals = full;
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  const events = drops(ctx.gladys);
  assert.equal(events.length, 1);
  assert.equal((events[0].data ?? events[0]).previous_price, 9.99);
  assert.equal((events[0].data ?? events[0]).price, 7.49);
  // A real rise (GOG answers at 8.49) then the fall: fires again at once.
  handler.market[gid(220)].deals = [full[0], deal('GOG', 8.49)];
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  handler.market[gid(220)].deals = full;
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 2);
  assert.equal((drops(ctx.gladys)[1].data ?? drops(ctx.gladys)[1]).previous_price, 8.49);
});

test('another currency: no drop, the reference starts again, a stale unit holds the states', async () => {
  const handler = fakeItad();
  const ctx = await setup({
    handler,
    config: { ...CONFIG, games: '220' },
    devices: created([gid(220)]), // created in euro
  });
  const best = feature(gid(220), FEATURES.BEST);
  await run(ctx.clock, 15_000);
  assert.equal(ctx.gladys.fake.lastState(best), 7.49);
  // The answer now in dollars, a lower amount: never compared.
  handler.market[gid(220)].deals = [deal('GOG', 5.49, { currency: 'USD', regular: 19.99 })];
  handler.market[gid(220)].low = price(1.99, 'USD');
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 0);
  assert.equal(ctx.gladys.fake.lastState(best), 7.49, 'never dollars on a euro feature');
  assert.match((await status(ctx.gladys)).message.en, /Currency changed for 1 device/);
  const found = ctx.gladys.fake.discoveredDevices.find((d) => d.external_id.endsWith(gid(220)));
  assert.equal(found.features.find((f) => f.external_id === best).unit, 'dollar');
  // "Update" pressed in the Discovery tab: the prices follow.
  await ctx.gladys.fake.deviceUpdated({ ...found, selector: gid(220) });
  await ctx.clock.settle();
  assert.equal(ctx.gladys.fake.lastState(best), 5.49);
  assert.match((await status(ctx.gladys)).message.en, /1 game\(s\) followed\.$/);
  handler.market[gid(220)].deals = [deal('GOG', 4.49, { currency: 'USD', regular: 19.99 })];
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  const events = drops(ctx.gladys);
  assert.equal(events.length, 1);
  assert.equal((events[0].data ?? events[0]).previous_price, 5.49);
  assert.equal((events[0].data ?? events[0]).currency, 'USD');
});

test('refusal: 403 with the API envelope twice; nothing more, survives a restart', async () => {
  const fs = memoryFs();
  const clock = testClock();
  const ctx = await setup({ fs, clock, handler: () => apiError(403) });
  await run(ctx.clock, 15_000);
  assert.equal(fake.calls.length, 2, 'tried once more, then stopped');
  assert.match((await status(ctx.gladys)).message.en, /refused this API key twice/);
  await run(ctx.clock, 25 * HOUR, 10 * MIN);
  assert.equal(fake.calls.length, 2);
  await ctx.app.stop();
  apps.splice(0);
  const again = await setup({ fs, clock, handler: () => apiError(403) });
  await run(again.clock, 7 * HOUR, 10 * MIN);
  assert.equal(fake.calls.length, 0, 'the marks of /data hold the same key back');
  // A new key is tried at once.
  again.state.handler = fakeItad();
  await again.app.start({ ...CONFIG, api_key: KEY_2 });
  await run(again.clock, 15_000);
  assert.ok(fake.calls.length > 0);
  assert.equal(fake.calls.at(-1).init.headers['ITAD-API-Key'], KEY_2);
  assert.equal(fs.state().refused, null);
});

test('a new key whose marks coincide with the refused one is still tried (fixed salt)', async () => {
  const salt = 'ab'.repeat(16);
  const refusedId = normalizeConfig({ ...CONFIG, api_key: KEY }).value.keyId;
  const target = refusalMarks(salt, refusedId);
  let twin;
  for (let i = 0; i < 2_000_000 && !twin; i += 1) {
    const key = makeKey(`t${i.toString(16)}`);
    const id = createHash('sha256').update(key).digest('hex');
    const marks = refusalMarks(salt, id);
    if (id !== refusedId && marks.a === target.a && marks.b === target.b) twin = key;
  }
  assert.ok(twin, 'a coinciding key within the bound');
  const ctx = await setup({
    initial: { salt, calls: { buckets: [] } },
    handler: () => apiError(403),
  });
  await run(ctx.clock, 15_000);
  assert.equal(fake.calls.length, 2);
  ctx.state.handler = fakeItad();
  await ctx.app.start({ ...CONFIG, api_key: twin });
  await run(ctx.clock, 15_000);
  assert.ok(fake.calls.length > 2, 'the full hash in memory decides while running');
});

test('a 403 without the API envelope (a proxy page) or a 401 once is never a refusal', async () => {
  const html = {
    status: 403,
    body: '<html>blocked</html>',
    headers: { 'content-type': 'text/html' },
  };
  const ctx = await setup({ handler: () => html });
  await run(ctx.clock, 15_000);
  assert.equal(fake.calls.length, 1);
  assert.equal(ctx.app.state.refused, null);
  assert.match((await status(ctx.gladys)).message.en, /HTTP 403/);
  // The pause ends, a 401 then a success: still no refusal.
  let n = 0;
  const ok = fakeItad();
  ctx.state.handler = (call) => (n++ === 0 ? apiError(401) : ok(call));
  await run(ctx.clock, 3 * MIN, 1000);
  assert.equal(ctx.app.state.refused, null);
  assert.ok(paths().includes('/games/prices/v3'));
});

test('429: Retry-After kept across a restart, no call during the pause', async () => {
  const fs = memoryFs();
  const clock = testClock();
  const ctx = await setup({
    fs,
    clock,
    handler: () =>
      json(
        { status_code: 429, reason_phrase: 'Too Many' },
        { status: 429, headers: { 'retry-after': '1800' } },
      ),
  });
  await run(clock, 15_000);
  assert.equal(fake.calls.length, 1);
  assert.match((await status(ctx.gladys)).message.en, /HTTP 429\): next request in 30 min/);
  await ctx.app.stop();
  apps.splice(0);
  await setup({ fs, clock }); // a new fake fetch: calls from 0
  await run(clock, 25 * MIN, MIN);
  assert.equal(fake.calls.length, 0, 'the pause runs on after a restart');
  await run(clock, 10 * MIN, MIN);
  assert.ok(fake.calls.length > 0);
});

test('5xx and network errors: growing pause, never a storm', async () => {
  const ctx = await setup({ handler: () => json('oops', { status: 503 }) });
  await run(ctx.clock, 2 * HOUR, 10_000);
  // 60 s, 120 s, 240 s, 480 s, 960 s, 1920 s, 3600 s...: few calls in 2 hours.
  assert.ok(fake.calls.length >= 5 && fake.calls.length <= 9, `${fake.calls.length} calls`);
  const gaps = fake.calls.slice(1).map((c, i) => c.at - fake.calls[i].at);
  for (let i = 1; i < gaps.length; i += 1) assert.ok(gaps[i] >= gaps[i - 1] * 0.99, `${gaps}`);
  ctx.state.handler = () => {
    throw new TypeError('fetch failed');
  };
  const before = fake.calls.length;
  await run(ctx.clock, 2 * HOUR, 10_000);
  assert.ok(fake.calls.length - before <= 3);
  assert.equal(ctx.app.state.refused, null);
});

test('an answer too large or unreadable: pause, never a refusal, nothing published', async () => {
  const handler = fakeItad();
  const ctx = await setup({
    handler: (call) =>
      call.url.pathname === '/games/prices/v3'
        ? { status: 200, body: 'x'.repeat(4_000_100), headers: {} }
        : handler(call),
    devices: created([gid(220)]),
  });
  await run(ctx.clock, 15_000);
  assert.match((await status(ctx.gladys)).message.en, /answer too large/);
  assert.equal(ctx.gladys.fake.states.length, 0);
  ctx.state.handler = (call) =>
    call.url.pathname === '/games/prices/v3' ? json({ not: 'a list' }) : handler(call);
  await run(ctx.clock, 2 * MIN, 1000);
  assert.match((await status(ctx.gladys)).message.en, /unexpected prices answer/);
  assert.equal(ctx.app.state.refused, null);
});

test('an entry not found: the others go on, asked again after 24 h', async () => {
  const ctx = await setup({ config: { ...CONFIG, games: 'Unknown thing; 220' } });
  await run(ctx.clock, 15_000);
  assert.deepEqual(paths(), ['/games/lookup/v1', '/games/lookup/v1', '/games/prices/v3']);
  assert.match((await status(ctx.gladys)).message.en, /1 game\(s\) followed\. Not found: 1/);
  await run(ctx.clock, 18 * HOUR, 10 * MIN);
  assert.equal(paths().filter((p) => p === '/games/lookup/v1').length, 2);
  // Asked again by the first cycle after the 24 hours (the one of 30 h).
  await run(ctx.clock, 13 * HOUR, 10 * MIN);
  assert.equal(paths().filter((p) => p === '/games/lookup/v1').length, 3);
});

test('/data unreadable: no call, read again; slow: no call either', async () => {
  const fs = memoryFs();
  fs.broken = true;
  const ctx = await setup({ fs });
  await run(ctx.clock, 35_000);
  assert.equal(fake.calls.length, 0);
  assert.ok(fs.reads >= 3);
  assert.match((await status(ctx.gladys)).message.en, /unreadable/);
  fs.broken = false;
  await run(ctx.clock, 20_000);
  assert.ok(fake.calls.length >= 4, 'reads again, then the cycle runs');

  const slow = memoryFs();
  slow.slow = true;
  const other = await setup({ fs: slow, autoStart: false });
  await drive(other.clock, other.app.onConnected());
  await run(other.clock, 30_000);
  assert.equal(fake.calls.length, 0);
  assert.match((await status(other.gladys)).message.en, /unreadable/);
});

test('/data cannot be written: no call before a write succeeded in this process', async () => {
  const fs = memoryFs();
  fs.failWrites = true;
  const ctx = await setup({ fs });
  await run(ctx.clock, 10 * MIN, 1000);
  assert.equal(fake.calls.length, 0);
  assert.match((await status(ctx.gladys)).message.en, /cannot be written/);
});

test('an unreadable count in /data leaves a reserve of 2 calls, never zero', async () => {
  const ctx = await setup({ initial: { salt: 'cd'.repeat(16), calls: 'broken' } });
  ctx.fs.failWrites = false;
  await run(ctx.clock, 30_000);
  assert.equal(fake.calls.length, 2, 'the reserve only');
  assert.match((await status(ctx.gladys)).message.en, /Call limit/);
});

test('the call limit: the 120th call of the hour leaves, never the 121st', async () => {
  // 50 titles that are never found: 50 lookups in one cycle without a limit.
  const games = Array.from({ length: 50 }, (_, i) => `Nope ${i}`).join(';');
  const ctx = await setup({ config: { ...CONFIG, games } });
  const now = ctx.clock.monotonic();
  // 120 written in full (the documented limit), never read from the code.
  for (let i = 0; i < 119; i += 1) ctx.app.state.budget.add(now);
  await run(ctx.clock, 30 * MIN, 10_000);
  assert.equal(fake.calls.length, 1, 'only the 120th');
  assert.match((await status(ctx.gladys)).message.en, /Call limit/);
});

test('429: Retry-After held within 6 h at most and 60 s at least', async () => {
  let asked = '99999';
  const ctx = await setup({
    handler: () =>
      json(
        { status_code: 429, reason_phrase: 'Too Many' },
        { status: 429, headers: { 'retry-after': asked } },
      ),
  });
  await run(ctx.clock, 15_000);
  assert.equal(fake.calls.length, 1);
  const left = ctx.app.pause.untilMono - ctx.clock.monotonic();
  assert.ok(left > 6 * HOUR - MIN && left <= 6 * HOUR, `${left} ms`);
  asked = '1';
  await run(ctx.clock, 6 * HOUR - 2 * MIN, MIN);
  assert.equal(fake.calls.length, 1, 'nothing during the 6 h');
  for (let i = 0; i < 600 && fake.calls.length < 2; i += 1) await ctx.clock.advance(1000);
  assert.equal(fake.calls.length, 2);
  const short = ctx.app.pause.untilMono - ctx.clock.monotonic();
  assert.ok(short > 55_000 && short <= 60_000, `${short} ms`);
});

test('stop() with a /data write that never ends returns within 1 s', async () => {
  const ctx = await setup();
  await run(ctx.clock, 15_000);
  ctx.fs.hold = () => new Promise(() => {});
  ctx.app.persist();
  let done = false;
  const stopped = ctx.app.stop().then(() => {
    done = true;
  });
  await run(ctx.clock, 1100);
  await ctx.clock.settle();
  assert.ok(done, 'stop() hung on /data');
  await stopped;
});

test('getConfig failing in connected: retried, then the integration resumes', async () => {
  const ctx = await setup({ autoStart: false });
  const getConfig = ctx.gladys.getConfig.bind(ctx.gladys);
  let fails = 1;
  ctx.gladys.getConfig = async () => {
    if (fails-- > 0) throw new Error('host down');
    return getConfig();
  };
  await ctx.app.onConnected();
  assert.match(
    (await status(ctx.gladys)).message.en,
    /could not be read from Gladys: new try in 5 s/,
  );
  await run(ctx.clock, 20_000);
  assert.ok(paths().includes('/games/prices/v3'));
});

test('device created: its fresh prices are published, stale ones are not', async () => {
  const ctx = await setup();
  await run(ctx.clock, 15_000);
  const [device] = created([gid(220)]);
  await ctx.gladys.fake.deviceCreated(device);
  await ctx.clock.settle();
  assert.equal(ctx.gladys.fake.lastState(feature(gid(220), FEATURES.BEST)), 7.49);
  await run(ctx.clock, 3 * HOUR, 10 * MIN);
  const [other] = created([gid(2)]);
  const count = ctx.gladys.fake.states.length;
  await ctx.gladys.fake.deviceCreated(other);
  await ctx.clock.settle();
  assert.equal(ctx.gladys.fake.states.length, count, 'prices older than 2 h: not published');
});

test('the test button: one lookup, spaced 30 s, lifts a refusal', async () => {
  const ctx = await setup({ handler: () => apiError(403) });
  await run(ctx.clock, 15_000);
  assert.equal(fake.calls.length, 2);
  ctx.state.handler = fakeItad();
  const ack = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST, {}));
  assert.equal(ack.success, true);
  assert.match(ack.data.en ?? JSON.stringify(ack.data), /accepted the API key/);
  assert.equal(fake.calls.at(-1).url.searchParams.get('appid'), '220');
  assert.equal(ctx.app.state.refused, null);
  const again = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST, {}));
  assert.match(JSON.stringify(again.data), /less than 30 s ago/);
  await run(ctx.clock, 15_000);
  assert.ok(paths().includes('/games/prices/v3'), 'the cycles start again');
});

test('stop: nothing leaves after it, no timer left', async () => {
  const ctx = await setup();
  await run(ctx.clock, 6_000); // first lookup sent, the next one waits for the spacing
  const sent = fake.calls.length;
  const writes = ctx.fs.writeStarts;
  const count = ctx.app.state.budget.count(ctx.clock.monotonic());
  const done = ctx.app.stop();
  await run(ctx.clock, 3_000);
  await done;
  assert.equal(ctx.app.state.budget.count(ctx.clock.monotonic()), count);
  await run(ctx.clock, 7 * HOUR, 10 * MIN);
  assert.equal(fake.calls.length, sent);
  assert.equal(ctx.fs.writeStarts, writes, 'nothing counted nor written after stop()');
  assert.equal(ctx.clock.pending.size, 0);
});

test('scan: the games from /data, no call', async () => {
  const ctx = await setup();
  await run(ctx.clock, 15_000);
  const before = fake.calls.length;
  await ctx.gladys.fake.scanRequest();
  assert.equal(fake.calls.length, before);
  assert.equal(ctx.gladys.fake.discoveredDevices.length, 3);
});

test('a price drop in another currency is never compared', async () => {
  const handler = fakeItad();
  const ctx = await setup({ handler });
  await run(ctx.clock, 15_000);
  handler.market[gid(220)] = {
    deals: [deal('Steam', 1.0, { currency: 'USD', regular: 9 })],
    low: price(1, 'USD'),
  };
  await run(ctx.clock, 6 * HOUR + MIN, MIN);
  assert.equal(drops(ctx.gladys).length, 0);
});

test('after a restart, a new key with only one mark in common is tried', async () => {
  const salt = 'ef'.repeat(16);
  const refusedId = normalizeConfig({ ...CONFIG, api_key: KEY }).value.keyId;
  const target = refusalMarks(salt, refusedId);
  let half;
  for (let i = 0; i < 100_000 && !half; i += 1) {
    const key = makeKey(`h${i.toString(16)}`);
    const marks = refusalMarks(salt, createHash('sha256').update(key).digest('hex'));
    if (marks.a === target.a && marks.b !== target.b) half = key;
  }
  assert.ok(half, 'a key within the bound');
  const fs = memoryFs({ salt, calls: { buckets: [] }, refused: target });
  const ctx = await setup({ fs, config: { ...CONFIG, api_key: half } });
  await run(ctx.clock, 15_000);
  assert.ok(fake.calls.length > 0, 'both marks must match to hold a key back');
  const held = await setup({ fs: memoryFs({ salt, calls: { buckets: [] }, refused: target }) });
  await run(held.clock, 15_000);
  assert.equal(fake.calls.length, 0, 'the refused key itself stays held back');
});

test('a failed cycle without a pause tries again in one minute, not at once', async () => {
  const ctx = await setup();
  // The count cannot be written: the cycle fails before any call.
  ctx.fs.failWrites = true;
  ctx.app.written = false;
  await run(ctx.clock, 15_000);
  const starts = ctx.fs.writeStarts;
  await run(ctx.clock, 50_000, 1000);
  assert.ok(ctx.fs.writeStarts - starts <= 2, `${ctx.fs.writeStarts - starts} tries`);
  // A pause of 30 min holds the retries back.
  ctx.fs.failWrites = false;
  ctx.app.setPause('429', 30 * MIN, 'HTTP 429');
  let cycles = 0;
  const runCycle = ctx.app.runCycle.bind(ctx.app);
  ctx.app.runCycle = () => {
    cycles += 1;
    return runCycle();
  };
  await run(ctx.clock, 25 * MIN, 1000);
  assert.equal(fake.calls.length, 0);
  assert.ok(cycles <= 1, `${cycles} cycles during the pause`);
});
