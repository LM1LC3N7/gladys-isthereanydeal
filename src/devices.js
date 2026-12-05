// -----------------------------------------------------------------------------
// One Gladys device per followed game (pure): its best price, the regular
// price of that shop, the all-time low and a short text of the best deal.
// The external ids are built from the IsThereAnyDeal game id (a UUID, stable).
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
} from '@gladysassistant/integration-sdk';
import { FEATURES } from './constants.js';
import { FEATURE_NAMES } from './i18n.js';

/** The Gladys units of the currencies it knows; any other has no unit. */
export const CURRENCY_UNITS = {
  EUR: DEVICE_FEATURE_UNITS.EURO,
  USD: DEVICE_FEATURE_UNITS.DOLLAR,
  GBP: DEVICE_FEATURE_UNITS.POUND_STERLING,
};

export const MAX_PRICE = 1_000_000;

export const gameIds = (gladys, id) => gladys.externalIds('game', id);

function priceFeature(ids, key, currency) {
  const unit = CURRENCY_UNITS[currency];
  return {
    name: unit || !currency ? FEATURE_NAMES[key] : `${FEATURE_NAMES[key]} (${currency})`,
    external_id: ids.feature(key),
    category: DEVICE_FEATURE_CATEGORIES.CURRENCY,
    type: DEVICE_FEATURE_TYPES.CURRENCY.DECIMAL,
    ...(unit ? { unit } : {}),
    min: 0,
    max: MAX_PRICE,
    read_only: true,
    has_feedback: false,
    keep_history: true,
  };
}

/** The discovered device of a game `{ id, title }`, priced in `currency` (or unknown). */
export function gameDevice(gladys, { id, title }, currency) {
  const ids = gameIds(gladys, id);
  return {
    name: title,
    external_id: ids.device,
    features: [
      priceFeature(ids, FEATURES.BEST, currency),
      priceFeature(ids, FEATURES.REGULAR, currency),
      priceFeature(ids, FEATURES.LOW, currency),
      {
        name: FEATURE_NAMES[FEATURES.DEAL],
        external_id: ids.feature(FEATURES.DEAL),
        category: DEVICE_FEATURE_CATEGORIES.TEXT,
        type: DEVICE_FEATURE_TYPES.TEXT.TEXT,
        min: 0,
        max: 0,
        read_only: true,
        has_feedback: false,
        keep_history: false,
      },
    ],
  };
}

/** A price that Gladys can store as a measure, or null (never 0 for unknown). */
const amount = (price) =>
  price && Number.isFinite(price.amount) && price.amount >= 0 && price.amount <= MAX_PRICE
    ? price.amount
    : null;

/** The text of the best deal: "Steam · 9.99 EUR · -75%" (prices as given; an unknown shop left out). */
export function dealText(best) {
  if (!best) return null;
  const parts = [`${best.price.amount} ${best.price.currency}`];
  if (best.shop) parts.unshift(best.shop);
  if (best.cut !== null && best.cut !== undefined) parts.push(`-${best.cut}%`);
  return parts.join(' · ');
}

/**
 * The states of a game from its prices `{ best, low }`: an unknown value is
 * left out, never published as 0.
 */
export function gameStates(gladys, id, { best, low }) {
  const ids = gameIds(gladys, id);
  const states = [];
  const push = (key, value) => {
    if (value !== null) states.push({ device_feature_external_id: ids.feature(key), state: value });
  };
  push(FEATURES.BEST, amount(best?.price));
  push(FEATURES.REGULAR, amount(best?.regular));
  push(FEATURES.LOW, amount(low));
  const text = dealText(best);
  if (text) states.push({ device_feature_external_id: ids.feature(FEATURES.DEAL), text });
  return states;
}
