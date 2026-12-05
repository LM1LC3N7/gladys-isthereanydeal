// -----------------------------------------------------------------------------
// The configuration screen, normalized. An invalid field is named, its value
// never repeated (the API key above all).
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import {
  MAX_ENTRY,
  MAX_GAMES,
  REFRESH_DEFAULT_MIN,
  REFRESH_MAX_MIN,
  REFRESH_MIN_MIN,
} from './constants.js';

// Defaults: they MUST match the `default` values of the manifest
// (test/manifest.test.js checks it).
export const DEFAULTS = {
  country: 'FR',
  refresh_minutes: REFRESH_DEFAULT_MIN,
};

function integer(value, { min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) return undefined;
  if (n < min || n > max) return undefined;
  return n;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const STEAM_URL = /^https?:\/\/store\.steampowered\.com\/app\/(\d{1,10})(?:[/?#].*)?$/i;

/**
 * One entry of the list: `{ appid }` for a Steam app id (`220`, `app/220`,
 * or a Steam store address), `{ title }` otherwise. Undefined when
 * unreadable (empty after trimming, too long, control characters).
 */
export function parseEntry(text) {
  const entry = text.trim().replace(/\s+/g, ' ');
  if (!entry || entry.length > MAX_ENTRY || CONTROL.test(entry)) return undefined;
  const id = /^(?:app\/)?(\d{1,10})$/i.exec(entry) ?? STEAM_URL.exec(entry);
  if (id) {
    const appid = Number(id[1]);
    return appid > 0 ? { appid } : undefined;
  }
  return { title: entry };
}

/**
 * The list of games: entries separated by `;` or line breaks, duplicates
 * dropped. Undefined when an entry is unreadable or there are more than
 * MAX_GAMES.
 */
export function parseGames(value) {
  if (value === undefined || value === null) return [];
  if (typeof value !== 'string') return undefined;
  const games = [];
  const seen = new Set();
  for (const part of value.split(/[;\r\n]+/)) {
    if (!part.trim()) continue;
    const entry = parseEntry(part);
    if (!entry) return undefined;
    const key = entry.appid ? `appid:${entry.appid}` : `title:${entry.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    games.push({ ...entry, key });
  }
  return games.length > MAX_GAMES ? undefined : games;
}

/**
 * Returns `{ configured, errors, value }`. `configured` is false while the key
 * is empty (fresh install); `errors` lists the invalid keys.
 *
 * The API key of an IsThereAnyDeal app is a string of letters and digits;
 * 16 to 128 letters, digits, `-` and `_` are accepted (it travels in a
 * header: a space or a line break would change the request).
 */
export function normalizeConfig(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const errors = [];
  const apiKey = typeof config.api_key === 'string' ? config.api_key.trim() : '';
  const configured = apiKey.length > 0;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(apiKey)) errors.push('api_key');

  const games = parseGames(config.games);
  if (games === undefined) errors.push('games');

  const rawCountry =
    config.country === undefined || config.country === null || config.country === ''
      ? DEFAULTS.country
      : config.country;
  const country = typeof rawCountry === 'string' ? rawCountry.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(country)) errors.push('country');

  const refreshMinutes = integer(config.refresh_minutes, {
    min: REFRESH_MIN_MIN,
    max: REFRESH_MAX_MIN,
    fallback: DEFAULTS.refresh_minutes,
  });
  if (refreshMinutes === undefined) errors.push('refresh_minutes');

  if (errors.length > 0) return { configured, errors, value: null };
  return {
    configured,
    errors,
    value: {
      apiKey,
      // The full hash stays in memory only: it tells a key changed while
      // running from the refused one, whatever the marks of /data say.
      keyId: createHash('sha256').update(apiKey).digest('hex'),
      games,
      country,
      refreshMs: refreshMinutes * 60_000,
    },
  };
}
