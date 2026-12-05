// -----------------------------------------------------------------------------
// Endpoints, pacing and limits. Every delay is in milliseconds.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of this integration, from package.json (copied in the image). */
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;
export const REPO_URL = 'https://github.com/LM1LC3N7/gladys-isthereanydeal';
export const USER_AGENT = `gladys-isthereanydeal/${VERSION} (+${REPO_URL})`;

/** The official IsThereAnyDeal API (docs.isthereanydeal.com). */
export const API_BASE = 'https://api.isthereanydeal.com';

// Games followed at most (one prices call takes up to 200 game ids).
export const MAX_GAMES = 50;
// One entry of the list: a Steam app id or a title, at most this long.
export const MAX_ENTRY = 120;

// A lookup answer is a few hundred bytes; the prices of 50 games in every
// shop can reach a few hundred KB: cut before 4 MB is read.
export const MAX_BODY_BYTES = 4_000_000;
export const HTTP_TIMEOUT = 10_000;
// One call at a time, two calls never closer than this.
export const CALL_GAP = 1_100;

// The prices are read at most once per refresh interval (minutes, option).
export const REFRESH_DEFAULT_MIN = 360;
export const REFRESH_MIN_MIN = 60;
export const REFRESH_MAX_MIN = 1440;
// After a start or a new list of games, the first cycle waits this long.
export const FIRST_DELAY = 5_000;
// A title or app id that IsThereAnyDeal does not know is asked again after this.
export const NOT_FOUND_HOLD = 24 * 3600_000;
// Prices older than this are never published as current (device created,
// reconnection, restart).
export const FRESH = 2 * 3600_000;

// Calls allowed in any rolling hour (counted by this integration). The
// published limit is 1000 requests per 5 minutes per app: 120 an hour keeps
// this integration far below it, whatever happens.
export const CALL_LIMIT = 120;
// The budget window and the width of one bucket of the count.
export const BUDGET_WINDOW = 3600_000;
export const BUCKET = 60_000;

// Pauses after an error: 429 follows Retry-After (else 15 min doubled) within
// 60 s - 6 h, the others double from 60 s up to 1 h.
export const PAUSE_MIN = 60_000;
export const PAUSE_429_BASE = 15 * 60_000;
export const PAUSE_MAX_429 = 6 * 3600_000;
export const PAUSE_MAX_ERROR = 3600_000;

// /data: read within 2 s, else re-read every 10 s (one read at a time).
export const STATE_READ_TIMEOUT = 2_000;
export const STATE_RETRY = 10_000;
export const STATE_WAIT = 2_000;
// The longest wait for the write of a call count or of a price baseline, and
// for the pending writes of /data in stop().
export const SAVE_WAIT = 1_000;
export const STOP_WAIT = 1_000;
// getConfig() failing: retried from 5 s, doubling, up to 5 minutes.
export const CONFIG_RETRY_MIN = 5_000;
export const CONFIG_RETRY_MAX = 5 * 60_000;
// The test button: one call per 30 s at most, answered under its 30 s.
export const TEST_SPACING = 30_000;
export const TEST_BUDGET = 20_000;
// The test button looks up this Steam app (Half-Life 2): no personal data.
export const TEST_APPID = 220;

export const ACTIONS = { TEST: 'test_connection' };
export const TRIGGERS = { PRICE_DROP: 'price_drop' };
// Feature keys of a game device (part of the external ids: never renamed).
export const FEATURES = {
  BEST: 'best-price',
  REGULAR: 'regular-price',
  LOW: 'history-low',
  DEAL: 'best-deal',
};
