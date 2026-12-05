// -----------------------------------------------------------------------------
// The calls of the last hour, counted in buckets of one minute (pure).
//
// A call goes into the newest bucket while it is less than one bucket old,
// else it opens a new one. A bucket counts until every call in it is older
// than the window: so the count is never below the calls of any hour.
//
// Decisions use the monotonic clock. /data keeps each bucket with its
// wall-clock start: a start in the future (clock set back, edited file) is
// taken as "now", never dropped. A count that cannot be read (an entry or
// the list unreadable) is never taken as zero: only a reserve of 2 calls is
// left for the next window and one bucket.
// -----------------------------------------------------------------------------

import { BUCKET, BUDGET_WINDOW } from './constants.js';

const MAX_BUCKETS = Math.ceil(BUDGET_WINDOW / BUCKET) + 2;
/** Calls left in the window after a count that could not be read. */
export const RESERVE = 2;

export class Budget {
  constructor() {
    this.buckets = []; // { startMono, n }, oldest first
    this.suspectUntil = null; // monotonic end of the reserve, or null
    this.sinceSuspect = 0;
  }

  /** May one more call leave under `limit` at `mono`? */
  allows(mono, limit) {
    if (this.count(mono) >= limit) return false;
    if (this.suspectUntil !== null && mono < this.suspectUntil) {
      return this.sinceSuspect < RESERVE;
    }
    this.suspectUntil = null;
    return true;
  }

  /** The count of /data was unreadable: only the reserve for one window. */
  suspect(mono) {
    this.suspectUntil = mono + BUDGET_WINDOW + BUCKET;
    this.sinceSuspect = 0;
  }

  prune(mono) {
    this.buckets = this.buckets.filter((b) => mono - b.startMono < BUDGET_WINDOW + BUCKET);
  }

  /** The calls counted in the window ending at `mono`. */
  count(mono) {
    this.prune(mono);
    return this.buckets.reduce((sum, b) => sum + b.n, 0);
  }

  /** Count one call at `mono`. */
  add(mono) {
    this.prune(mono);
    if (this.suspectUntil !== null) this.sinceSuspect += 1;
    const last = this.buckets.at(-1);
    if (last && mono - last.startMono < BUCKET && mono >= last.startMono) {
      last.n += 1;
    } else {
      this.buckets.push({ startMono: mono, n: 1 });
    }
  }

  /** Take back the last call counted (it did not leave). */
  remove() {
    const last = this.buckets.at(-1);
    if (last) {
      last.n -= 1;
      if (last.n <= 0) this.buckets.pop();
    }
    if (this.suspectUntil !== null && this.sinceSuspect > 0) this.sinceSuspect -= 1;
  }

  /** How long until a call leaves the window (when the count is at the limit). */
  freeIn(mono) {
    this.prune(mono);
    const first = this.buckets[0];
    const window = first ? first.startMono + BUDGET_WINDOW + BUCKET - mono : 0;
    const reserve =
      this.suspectUntil !== null && this.sinceSuspect >= RESERVE ? this.suspectUntil - mono : 0;
    return Math.max(0, window, reserve);
  }

  /** For /data: { buckets: [{ startWall, n }], suspectUntilWall, sinceSuspect }. */
  toJSON(mono, wall) {
    this.prune(mono);
    const active = this.suspectUntil !== null && mono < this.suspectUntil;
    return {
      buckets: this.buckets.map((b) => ({
        startWall: Math.round(wall - (mono - b.startMono)),
        n: b.n,
      })),
      suspectUntilWall: active ? Math.round(wall + (this.suspectUntil - mono)) : null,
      sinceSuspect: active ? this.sinceSuspect : 0,
    };
  }

  /** From /data, ignoring what cannot be read (never a negative count). */
  static from(raw, mono, wall) {
    const budget = new Budget();
    if (raw === undefined || raw === null) return budget; // a new /data
    const list = Array.isArray(raw?.buckets) ? raw.buckets.slice(-MAX_BUCKETS) : null;
    let unreadable = list === null;
    for (const item of list ?? []) {
      if (!Number.isFinite(item?.startWall) || !Number.isSafeInteger(item?.n) || item.n <= 0) {
        unreadable = true;
        continue;
      }
      // A start in the future counts from now (never dropped).
      const age = Math.max(0, wall - item.startWall);
      budget.buckets.push({ startMono: mono - age, n: item.n });
    }
    budget.buckets.sort((a, b) => a.startMono - b.startMono);
    budget.prune(mono);
    const until = raw?.suspectUntilWall;
    if (unreadable) {
      budget.suspect(mono);
    } else if (Number.isFinite(until) && until > wall) {
      // A reserve still running goes on (at most one window from now).
      budget.suspectUntil = mono + Math.min(until - wall, BUDGET_WINDOW + BUCKET);
      budget.sinceSuspect = Number.isSafeInteger(raw.sinceSuspect)
        ? Math.max(0, raw.sinceSuspect)
        : RESERVE;
    }
    return budget;
  }
}
