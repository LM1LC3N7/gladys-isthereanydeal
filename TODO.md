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
- Two clauses of the terms to confirm with Louis (r1, M1):
  - "MUST NOT make an app that could be considered a competition to
    IsThereAnyDeal or projects". Reading: this integration shows the prices of
    ITAD inside the user's own Gladys, for the owner of the key, with the deal
    links of ITAD unchanged (affiliate tags kept); it is no public price site.
    But its "Price drop" alert overlaps the Waitlist notifications of ITAD:
    borderline, not a blocker, the decision is Louis' (or ask ITAD).
  - "If you want to use this API privately contact us". Reading: each user
    registers his own (free) app and key for his own home, which is a private
    use; the clause seems to ask such uses to contact ITAD. Not done: to
    decide with Louis before announcing (contact ITAD, or say it in the docs).
- **Official logo** on the cover (Louis' rule): no clause of the API terms
  names a logo or a mark, the site has no terms page nor brand kit (r1). The
  logo is the one of the site header,
  <https://isthereanydeal.com/public/assets/logo-GBHE6XF2.svg> (SVG, no script,
  read on 2026-12-05), kept unchanged in `assets/logo.svg` (not in the image),
  put on the cover by `_lots/logo-cover.sh`. It is made for a dark background
  (title `ITAD-rocket-color-bgBlack-RGB`): it is put unchanged on the dark card of the script (`logo-cover.sh … dark`), so the white flame stays visible.
- "Wishlist": the ITAD Waitlist needs OAuth (scope `wait_read`, authorization
  code + PKCE, the user's own app); milestone 1 uses a list typed in the
  configuration (Steam app ids, Steam addresses or titles, `;`-separated, 50 at
  most), as the proposition says ("cloud, free key").
- Endpoints: `GET /games/lookup/v1` (appid or title, once per entry, kept in
  `/data`; not found = asked again by the first cycle after 24 h; a 4xx other
  than 401/403/429 or an unreadable answer = not found for that entry only,
  never a pause for the others), `POST /games/prices/v3?country=` (all the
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
- Price drop: best price (amountInt) below the reference, same currency; the
  first reading never fires; another country clears the baselines, another
  currency starts the reference again. The reference follows a higher best
  price only when the shop of the reference answered (a real rise) or after it
  was missing from 2 answers in a row: a shop missing once is never a drop on
  its return (r1, I2).
- Currency unit: Gladys keeps the unit of a created device; a discovered
  device with another unit gets the "Update" button (structure changed). The
  states of a game whose created device has another unit are held, the status
  counts them, and `onDeviceUpdated` publishes them once updated (r1, I3). The
  event leaves only after the new baseline is written to `/data`; if the write
  fails the old baseline stays in memory and the next cycle sees the drop
  again. An event refused by Gladys is logged, not retried.
- Trigger filters as `select` (`lowest_ever` yes/no): a boolean filter cannot
  express "any" (spec).

- Tests: SDK fake Gladys + fake fetch on a clock that advances; real-clock
  tests on the kit's real HTTP server (`test/kit/`, copied from
  gladys-testkit): call spacing at x20, refresh period at x600 (3 cycles),
  /data re-read at x20. `scripts/mutants.json`: 42 mutants of the guards
  (r1 corrections included).

## Next patch

- r1 M2: a save of the new reference that ends after 1 s keeps the new
  reference on disk while memory takes the old one back: a restart at that
  moment loses that drop (never a duplicate). A change of configuration
  between the save and the event loses it too.
- A currency without a Gladys unit (CAD, AUD...): a change between two of them
  is not seen as a stale unit (both without unit); the code stays in the
  feature name of the created device until "Update".
- Dark card option for `_lots/logo-cover.sh` (the logo of ITAD is made for a
  dark background).

- Review r2 minors (`_lots/lot29/reviews/isthereanydeal-r2.md`): a false price drop is still possible when an offer is missing from 2 answers in a row then comes back (2 h at the minimum interval): use a duration of at least 12 h; CLAUDE.md and TODO.md cite `_lots/logo-cover.sh`, which is outside the repository; CAD to AUD is not seen as a stale unit. Published on 2026-12-05 by decision of Louis despite the two API clauses (competition, private use) noted in Decisions.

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
