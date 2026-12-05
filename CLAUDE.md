# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for
human contributors.

## What this is

A Gladys Assistant **external integration** of type `device`: a Node.js
service (Node 22+, ESM, no build step) in its own sandboxed Docker container,
talking to Gladys through `@gladysassistant/integration-sdk` (v0.16). It
follows the prices of the games of the user's list with the **IsThereAnyDeal
API** and the user's own API key: one device per game and a `price_drop` scene
trigger. Unofficial: not affiliated with IsThereAnyDeal; official logo on the cover
(`assets/logo.svg`, `_lots/logo-cover.sh`).

## Commands

```bash
npm install
npm test                 # node --test --test-timeout=60000
npm run lint
npm run format:check
npm run audit            # npm audit --omit=dev
node scripts/mutants.mjs # mutants of scripts/mutants.json, one at a time (use memcap)
```

## Architecture

```
index.js           SDK wiring only (handlers registered before connect())
src/app.js         IsThereAnyDealApp: cycles (lookups, prices), one call at a
                   time, budget, pauses, refusal, /data, devices, states,
                   price-drop events, status, test button
src/budget.js      calls of the last hour in one-minute buckets (pure)
src/config.js      config_schema normalized, list of games parsed
src/itad.js        URLs, answers checked, Retry-After, error envelope (pure)
src/devices.js     discovered devices and states of a game (pure)
src/store.js       /data/state.json: read (missing = empty, unreadable = error),
                   one write queue, atomic rename
src/http.js        the only network access: key header, timeout, no redirect, 4 MB cap
src/i18n.js        runtime texts (en/fr)
test/helpers/      clock that advances, fake fetch and ITAD, memory /data, keys built at run time
test/kit/          gladys-testkit copy (real HTTP server, real sped-up clock)
```

## Rules

- The API key travels in the `ITAD-API-Key` header only: never in a URL, a
  log, a status, an error or `/data`. Test keys are built at run time.
- Prices, shops and links are passed as IsThereAnyDeal gives them (terms of
  the API); an unknown value is left out, never 0.
- Decisions (intervals, pauses, budget, spacing, holds) use the injected
  `monotonic` clock; the wall clock only dates `/data`.
- One call at a time, never two within `CALL_GAP`; a wait is cut by `stop()`.
- Every call is counted and written before it leaves (weatherbit rules for an
  unreadable or unwritable `/data`).
- A price-drop event leaves only after its new baseline is written.
- A 401/403 is a refusal only with ITAD's error body, twice in a row.
- Unit tests for every change; `npm run format:check`, `lint`, `test` before
  a commit. Update `docs/`, `README.md`, `TODO.md` and `CHANGELOG.md` with it.
