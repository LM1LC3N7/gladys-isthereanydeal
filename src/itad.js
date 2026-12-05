// -----------------------------------------------------------------------------
// The IsThereAnyDeal API (pure), read only, with the API key of the user:
//
//   lookup   GET  /games/lookup/v1?appid=220   or   ?title=...
//   prices   POST /games/prices/v3?country=FR  body: ["<game id>", ...] (<= 200)
//
// Answers are checked before use; a price is copied as IsThereAnyDeal gives
// it (amount, currency, shop, link), never changed (terms of the API).
// -----------------------------------------------------------------------------

import { API_BASE } from './constants.js';

/** An answer that does not have the documented shape. */
export class AnswerError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'AnswerError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const MAX_DEALS = 500;

export function lookupUrl(entry) {
  const params = new URLSearchParams();
  if (entry.appid) params.set('appid', String(entry.appid));
  else params.set('title', entry.title);
  return `${API_BASE}/games/lookup/v1?${params}`;
}

export function pricesUrl(country) {
  return `${API_BASE}/games/prices/v3?${new URLSearchParams({ country })}`;
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new AnswerError('not JSON');
  }
}

/** A short text from the API: control characters removed, bounded. */
export function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

/** `{ found: false }` or `{ found: true, id, title }`. */
export function parseLookup(text) {
  const body = parse(text);
  if (!body || typeof body !== 'object' || typeof body.found !== 'boolean') {
    throw new AnswerError('unexpected lookup answer');
  }
  if (!body.found) return { found: false };
  const id = body.game?.id;
  const title = cleanText(body.game?.title, 100);
  if (typeof id !== 'string' || !UUID.test(id) || !title) {
    throw new AnswerError('unexpected lookup answer');
  }
  return { found: true, id: id.toLowerCase(), title };
}

/** A price object `{ amount, amountInt, currency }`, or null when unreadable. */
export function readPrice(value) {
  if (!value || typeof value !== 'object') return null;
  const { amount, amountInt, currency } = value;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
  if (!Number.isSafeInteger(amountInt) || amountInt < 0) return null;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return null;
  return { amount, amountInt, currency };
}

function readDeal(deal) {
  const price = readPrice(deal?.price);
  if (!price) return null;
  const regular = readPrice(deal.regular);
  const cut = Number.isInteger(deal.cut) && deal.cut >= 0 && deal.cut <= 100 ? deal.cut : null;
  const url =
    typeof deal.url === 'string' && /^https:\/\/[^\s]{1,500}$/.test(deal.url) ? deal.url : null;
  return {
    price,
    regular: regular && regular.currency === price.currency ? regular : null,
    cut,
    shop: cleanText(deal.shop?.name, 60),
    url,
  };
}

/**
 * The prices answer, for the game ids asked: a Map id -> `{ best, low }`.
 * `best` is the cheapest deal (null when no deal is readable), `low` the
 * all-time low in the same currency (null when unknown), `shops` the names of
 * the shops with a readable deal in that currency (a shop missing from one
 * answer is told from a real rise). A game missing from the answer is missing
 * from the Map (its prices stay unknown).
 */
export function parsePrices(text, ids) {
  const body = parse(text);
  if (!Array.isArray(body)) throw new AnswerError('unexpected prices answer');
  const wanted = new Set(ids);
  const result = new Map();
  for (const item of body.slice(0, wanted.size * 2 + 10)) {
    const id = typeof item?.id === 'string' ? item.id.toLowerCase() : null;
    if (!id || !wanted.has(id) || result.has(id)) continue;
    if (!Array.isArray(item.deals)) continue;
    let best = null;
    const deals = [];
    for (const raw of item.deals.slice(0, MAX_DEALS)) {
      const deal = readDeal(raw);
      if (!deal) continue;
      // One country, one currency: a deal in another one is not compared.
      if (best && deal.price.currency !== best.price.currency) continue;
      deals.push(deal);
      if (!best || deal.price.amountInt < best.price.amountInt) best = deal;
    }
    const shops = [];
    for (const deal of deals) {
      if (deal.shop && !shops.includes(deal.shop)) shops.push(deal.shop);
    }
    const low = readPrice(item.historyLow?.all);
    result.set(id, {
      best,
      low: low && (!best || low.currency === best.price.currency) ? low : null,
      shops,
    });
  }
  return result;
}

/**
 * Retry-After in milliseconds: delta-seconds, or an HTTP date compared with
 * the server's own Date header (never with the local clock). Undefined when
 * unreadable.
 */
export function retryAfterMs(value, serverDate) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (/^\d{1,9}$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  const now = typeof serverDate === 'string' ? Date.parse(serverDate) : NaN;
  if (!Number.isFinite(at) || !Number.isFinite(now)) return undefined;
  return Math.max(0, at - now);
}

/**
 * Is this body the error envelope of IsThereAnyDeal
 * (`{"status_code": 403, "reason_phrase": "..."}`)? Only then is a 401/403
 * about the key: an HTML page of a proxy is not.
 */
export function isApiError(text, status) {
  try {
    const body = JSON.parse(text);
    return (
      Boolean(body) &&
      typeof body === 'object' &&
      body.status_code === status &&
      typeof body.reason_phrase === 'string'
    );
  } catch {
    return false;
  }
}
