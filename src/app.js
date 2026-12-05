// -----------------------------------------------------------------------------
// IsThereAnyDealApp: follows the prices of the games of the user's list.
// Once per refresh interval: the entries not yet known are looked up (once,
// kept in /data), then one prices call for every game; the states of the
// created devices are published, and a "price drop" scene event fires when
// the best price of a game went below the last one seen (after that new
// price is written to /data). One call at a time, never two within 1.1 s,
// under a limit of calls per rolling hour. Pauses after 429/5xx, stops after
// the key is refused twice in a row, and keeps all of it in /data.
//
// Clocks: `monotonic` decides (intervals, pauses, budget, spacing, holds);
// `now` (wall) only dates /data and the restarts.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { logger as sdkLogger } from '@gladysassistant/integration-sdk';
import { Budget, RESERVE } from './budget.js';
import {
  BUCKET,
  BUDGET_WINDOW,
  CALL_GAP,
  CALL_LIMIT,
  CONFIG_RETRY_MAX,
  CONFIG_RETRY_MIN,
  FEATURES,
  FIRST_DELAY,
  FRESH,
  HTTP_TIMEOUT,
  MAX_GAMES,
  NOT_FOUND_HOLD,
  PAUSE_429_BASE,
  PAUSE_MAX_429,
  PAUSE_MAX_ERROR,
  PAUSE_MIN,
  SAVE_WAIT,
  STATE_READ_TIMEOUT,
  STATE_RETRY,
  STATE_WAIT,
  STOP_WAIT,
  TEST_APPID,
  TEST_BUDGET,
  TEST_SPACING,
  TRIGGERS,
} from './constants.js';
import { normalizeConfig } from './config.js';
import { CURRENCY_UNITS, gameDevice, gameIds, gameStates } from './devices.js';
import { NetworkError, request } from './http.js';
import { T, en } from './i18n.js';
import {
  AnswerError,
  cleanText,
  isApiError,
  lookupUrl,
  parseLookup,
  parsePrices,
  pricesUrl,
  readPrice,
  retryAfterMs,
} from './itad.js';
import { Store } from './store.js';

/**
 * An error whose text exists in English and French. `global`: nothing else
 * may leave now (pause, refusal, budget, stopping); otherwise only this entry
 * failed.
 */
export class TextError extends Error {
  constructor(text, { global = true, kind = 'error' } = {}) {
    super(en(text));
    this.name = 'TextError';
    this.text = text;
    this.global = global;
    this.kind = kind;
  }
}

const MARK = /^[0-9a-f]{2}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex');
// A background cycle gives each call this long (the lane waits included).
const CYCLE_CALL_BUDGET = 60_000;
const MIN_CALL_TIME = 1_500;
// The shop of the reference price missing from this many answers in a row:
// the reference follows the higher best price (a single gap never does).
const REF_MISSING_MAX = 2;

/**
 * The marks of a refused key kept in /data: two bytes of salted hashes with
 * different labels. A new key matches both by chance once in 65,536 (only
 * after a restart: while running, the full hash in memory decides).
 */
export const refusalMarks = (salt, keyId) => ({
  a: sha(salt, 'refused-a', keyId).slice(0, 2),
  b: sha(salt, 'refused-b', keyId).slice(0, 2),
});

/** The reference of the drops read back from /data `{ price, shop }`, or null. */
function readRef(raw) {
  const price = readPrice(raw?.price);
  return price ? { price, shop: cleanText(raw.shop, 60) } : null;
}

/** A best deal read back from /data, or null. */
function readBest(raw) {
  const price = readPrice(raw?.price);
  if (!price) return null;
  const regular = readPrice(raw.regular);
  return {
    price,
    regular: regular && regular.currency === price.currency ? regular : null,
    cut: Number.isInteger(raw.cut) && raw.cut >= 0 && raw.cut <= 100 ? raw.cut : null,
    shop: cleanText(raw.shop, 60),
    url: typeof raw.url === 'string' && /^https:\/\/[^\s]{1,500}$/.test(raw.url) ? raw.url : null,
  };
}

