// -----------------------------------------------------------------------------
// The pure parts: configuration, answers of the API, devices and states,
// budget, /data store.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { Budget } from '../src/budget.js';
import { DEFAULTS, normalizeConfig, parseEntry, parseGames } from '../src/config.js';
import { BUDGET_WINDOW, MAX_GAMES } from '../src/constants.js';
import { dealText, gameDevice, gameStates } from '../src/devices.js';
import {
  AnswerError,
  isApiError,
  lookupUrl,
  parseLookup,
  parsePrices,
  pricesUrl,
  retryAfterMs,
} from '../src/itad.js';
import { Store, UnreadableStateError } from '../src/store.js';
import { KEY, deal, gid, price } from './helpers/fixtures.js';

test('entries: Steam ids, Steam addresses, titles; unreadable ones refused', () => {
  assert.deepEqual(parseEntry('220'), { appid: 220 });
  assert.deepEqual(parseEntry(' app/220 '), { appid: 220 });
  assert.deepEqual(parseEntry('https://store.steampowered.com/app/1145360/Hades/'), {
    appid: 1145360,
  });
  assert.deepEqual(parseEntry('  Warhammer   40,000: Boltgun '), {
    title: 'Warhammer 40,000: Boltgun',
  });
  assert.equal(parseEntry('0'), undefined);
  assert.equal(parseEntry('   '), undefined);
  assert.equal(parseEntry('x'.repeat(121)), undefined);
  assert.equal(parseEntry('bad\u0007title'), undefined);
});

test('the list: ";" or line breaks, duplicates dropped, at most 50', () => {
  const games = parseGames('220;app/220; Hades\nhades\r\nCeleste;;');
  assert.deepEqual(
    games.map((g) => g.key),
    ['appid:220', 'title:hades', 'title:celeste'],
  );
  assert.deepEqual(parseGames(undefined), []);
  assert.equal(parseGames(12), undefined);
  const many = Array.from({ length: MAX_GAMES + 1 }, (_, i) => `Game ${i}`).join(';');
  assert.equal(parseGames(many), undefined);
});

test('the configuration: fields named on error, defaults, never the key', () => {
  const ok = normalizeConfig({ api_key: ` ${KEY} `, games: '220' });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.apiKey, KEY);
  assert.equal(ok.value.country, DEFAULTS.country);
  assert.equal(ok.value.refreshMs, DEFAULTS.refresh_minutes * 60_000);
  assert.equal(normalizeConfig({ api_key: KEY, country: 'us' }).value.country, 'US');
  const bad = normalizeConfig({
    api_key: 'short',
    games: 'a\u0001b',
    country: 'FRA',
    refresh_minutes: 30,
  });
  assert.deepEqual(bad.errors, ['api_key', 'games', 'country', 'refresh_minutes']);
  assert.equal(bad.value, null);
  assert.ok(!JSON.stringify(bad).includes('short'));
  assert.equal(normalizeConfig({}).configured, false);
  assert.equal(normalizeConfig({ api_key: KEY, refresh_minutes: '90.5' }).value, null);
});

test('URLs: the key never in them, title encoded', () => {
  assert.equal(
    lookupUrl({ appid: 220 }),
    'https://api.isthereanydeal.com/games/lookup/v1?appid=220',
  );
  assert.equal(
    lookupUrl({ title: 'A & B' }),
    'https://api.isthereanydeal.com/games/lookup/v1?title=A+%26+B',
  );
  assert.equal(pricesUrl('FR'), 'https://api.isthereanydeal.com/games/prices/v3?country=FR');
});

test('lookup answers: found, not found, anything else unreadable', () => {
  assert.deepEqual(parseLookup('{"found":false}'), { found: false });
  assert.deepEqual(
    parseLookup(
      JSON.stringify({ found: true, game: { id: gid(5).toUpperCase(), title: ' A\nB ' } }),
    ),
    { found: true, id: gid(5), title: 'A B' },
  );
  for (const text of ['<html>', '[]', '{"found":true,"game":{"id":"x","title":"t"}}', '{}']) {
    assert.throws(() => parseLookup(text), AnswerError, text);
  }
});

test('prices: the cheapest readable deal, one currency, the low in it; unknown stays unknown', () => {
  const body = [
    {
      id: gid(1),
      historyLow: { all: price(1.5), y1: null, m3: null },
      deals: [
        deal('Steam', 9.99),
        deal('Weird', -1),
        { shop: { name: 'Broken' }, price: { amount: 1, amountInt: 1.5, currency: 'EUR' } },
        deal('Dollar', 0.5, { currency: 'USD', regular: 5 }),
        deal('GOG', 7.49),
      ],
    },
    { id: gid(2), historyLow: { all: null }, deals: [] },
    { id: gid(3), historyLow: {}, deals: [deal('X', 1)] }, // not asked
    { id: gid(1), deals: [deal('Dup', 0.01)] }, // a second entry is ignored
  ];
  const result = parsePrices(JSON.stringify(body), [gid(1), gid(2), gid(4)]);
  assert.equal(result.get(gid(1)).best.shop, 'GOG');
  assert.equal(result.get(gid(1)).best.price.amount, 7.49);
  assert.equal(result.get(gid(1)).low.amount, 1.5);
  assert.deepEqual(result.get(gid(1)).shops, ['Steam', 'GOG']);
  assert.deepEqual(result.get(gid(2)), { best: null, low: null, shops: [] });
  assert.ok(!result.has(gid(3)) && !result.has(gid(4)));
  assert.throws(() => parsePrices('{"a":1}', [gid(1)]), AnswerError);
  assert.throws(() => parsePrices('nope', [gid(1)]), AnswerError);
  // A low in another currency is not the low.
  const other = parsePrices(
    JSON.stringify([{ id: gid(1), historyLow: { all: price(1, 'USD') }, deals: [deal('S', 2)] }]),
    [gid(1)],
  );
  assert.equal(other.get(gid(1)).low, null);
});

