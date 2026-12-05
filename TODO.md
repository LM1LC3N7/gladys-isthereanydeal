# TODO

## Decisions

- Version 0.1.0 set by hand (package.json, lock, manifest, `docker_image`).
  The User-Agent reads the version from package.json.
- SDK `^0.16.1` (latest on npm on 2026-12-05). Manifest: `gladys_version`
  `>=5.1.0`, category `leisure` only, no `keywords`/`countries` (worldwide).
- No reference client: written from the official API documentation
  (github.com/IsThereAnyDeal/API at 7be4a2c, OpenAPI 2.11.0; the docs repository
  has no LICENSE, nothing of it is copied). API alive on 2026-12-05
  (`/games/lookup/v1` without a key: 403 `{"status_code":403,"reason_phrase":"Missing api key"}`);
  apps are still registered at isthereanydeal.com/apps/my/.
- Terms of service (TERMS_OF_SERVICE.md and the docs, 2026-12-05): public apps
  and personal use allowed; link or mention of ITAD (done in the manifest,
  docs, README); no impression of affiliation (name "Price drops
  (IsThereAnyDeal)", "unofficial, not affiliated" everywhere); data never
  changed (amounts, currency, shop, deal link with its affiliate tags passed
  as given; only the cheapest deal is picked, which the terms allow: "use only
  part of data").
- **No logo** on the cover (Louis' rule, exception): IsThereAnyDeal publishes no
  press page nor brand guidelines (none in the API repository, the site refuses
  automated reads), so there is no official source to take it from unchanged,
  and the terms forbid any impression of affiliation. The cover is drawn in
  Node (price tag and arrow). The trademark notice is in the docs, the README
  and THIRD_PARTY_NOTICES.
- "Wishlist": the ITAD Waitlist needs OAuth (scope `wait_read`, authorization
  code + PKCE, the user's own app); milestone 1 uses a list typed in the
  configuration (Steam app ids, Steam addresses or titles, `;`-separated, 50 at
  most), as the proposition says ("cloud, free key").
- Endpoints: `GET /games/lookup/v1` (appid or title, once per entry, kept in
  `/data`; not found = asked again by the first cycle after 24 h; 400/404 =
  not found for that entry only), `POST /games/prices/v3?country=` (all the
  games in one call; v2 is deprecated). The key goes in the `ITAD-API-Key`
  header (never in the URL), no redirect followed, body cut at 4 MB.
- Quota: ITAD allows 1000 requests per 5 minutes per app. Own limit: 120 calls
  per rolling hour (one-minute buckets), one call at a time, 1.1 s apart.
  Unreadable count in `/data` = reserve of 2 calls; a count that cannot be
  written = no call before a write succeeded, then a reserve of 2 (weatherbit
  rule). 429: Retry-After (else 15 min doubled), 60 s to 6 h; 5xx, network,
  unreadable: 60 s doubled to 1 h; both persisted.
- Key refusal: 401/403 with the ITAD error envelope, twice in a row, on any
  call (lookup and prices both need the key). `/data` keeps two 8-bit salted
  marks with different labels; while running the full hash in memory decides,
  so a new key is always tried (tested with a coinciding key at a fixed salt).
  A new key after a refusal is tried 5 s after it is saved.
- Schedule: one refresh interval from the start of the last cycle (wall time in
  `/data` before the first call, so a restart never reads sooner); soon (5 s)
  for a new list or country, or when the last cycle failed (then the pause and
  the budget of `/data` decide).
- Devices: `currency`/`decimal` for the three prices (units euro, dollar,
  pound-sterling; another currency: no unit, the code in the feature name),
  `text`/`text` for the best deal. No `poll_frequency` (own timer). States only
  for created devices, through `publishChangedStates`; prices older than 2 h
  never republished (device created, reconnection). An unknown price is left
  out, never 0 (a free game is a real 0).
- Price drop: best price (amountInt) below the last one seen, same currency;
  the first reading never fires; another country clears the baselines. The
  event leaves only after the new baseline is written to `/data`; if the write
  fails the old baseline stays in memory and the next cycle sees the drop
  again. An event refused by Gladys is logged, not retried.
- Trigger filters as `select` (`lowest_ever` yes/no): a boolean filter cannot
  express "any" (spec).

- Tests: SDK fake Gladys + fake fetch on a clock that advances; real-clock
  tests on the kit's real HTTP server (`test/kit/`, copied from
  gladys-testkit): call spacing at x20, refresh period at x600 (3 cycles),
  /data re-read at x20. `scripts/mutants.json`: 31 mutants of the guards, all
  killed (2026-12-05).

## Before announcing

- [ ] Test with a real API key on a real Gladys 5.3: lookups by id and title,
      the prices of a country, the devices, the trigger in a scene.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store.

## To confirm with a real key

- [ ] The body of a 403 for an invalid key (the envelope is assumed, as for a
      missing key).
- [ ] Whether a 429 carries `Retry-After` (documented).
- [ ] The size of a prices answer for 50 games (4 MB cap assumed ample).

## Ideas

- Waitlist import through OAuth (SDK `oauth2` field), or a Steam wishlist.
- Optional shop filter (`shops` parameter of `/games/prices/v3`).