export class IsThereAnyDealApp {
  constructor({
    gladys,
    logger = sdkLogger,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = new Store(),
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.closed = false;
    this.gen = 0; // configuration generation
    this.connGen = 0; // connection generation (getConfig retries)
    this.config = normalizeConfig({});
    this.state = null; // null while /data is not read
    this.rawRead = null; // the pending read of /data (one at a time)
    this.stateWaiters = [];
    this.stateTimer = null;
    this.stateBroken = false;
    this.configTimer = null;
    this.configDelay = CONFIG_RETRY_MIN;
    this.cycleTimer = null;
    this.cycling = null; // the running cycle
    this.pause = null;
    this.backoff = 0;
    this.lane = Promise.resolve(); // one call at a time
    this.lastSent = -Infinity;
    this.sleepers = new Set();
    this.lastTest = -Infinity;
    this.lastStatus = null;
    this.saveFailed = false;
    this.saveSeq = 0;
    this.written = false; // a write of /data succeeded in this process
    this.writeReserve = null; // { untilMono, calls, seq } while /data cannot be written
    this.stopping = null;
    this.everAnswered = false;
    this.refusedId = null; // full hash of the key refused in THIS process
    this.lastSignature = null;
  }

  // --- lifecycle ---------------------------------------------------------------

  /** Gladys (re)connected: read the configuration, retried without end. */
  async onConnected() {
    this.cancelConfigRetry();
    const gen = ++this.connGen;
    let config;
    try {
      config = await this.gladys.getConfig();
    } catch (err) {
      if (gen !== this.connGen || this.closed) return;
      const delay = this.configDelay;
      this.configDelay = Math.min(delay * 2, CONFIG_RETRY_MAX);
      this.logger.warn(`getConfig failed (${err?.message}): new try in ${delay / 1000} s`);
      this.lastStatus = null;
      this.setStatus(false, T.configUnread(delay));
      this.configTimer = this.timers.setTimeout(() => {
        this.configTimer = null;
        this.onConnected();
      }, delay);
      return;
    }
    if (gen !== this.connGen || this.closed) return;
    this.configDelay = CONFIG_RETRY_MIN;
    // The states remembered by the SDK may be lost by Gladys: published again
    // by the next cycle (never stale values now).
    this.gladys.forgetPublishedStates?.();
    await this.start(config);
  }

  onDisconnected() {
    this.connGen += 1;
    this.cancelConfigRetry();
  }

  cancelConfigRetry() {
    if (this.configTimer) this.timers.clearTimeout(this.configTimer);
    this.configTimer = null;
  }

  /** (Re)start with a configuration. Pauses, refusals, budget and prices stay. */
  async start(config) {
    if (this.closed) return;
    const gen = ++this.gen;
    this.config = normalizeConfig(config);
    this.lastStatus = null;
    this.cancelCycle();
    this.loadState();
    await this.waitState(STATE_WAIT);
    if (gen !== this.gen || this.closed) return;
    const cfg = this.config;
    // A key changed while running is always tried: the refusal of the old one
    // never holds the new one back, whatever the marks of /data say.
    let lifted = false;
    if (this.state?.refused && cfg.value && !this.isRefused(cfg)) {
      this.state.refused = null;
      this.refusedId = null;
      lifted = true;
      this.persist();
    }
    this.publishStatus();
    if (this.state) {
      await this.publishDiscovery();
      if (gen !== this.gen || this.closed) return;
    }
    // A new key after a refusal is tried soon (the old one read nothing).
    this.scheduleFromState({ soon: lifted });
  }

  /** Stop: nothing leaves after it; waits for /data at most STOP_WAIT (never hangs). */
  stop() {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  async shutdown() {
    this.closed = true;
    this.gen += 1;
    this.connGen += 1;
    this.cancelConfigRetry();
    this.cancelCycle();
    if (this.stateTimer) this.timers.clearTimeout(this.stateTimer);
    this.stateTimer = null;
    for (const resolve of this.stateWaiters.splice(0)) resolve();
    // A wait for the spacing ends now: nothing leaves after stop().
    for (const wake of [...this.sleepers]) wake();
    let timer;
    await Promise.race([
      this.store.flush(),
      new Promise((resolve) => {
        timer = this.timers.setTimeout(resolve, STOP_WAIT);
      }),
    ]);
    this.timers.clearTimeout(timer);
  }

  // --- /data -------------------------------------------------------------------

  /** Start a read of /data unless one is pending or the state is known. */
  loadState() {
    if (this.state || this.rawRead || this.closed) return;
    const read = this.store.read();
    this.rawRead = read;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('timeout'), STATE_READ_TIMEOUT);
    });
    const settle = read.then(
      (raw) => ({ raw }),
      (err) => ({ err }),
    );
    settle.then(() => {
      if (this.rawRead === read) this.rawRead = null;
    });
    Promise.race([settle, timeout]).then((outcome) => {
      this.timers.clearTimeout(timer);
      if (this.closed || this.state) return;
      if (outcome !== 'timeout' && !outcome.err) {
        this.applyState(outcome.raw);
        this.stateBroken = false;
        for (const resolve of this.stateWaiters.splice(0)) resolve();
        // Read late (after a failure): the status and the cycle follow now.
        if (this.config.value) {
          this.publishStatus();
          if (!this.cycleTimer && !this.cycling) this.scheduleFromState();
        }
        return;
      }
      this.logger.warn(
        `/data/state.json not read (${outcome === 'timeout' ? 'slow' : outcome.err.message}): again in 10 s`,
      );
      this.stateBroken = true;
      this.setStatus(false, T.stateUnreadable);
      for (const resolve of this.stateWaiters.splice(0)) resolve();
      if (!this.stateTimer) {
        this.stateTimer = this.timers.setTimeout(() => {
          this.stateTimer = null;
          if (this.rawRead) {
            // The previous read still hangs: never two at a time.
            settle.then(() => this.loadState());
          } else {
            this.loadState();
          }
        }, STATE_RETRY);
      }
    });
  }

  /** Resolves when the state is known or after `ms` (bounded, never hangs). */
  waitState(ms) {
    if (this.state || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(done, ms);
      const waiters = this.stateWaiters;
      function done() {
        const i = waiters.indexOf(done);
        if (i >= 0) waiters.splice(i, 1);
        resolve();
      }
      waiters.push(() => {
        this.timers.clearTimeout(timer);
        done();
      });
    });
  }

  /** `raw`: the object of /data, or null when there is no file yet. */
  applyState(raw) {
    const wall = this.now();
    const mono = this.monotonic();
    // Only a missing file is a new /data: a `{}` or a file without a readable
    // count never resets the count (reserve of 2 calls).
    const fresh = raw === null;
    raw ??= {};
    const saltOk = typeof raw.salt === 'string' && HEX32.test(raw.salt);
    const marks = raw.refused;
    const state = {
      salt: saltOk ? raw.salt : randomBytes(16).toString('hex'),
      refused:
        marks && MARK.test(marks.a ?? '') && MARK.test(marks.b ?? '')
          ? { a: marks.a, b: marks.b }
          : null,
      budget: Budget.from(fresh ? undefined : (raw.calls ?? false), mono, wall),
      // The wall time of the last cycle started (never in the future).
      lastCycleWall:
        Number.isFinite(raw.lastCycleWall) && raw.lastCycleWall > 0
          ? Math.min(raw.lastCycleWall, wall)
          : null,
      lastOkWall:
        Number.isFinite(raw.lastOkWall) && raw.lastOkWall > 0
          ? Math.min(raw.lastOkWall, wall)
          : null,
      signature: typeof raw.signature === 'string' ? raw.signature.slice(0, 64) : null,
      country:
        typeof raw.country === 'string' && /^[A-Z]{2}$/.test(raw.country) ? raw.country : null,
      lookups: new Map(), // entry hash -> { id, title } | { notFoundUntilMono, notFoundUntilWall }
      games: new Map(), // game id -> { title, best, low, fetchedWall, fetchedMono }
    };
    // A pause runs on after a restart, from its wall-clock end; an end
    // further than the longest pause is invalid (clock jump, edited file).
    const p = raw.pause;
    if (p && Number.isFinite(p.untilWall) && ['429', 'error'].includes(p.kind)) {
      const left = p.untilWall - wall;
      const max = p.kind === '429' ? PAUSE_MAX_429 : PAUSE_MAX_ERROR;
      if (left > 0 && left <= max) {
        this.pause = {
          kind: p.kind,
          reason: typeof p.reason === 'string' ? p.reason.slice(0, 40) : 'error',
          untilMono: mono + left,
          untilWall: p.untilWall,
        };
        this.backoff = Number.isFinite(p.step) ? Math.min(Math.max(0, p.step), max) : 0;
      }
    }
    for (const item of Array.isArray(raw.lookups) ? raw.lookups.slice(0, MAX_GAMES * 2) : []) {
      if (typeof item?.key !== 'string' || !HEX32.test(item.key)) continue;
      const title = cleanText(item.title, 100);
      if (typeof item.id === 'string' && UUID.test(item.id) && title) {
        state.lookups.set(item.key, { id: item.id, title });
        continue;
      }
      const left = item.notFoundUntilWall - wall;
      if (Number.isFinite(left) && left > 0 && left <= NOT_FOUND_HOLD) {
        state.lookups.set(item.key, {
          notFoundUntilMono: mono + left,
          notFoundUntilWall: item.notFoundUntilWall,
        });
      }
    }
    for (const item of Array.isArray(raw.games) ? raw.games.slice(0, MAX_GAMES * 2) : []) {
      if (typeof item?.id !== 'string' || !UUID.test(item.id)) continue;
      const title = cleanText(item.title, 100);
      const best = readBest(item.best);
      const age = wall - item.fetchedWall;
      if (!title || !best || !Number.isFinite(age) || age < 0) continue;
      state.games.set(item.id, {
        title,
        best,
        low: readPrice(item.low),
        ref: readRef(item.ref) ?? { price: best.price, shop: best.shop },
        missing:
          Number.isInteger(item.missing) && item.missing >= 0 && item.missing < REF_MISSING_MAX
            ? item.missing
            : 0,
        fetchedWall: item.fetchedWall,
        fetchedMono: mono - age,
      });
    }
    this.state = state;
    if (!saltOk) this.persist();
  }

  /** Write the state; resolves true when written, false otherwise (logged). */
  async persist() {
    if (!this.state) return false;
    const seq = ++this.saveSeq;
    const wall = this.now();
    const mono = this.monotonic();
    const value = {
      version: 1,
      salt: this.state.salt,
      calls: this.state.budget.toJSON(mono, wall),
      refused: this.state.refused,
      pause: this.pause
        ? {
            kind: this.pause.kind,
            reason: this.pause.reason,
            untilWall: this.pause.untilWall,
            step: this.backoff,
          }
        : null,
      lastCycleWall: this.state.lastCycleWall,
      lastOkWall: this.state.lastOkWall,
      signature: this.state.signature,
      country: this.state.country,
      lookups: [...this.state.lookups.entries()].map(([key, item]) =>
        item.id
          ? { key, id: item.id, title: item.title }
          : { key, notFoundUntilWall: item.notFoundUntilWall },
      ),
      games: [...this.state.games.entries()].map(([id, g]) => ({
        id,
        title: g.title,
        best: g.best,
        low: g.low,
        ref: g.ref,
        missing: g.missing,
        fetchedWall: g.fetchedWall,
      })),
    };
    try {
      await this.store.save(value);
      this.saveFailed = false;
      this.written = true;
      if (this.writeReserve && seq >= this.writeReserve.seq) this.writeReserve = null;
      return true;
    } catch (err) {
      if (!this.saveFailed) this.logger.warn(`/data/state.json not written: ${err?.code ?? err}`);
      this.saveFailed = true;
      return false;
    }
  }

  /** Persist, waiting at most `ms` (a slow /data never holds a cycle). */
  persistWithin(ms) {
    let timer;
    return Promise.race([
      this.persist(),
      new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve(false), ms);
      }),
    ]).finally(() => this.timers.clearTimeout(timer));
  }

  // --- status ------------------------------------------------------------------

  setStatus(connected, message) {
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus || this.closed) return;
    this.lastStatus = key;
    Promise.resolve()
      .then(() => this.gladys.setConnectionStatus(connected, message))
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err?.message}`));
  }

  publishStatus() {
    const cfg = this.config;
    if (!cfg.value) {
      this.setStatus(false, cfg.configured ? T.invalid(cfg.errors) : T.notConfigured);
      return;
    }
    if (!this.state) {
      if (this.stateBroken) this.setStatus(false, T.stateUnreadable);
      return;
    }
    if (cfg.value.games.length === 0) {
      this.setStatus(false, T.noGames);
      return;
    }
    const gate = this.gate(cfg, { test: false }) ?? this.writeBlock();
    if (gate) {
      this.setStatus(false, gate);
      return;
    }
    if (!this.everAnswered) {
      this.setStatus(true, T.ready);
      return;
    }
    const mono = this.monotonic();
    let followed = 0;
    let notFound = 0;
    for (const entry of cfg.value.games) {
      const item = this.state.lookups.get(this.entryKey(entry));
      if (item?.id) followed += 1;
      else if (item && item.notFoundUntilMono > mono) notFound += 1;
    }
    this.setStatus(true, T.ok({ followed, notFound, stale: this.staleUnits().length }));
  }

  // --- gates ---------------------------------------------------------------------

  /** Is the configured key the refused one? Exact while running, two marks after a restart. */
  isRefused(cfg) {
    if (!this.state?.refused) return false;
    if (this.refusedId !== null) return this.refusedId === cfg.value.keyId;
    const marks = refusalMarks(this.state.salt, cfg.value.keyId);
    return marks.a === this.state.refused.a && marks.b === this.state.refused.b;
  }

  /** Why no request may leave now (a text), or null. The test ignores a refusal. */
  gate(cfg, { test }) {
    if (!test && this.isRefused(cfg)) return T.refused;
    const mono = this.monotonic();
    if (!this.state.budget.allows(mono, CALL_LIMIT)) {
      return T.budget(CALL_LIMIT, this.state.budget.freeIn(mono));
    }
    const left = this.pause ? this.pause.untilMono - mono : 0;
    if (left > 0) {
      return this.pause.kind === '429' ? T.paused429(left) : T.pausedError(this.pause.reason, left);
    }
    return null;
  }

  /**
   * The count of a call could not be written: may it leave anyway? Never
   * before a write succeeded in this process (restarts never add calls);
   * after that, a reserve of RESERVE calls per window, lifted once a write
   * covering them succeeds. Returns the refusal text, or null.
   */
  useWriteReserve() {
    if (!this.written) return T.notWritable;
    const mono = this.monotonic();
    let reserve = this.writeReserve;
    if (!reserve || mono >= reserve.untilMono) {
      reserve = { untilMono: mono + BUDGET_WINDOW + BUCKET, calls: 0, seq: 0 };
      this.writeReserve = reserve;
      this.logger.warn(`/data/state.json not written: only ${RESERVE} calls in the next hour`);
    }
    if (reserve.calls >= RESERVE) return T.reserveUsed(reserve.untilMono - mono);
    reserve.calls += 1;
    reserve.seq = this.saveSeq;
    return null;
  }

  /** The status while /data cannot be written (null when it can, or calls are left). */
  writeBlock() {
    if (!this.saveFailed) return null;
    if (!this.written) return T.notWritable;
    const r = this.writeReserve;
    const left = r ? r.untilMono - this.monotonic() : 0;
    return r && left > 0 && r.calls >= RESERVE ? T.reserveUsed(left) : null;
  }

  setPause(kind, ms, reason) {
    const max = kind === '429' ? PAUSE_MAX_429 : PAUSE_MAX_ERROR;
    const duration = Math.min(Math.max(ms, PAUSE_MIN), max);
    this.pause = {
      kind,
      reason,
      untilMono: this.monotonic() + duration,
      untilWall: this.now() + duration,
    };
    this.persist();
  }

  nextBackoff(base, max) {
    this.backoff = this.backoff ? Math.min(this.backoff * 2, max) : base;
    return this.backoff;
  }

  // --- one call at a time ------------------------------------------------------------

  /** A wait that stop() cuts short. Resolves true when it ran its course. */
  sleep(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        this.timers.clearTimeout(timer);
        this.sleepers.delete(wake);
        resolve(false);
      };
      const timer = this.timers.setTimeout(() => {
        this.sleepers.delete(wake);
        resolve(true);
      }, ms);
      this.sleepers.add(wake);
    });
  }

  /**
   * Run `fn` when the previous call ended and CALL_GAP passed since it left;
   * gives up (nothing sent) when that would leave less than MIN_CALL_TIME
   * before `deadline`. Two calls never overlap.
   */
  async inLane(deadline, fn) {
    const previous = this.lane;
    let release;
    this.lane = new Promise((resolve) => {
      release = resolve;
    });
    try {
      let timer;
      const ended = await Promise.race([
        previous.then(() => true),
        new Promise((resolve) => {
          timer = this.timers.setTimeout(
            () => resolve(false),
            Math.max(0, deadline - this.monotonic() - MIN_CALL_TIME),
          );
        }),
      ]);
      this.timers.clearTimeout(timer);
      if (this.closed) throw new TextError(T.stopped);
      if (!ended) throw new TextError(T.noTime);
      const mono = this.monotonic();
      const gap = this.lastSent + CALL_GAP - mono;
      if (gap > 0) {
        if (deadline - mono - gap < MIN_CALL_TIME) throw new TextError(T.noTime);
        await this.sleep(gap);
      }
      if (this.closed) throw new TextError(T.stopped);
      if (deadline - this.monotonic() < MIN_CALL_TIME) throw new TextError(T.noTime);
      return await fn();
    } finally {
      previous.then(release);
    }
  }

  /**
   * One call to IsThereAnyDeal, counted (and written) before it leaves. A
   * 401/403 with the error envelope of IsThereAnyDeal is tried once more;
   * refused twice in a row, the key is recorded as refused (two salted
   * marks) and never sent again on its own. 429 and 5xx pause every call.
   */
  async call(req, cfg, gen, { test = false, retried = false, deadline }) {
    const res = await this.inLane(deadline, async () => {
      const gate = this.gate(cfg, { test: test || retried });
      if (gate) throw new TextError(gate, { kind: 'gate' });
      this.state.budget.add(this.monotonic());
      const written = await this.persistWithin(SAVE_WAIT);
      const unsent = (text) => {
        this.state.budget.remove();
        return new TextError(text, { kind: 'gate' });
      };
      if (this.closed) throw unsent(T.stopped);
      const mono = this.monotonic();
      if (deadline - mono < MIN_CALL_TIME) throw unsent(T.noTime);
      if (!written) {
        const refusal = this.useWriteReserve();
        if (refusal) {
          if (gen === this.gen) this.setStatus(false, refusal);
          throw unsent(refusal);
        }
      }
      // The spacing counts from the instant the request leaves.
      this.lastSent = mono;
      try {
        return await request(
          { ...req, apiKey: cfg.value.apiKey },
          { timeout: Math.min(HTTP_TIMEOUT, Math.max(1, deadline - mono)) },
        );
      } catch (err) {
        const reason = err instanceof NetworkError ? err.message : 'no answer';
        this.setPause('error', this.nextBackoff(PAUSE_MIN, PAUSE_MAX_ERROR), reason);
        if (gen === this.gen) this.publishStatus();
        throw new TextError(T.pausedError(reason, this.backoff));
      }
    });
    const keyAnswer =
      (res.status === 401 || res.status === 403) && isApiError(res.text, res.status);
    if (res.status === 200) {
      this.backoff = 0;
      const lifted = this.state.refused !== null && (test || this.isRefused(cfg));
      const changed = this.pause !== null || lifted;
      this.pause = null;
      if (lifted) {
        this.state.refused = null;
        this.refusedId = null;
      }
      if (changed) this.persist();
      return res;
    }
    if (keyAnswer) {
      if (!retried) return this.call(req, cfg, gen, { test, retried: true, deadline });
      this.state.refused = refusalMarks(this.state.salt, cfg.value.keyId);
      this.refusedId = cfg.value.keyId;
      this.persist();
      this.logger.warn(`IsThereAnyDeal refused the API key (HTTP ${res.status}, twice)`);
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.refused, { kind: 'refused' });
    }
    if (res.status === 429) {
      const asked = retryAfterMs(res.retryAfter, res.date);
      const ms = asked ?? this.nextBackoff(PAUSE_429_BASE, PAUSE_MAX_429);
      this.setPause('429', ms, 'HTTP 429');
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.paused429(this.pause.untilMono - this.monotonic()));
    }
    const reason = `HTTP ${res.status}`;
    // A lookup that IsThereAnyDeal cannot serve (a 4xx other than 401/403,
    // 429 seen above): that entry only, the other games go on.
    if (
      req.kind === 'lookup' &&
      res.status >= 400 &&
      res.status < 500 &&
      res.status !== 401 &&
      res.status !== 403
    ) {
      throw new TextError(T.unreadable(reason), { global: false, kind: 'not-found' });
    }
    this.setPause('error', this.nextBackoff(PAUSE_MIN, PAUSE_MAX_ERROR), reason);
    if (gen === this.gen) this.publishStatus();
    throw new TextError(T.pausedError(reason, this.backoff));
  }

  /** A readable answer, or a pause (the answer did not have the documented shape). */
  readAnswer(parse, gen) {
    try {
      return parse();
    } catch (err) {
      if (!(err instanceof AnswerError)) throw err;
      this.setPause('error', this.nextBackoff(PAUSE_MIN, PAUSE_MAX_ERROR), err.message);
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.pausedError(err.message, this.backoff));
    }
  }

  // --- the cycle -------------------------------------------------------------------

  entryKey(entry) {
    return sha(this.state.salt, 'entry', entry.key).slice(0, 32);
  }

  /** What a cycle reads: the list and the country (a new one is read soon). */
  signature(cfg) {
    const keys = cfg.value.games.map((g) => g.key).sort();
    return sha(this.state.salt, cfg.value.country, ...keys).slice(0, 32);
  }

  cancelCycle() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
  }

  scheduleCycle(ms) {
    this.cancelCycle();
    if (this.closed) return;
    const gen = this.gen;
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        if (gen !== this.gen || this.closed) return;
        this.runCycle();
      },
      Math.max(0, ms),
    );
  }

  /**
   * The next cycle after a (re)start: one refresh interval after the last
   * one started (kept in /data, so a restart never reads sooner), soon for a
   * new list or country or after a cycle that failed (then the pause or the
   * budget of /data decides); never while the key is refused.
   */
  scheduleFromState({ soon = false } = {}) {
    const cfg = this.config;
    if (!cfg.value || !this.state || this.closed) return;
    if (cfg.value.games.length === 0 || this.isRefused(cfg)) return;
    const last = this.state.lastCycleWall;
    const changed =
      this.state.signature !== this.signature(cfg) ||
      (last !== null && this.state.lastOkWall !== last);
    let delay = FIRST_DELAY;
    if (!changed && !soon && last !== null) {
      delay = Math.max(FIRST_DELAY, last + cfg.value.refreshMs - this.now());
    }
    this.scheduleCycle(this.waitForGate(cfg, delay));
  }

  /** `delay`, or later while a pause or the budget holds every call. */
  waitForGate(cfg, delay) {
    const mono = this.monotonic();
    const paused = this.pause ? this.pause.untilMono - mono : 0;
    const budget = this.state.budget.allows(mono, CALL_LIMIT) ? 0 : this.state.budget.freeIn(mono);
    return Math.max(delay, paused, budget);
  }

  runCycle() {
    if (this.closed) return this.cycling;
    if (this.cycling) {
      // A cycle of an older configuration still runs (a slow call): this one
      // tries again soon, never dropped (else no timer would be left).
      this.scheduleCycle(FIRST_DELAY);
      return this.cycling;
    }
    const gen = this.gen;
    const started = this.monotonic();
    this.cycling = this.cycle(gen)
      .catch((err) => {
        if (!(err instanceof TextError)) throw err;
        return err;
      })
      .catch((err) => {
        this.logger.error(`Cycle failed: ${err?.message}`);
        return err;
      })
      .then((err) => {
        this.cycling = null;
        // Restarted meanwhile: the new configuration owns the schedule (its
        // timer waits for this cycle, see above).
        if (gen !== this.gen || this.closed) return;
        const cfg = this.config;
        if (err instanceof TextError) this.publishStatus();
        if (!cfg.value || this.isRefused(cfg)) return;
        // After a failure, the next try in 1 minute, or later while a pause
        // or the budget holds every call; after a success, one interval from
        // the start of this cycle (the period is the interval).
        const delay =
          err instanceof TextError && err.kind !== 'refused'
            ? PAUSE_MIN
            : cfg.value.refreshMs - (this.monotonic() - started);
        this.scheduleCycle(this.waitForGate(cfg, delay));
      });
    return this.cycling;
  }

  /** One cycle: lookups of the new entries, then the prices of every game. */
  async cycle(gen) {
    const cfg = this.config;
    if (!cfg.value || !this.state || cfg.value.games.length === 0) return;
    const gate = this.gate(cfg, { test: false });
    if (gate) {
      this.setStatus(false, gate);
      throw new TextError(gate, { kind: this.isRefused(cfg) ? 'refused' : 'gate' });
    }
    // The attempt is dated before the first call: a restart never reads sooner.
    this.state.lastCycleWall = this.now();
    this.state.signature = this.signature(cfg);
    // Another country: other prices (maybe the same currency), never compared.
    if (this.state.country !== cfg.value.country) {
      this.state.games.clear();
      this.state.country = cfg.value.country;
    }
    await this.lookups(cfg, gen);
    if (gen !== this.gen || this.closed) return;
    await this.publishDiscovery();
    const ids = this.followedIds(cfg);
    if (ids.length === 0) {
      this.everAnswered = true;
      this.state.lastOkWall = this.state.lastCycleWall;
      this.persist();
      this.publishStatus();
      return;
    }
    const res = await this.call(
      { kind: 'prices', method: 'POST', url: pricesUrl(cfg.value.country), body: ids },
      cfg,
      gen,
      { deadline: this.monotonic() + CYCLE_CALL_BUDGET },
    );
    const prices = this.readAnswer(() => parsePrices(res.text, ids), gen);
    if (gen !== this.gen || this.closed) return;
    this.everAnswered = true;
    this.state.lastOkWall = this.state.lastCycleWall;
    await this.applyPrices(cfg, prices, gen);
    if (gen !== this.gen || this.closed) return;
    // The currency is known now: the units of the price features follow it.
    await this.publishDiscovery();
    this.publishStatus();
  }

  /** The game ids of the current list, found by a lookup. */
  followedIds(cfg) {
    const ids = [];
    for (const entry of cfg.value.games) {
      const item = this.state.lookups.get(this.entryKey(entry));
      if (item?.id && !ids.includes(item.id)) ids.push(item.id);
    }
    return ids;
  }

  /** Look up the entries not known yet (not found: asked again after 24 h). */
  async lookups(cfg, gen) {
    let changed = false;
    for (const entry of cfg.value.games) {
      if (gen !== this.gen || this.closed) return;
      const key = this.entryKey(entry);
      const item = this.state.lookups.get(key);
      if (item?.id || item?.notFoundUntilMono > this.monotonic()) continue;
      let found;
      try {
        const res = await this.call(
          { kind: 'lookup', method: 'GET', url: lookupUrl(entry) },
          cfg,
          gen,
          { deadline: this.monotonic() + CYCLE_CALL_BUDGET },
        );
        found = parseLookup(res.text);
      } catch (err) {
        // An unreadable answer for one title: that entry only (held 24 h),
        // never a pause for the games already known.
        if (err instanceof AnswerError) {
          this.logger.warn(`Lookup of one entry unreadable (${err.message}): skipped for 24 h`);
        } else if (!(err instanceof TextError) || err.global) {
          throw err;
        }
        found = { found: false };
      }
      if (found.found) {
        this.state.lookups.set(key, { id: found.id, title: found.title });
      } else {
        this.state.lookups.set(key, {
          notFoundUntilMono: this.monotonic() + NOT_FOUND_HOLD,
          notFoundUntilWall: this.now() + NOT_FOUND_HOLD,
        });
      }
      changed = true;
    }
    // Entries no longer in the list are forgotten (bounded /data).
    const keep = new Set(cfg.value.games.map((e) => this.entryKey(e)));
    for (const key of this.state.lookups.keys()) {
      if (!keep.has(key)) {
        this.state.lookups.delete(key);
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  /**
   * Keep the new prices, publish the states of the created devices, then
   * the price drops: an event leaves only once its new price is written to
   * /data (else the old price is kept in memory, and the drop is seen again
   * by the next cycle).
   */
  async applyPrices(cfg, prices, gen) {
    const wall = this.now();
    const mono = this.monotonic();
    const drops = [];
    const previous = new Map();
    for (const id of this.followedIds(cfg)) {
      const entry = prices.get(id);
      // No readable deal: the prices stay unknown (never 0), the old one is kept.
      if (!entry?.best) continue;
      const title = this.titleOf(cfg, id);
      const old = this.state.games.get(id);
      const now = entry.best.price;
      const fresh = { price: now, shop: entry.best.shop };
      let ref = old?.ref ?? null;
      let missing = old?.missing ?? 0;
      if (!ref || ref.price.currency !== now.currency) {
        // First reading, or another currency: the reference starts again
        // from this price, never compared (never a drop).
        ref = fresh;
        missing = 0;
      } else if (now.amountInt < ref.price.amountInt) {
        drops.push({ id, title, entry, before: ref.price });
        previous.set(id, old);
        ref = fresh;
        missing = 0;
      } else if (
        now.amountInt === ref.price.amountInt ||
        (ref.shop && entry.shops?.includes(ref.shop)) ||
        missing + 1 >= REF_MISSING_MAX
      ) {
        // Same price, a real rise (the shop of the reference answered at a
        // higher price), or that shop gone for good: the reference follows.
        ref = fresh;
        missing = 0;
      } else {
        // The shop of the reference is missing from this answer only: the
        // reference stays, so its return is never taken for a drop.
        missing += 1;
      }
      this.state.games.set(id, {
        title,
        best: entry.best,
        low: entry.low,
        ref,
        missing,
        fetchedWall: wall,
        fetchedMono: mono,
      });
    }
    // Games no longer followed are forgotten.
    const keep = new Set(this.followedIds(cfg));
    for (const id of this.state.games.keys()) if (!keep.has(id)) this.state.games.delete(id);

    const written = await this.persistWithin(SAVE_WAIT);
    if (!written) {
      // The old reference stays (the drop is seen again by the next cycle);
      // the new prices are still shown.
      for (const [id, old] of previous) {
        this.state.games.set(id, {
          ...this.state.games.get(id),
          ref: old.ref,
          missing: old.missing,
        });
      }
    }
    if (gen !== this.gen || this.closed) return;
    await this.publishStates([...keep]);
    if (!written) {
      if (drops.length) this.logger.warn('Price drops held back: /data/state.json not written');
      return;
    }
    for (const drop of drops) {
      if (gen !== this.gen || this.closed) return;
      await this.publishDrop(drop);
    }
  }

  titleOf(cfg, id) {
    for (const entry of cfg.value.games) {
      const item = this.state.lookups.get(this.entryKey(entry));
      if (item?.id === id) return item.title;
    }
    return this.state.games.get(id)?.title ?? id;
  }

  async publishDrop({ id, title, entry, before }) {
    const { best, low } = entry;
    const lowest =
      low && low.currency === best.price.currency && best.price.amountInt <= low.amountInt;
    try {
      await this.gladys.publishSceneEvent(TRIGGERS.PRICE_DROP, {
        game: gameIds(this.gladys, id).device,
        title,
        price: best.price.amount,
        previous_price: before.amount,
        regular_price: best.regular ? best.regular.amount : null,
        cut: best.cut ?? null,
        currency: best.price.currency,
        shop: best.shop ?? null,
        url: best.url ?? null,
        lowest_ever: lowest ? 'yes' : 'no',
      });
    } catch (err) {
      this.logger.warn(`Price drop event not accepted: ${err?.message}`);
    }
  }

  // --- devices -----------------------------------------------------------------------

  /** The discovered devices: one per game found in the current list. */
  async publishDiscovery() {
    const cfg = this.config;
    if (!cfg.value || !this.state) return;
    const devices = this.followedIds(cfg).map((id) =>
      gameDevice(
        this.gladys,
        { id, title: this.titleOf(cfg, id) },
        this.state.games.get(id)?.best?.price.currency,
      ),
    );
    try {
      await this.gladys.publishDiscoveredDevices(devices);
    } catch (err) {
      this.logger.warn(`Discovered devices not published: ${err?.message}`);
    }
  }

  /** onScanRequest: the list from /data, no call to IsThereAnyDeal. */
  async onScan() {
    await this.publishDiscovery();
  }

  /**
   * Is the unit of the created device of a game another than the one of its
   * prices (another country or currency, or created before the first
   * reading)? Gladys keeps the unit of a created device until the user
   * presses "Update" in the Discovery tab: until then its prices are held.
   */
  unitStale(id, game) {
    const ids = gameIds(this.gladys, id);
    const device = (this.gladys.devices ?? []).find((d) => d.external_id === ids.device);
    const feature = device?.features?.find((f) => f.external_id === ids.feature(FEATURES.BEST));
    if (!feature || !game?.best) return false;
    return (feature.unit ?? null) !== (CURRENCY_UNITS[game.best.price.currency] ?? null);
  }

  /** The followed games whose created device has a stale unit. */
  staleUnits() {
    if (!this.config.value || !this.state) return [];
    return this.followedIds(this.config).filter((id) =>
      this.unitStale(id, this.state.games.get(id)),
    );
  }

  /** The states of the created devices among `ids`, from prices younger than FRESH. */
  async publishStates(ids) {
    const created = new Set((this.gladys.devices ?? []).map((d) => d.external_id));
    const mono = this.monotonic();
    const states = [];
    for (const id of ids) {
      const game = this.state.games.get(id);
      if (!game || mono - game.fetchedMono > FRESH) continue;
      if (!created.has(gameIds(this.gladys, id).device)) continue;
      if (this.unitStale(id, game)) continue;
      states.push(...gameStates(this.gladys, id, game));
    }
    if (states.length === 0) return;
    try {
      await this.gladys.publishChangedStates(states);
    } catch (err) {
      this.logger.warn(`States not published: ${err?.message}`);
    }
  }

  /** A device was created or updated: its prices, if fresh (never stale values as new). */
  async onDeviceCreated(device) {
    if (!this.state || typeof device?.external_id !== 'string') return;
    const id = [...this.state.games.keys()].find(
      (gid) => gameIds(this.gladys, gid).device === device.external_id,
    );
    if (!id) return;
    await this.publishStates([id]);
    // The count of devices whose unit is stale may have changed.
    if (this.everAnswered) this.publishStatus();
  }

  // --- the test button -----------------------------------------------------------

  /** One lookup (Half-Life 2 by its Steam id); a success lifts a refusal. */
  async testConnection() {
    const cfg = this.config;
    if (!cfg.value) return cfg.configured ? T.invalid(cfg.errors) : T.notConfigured;
    if (!this.state) {
      this.loadState();
      await this.waitState(STATE_WAIT);
      if (!this.state) return T.stateUnreadable;
    }
    const since = this.monotonic() - this.lastTest;
    if (since < TEST_SPACING) return T.testWait(TEST_SPACING - since);
    const gate = this.gate(cfg, { test: true });
    if (gate) return gate;
    this.lastTest = this.monotonic();
    const gen = this.gen;
    const wasRefused = this.state.refused !== null;
    try {
      const res = await this.call(
        { kind: 'test', method: 'GET', url: lookupUrl({ appid: TEST_APPID }) },
        cfg,
        gen,
        { test: true, deadline: this.monotonic() + TEST_BUDGET },
      );
      this.readAnswer(() => parseLookup(res.text), gen);
    } catch (err) {
      return err.text ?? { en: err.message, fr: err.message };
    }
    if (gen === this.gen) {
      this.lastStatus = null;
      this.publishStatus();
      // The key was refused: the cycles start again now that it is accepted.
      if (wasRefused && !this.cycling) this.scheduleFromState({ soon: true });
    }
    return T.testOk({ calls: this.state.budget.count(this.monotonic()), limit: CALL_LIMIT });
  }
}