test('the error envelope, Retry-After from the server Date', () => {
  assert.equal(isApiError('{"status_code":403,"reason_phrase":"Invalid api key"}', 403), true);
  assert.equal(isApiError('{"status_code":401,"reason_phrase":"x"}', 403), false);
  assert.equal(isApiError('<html>403</html>', 403), false);
  assert.equal(retryAfterMs('120'), 120_000);
  assert.equal(
    retryAfterMs('Wed, 11 Nov 2026 10:10:00 GMT', 'Wed, 11 Nov 2026 10:00:00 GMT'),
    600_000,
  );
  assert.equal(retryAfterMs('Wed, 11 Nov 2026 10:10:00 GMT', undefined), undefined);
  assert.equal(retryAfterMs('soon'), undefined);
});

test('devices: currency units, unknown currency named; states never 0 for unknown', () => {
  const gladys = createFakeGladys({ selector: 'itad' });
  const eur = gameDevice(gladys, { id: gid(1), title: 'G' }, 'EUR');
  assert.equal(eur.external_id, `ext:itad:game:${gid(1)}`);
  assert.deepEqual(
    eur.features.map((f) => [f.category, f.type, f.unit ?? null]),
    [
      ['currency', 'decimal', 'euro'],
      ['currency', 'decimal', 'euro'],
      ['currency', 'decimal', 'euro'],
      ['text', 'text', null],
    ],
  );
  const cad = gameDevice(gladys, { id: gid(1), title: 'G' }, 'CAD');
  assert.equal(cad.features[0].unit, undefined);
  assert.equal(cad.features[0].name, 'Best price (CAD)');
  assert.equal(
    gameDevice(gladys, { id: gid(1), title: 'G' }, 'GBP').features[0].unit,
    'pound-sterling',
  );
  for (const device of [eur, cad]) {
    for (const f of device.features) {
      assert.ok(!('supported_options' in f));
      assert.equal(typeof f.read_only, 'boolean');
      assert.equal(typeof f.has_feedback, 'boolean');
      assert.ok(Number.isFinite(f.min) && Number.isFinite(f.max));
    }
  }
  assert.deepEqual(gameStates(gladys, gid(1), { best: null, low: null }), []);
  const best = { price: price(0), regular: null, cut: null, shop: null, url: null };
  const states = gameStates(gladys, gid(1), { best, low: null });
  assert.deepEqual(
    states.map((s) => s.state ?? s.text),
    [0, '0 EUR'],
    'a free game is a real 0, an unknown regular price is left out',
  );
  assert.equal(
    dealText({ ...best, price: price(4.99), shop: 'GOG', cut: 75 }),
    'GOG · 4.99 EUR · -75%',
  );
});

test('budget: a bucket counts for one window plus one bucket, never less', () => {
  const b = new Budget();
  const t0 = 1_000_000;
  for (let i = 0; i < 120; i += 1) b.add(t0);
  assert.equal(b.allows(t0 + 60.5 * 60_000, 120), false, 'the 121st call at 60 min 30 s');
  assert.equal(b.count(t0 + 60.5 * 60_000), 120);
  assert.equal(b.allows(t0 + 61 * 60_000 + 1, 120), true);
});

test('budget: unreadable count = reserve of 2; a future bucket counts from now', () => {
  const wall = Date.parse('2026-11-11T10:00:00Z');
  const b = Budget.from('broken', 1000, wall);
  assert.equal(b.allows(1000, 120), true);
  b.add(1000);
  b.add(1001);
  assert.equal(b.allows(1002, 120), false);
  const future = Budget.from(
    { buckets: [{ startWall: wall + 10 * BUDGET_WINDOW, n: 5 }] },
    0,
    wall,
  );
  assert.equal(future.count(0), 5);
  assert.equal(future.count(BUDGET_WINDOW - 1), 5);
});

test('store: missing = null; EACCES, EIO, EISDIR, cut JSON, > 1 MB = unreadable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'itad-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await new Store({ dir }).read(), null);
  await writeFile(join(dir, 'state.json'), '{"salt":"x"');
  await assert.rejects(new Store({ dir }).read(), UnreadableStateError);
  await writeFile(join(dir, 'state.json'), `{"a":"${'x'.repeat(1_000_001)}"}`);
  await assert.rejects(new Store({ dir }).read(), UnreadableStateError);
  const sub = join(dir, 'sub');
  await mkdir(join(sub, 'state.json'), { recursive: true });
  await assert.rejects(new Store({ dir: sub }).read(), /EISDIR/);
  for (const code of ['EACCES', 'EIO']) {
    const fs = {
      stat: async () => ({ size: 10, isDirectory: () => false }),
      readFile: async () => {
        throw Object.assign(new Error(code), { code });
      },
    };
    await assert.rejects(new Store({ dir, fs }).read(), new RegExp(code));
  }
  const store = new Store({ dir });
  await store.save({ ok: 1 });
  assert.deepEqual(await store.read(), { ok: 1 });
});
