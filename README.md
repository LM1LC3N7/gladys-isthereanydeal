# gladys-isthereanydeal

Unofficial [Gladys Assistant](https://gladysassistant.com) integration: price
drops of the games of your list, from the official
[IsThereAnyDeal](https://isthereanydeal.com) API with your own (free) API key.
Not affiliated with, endorsed by or supported by IsThereAnyDeal. IsThereAnyDeal
and its logo are trademarks of IsThereAnyDeal; unofficial integration, not
affiliated with nor endorsed by IsThereAnyDeal. The cover shows the official
logo of the site, unchanged (`assets/logo.svg`).

- One device per game: best current price, regular price, all-time low, best
  deal (text). Prices are passed as IsThereAnyDeal gives them.
- Scene trigger **Price drop** (game, all-time low; price, shop, link...).
- One prices call per refresh interval (60 min to 24 h) for up to 50 games;
  429/5xx pauses, refused key held back, everything kept in `/data`.

**Never tested with a real key**: built from the official API documentation
and tested against fake servers.

Guides: [English](docs/en.md), [français](docs/fr.md).

## Development

```bash
npm install
npm test
npm run lint
npm run format:check
node scripts/mutants.mjs   # mutants of scripts/mutants.json (use memcap)
```

License: Apache-2.0. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
