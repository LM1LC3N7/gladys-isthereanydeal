# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2026-12-05

### Added

- First version: one device per game of the list (best price, regular price,
  all-time low, best deal) from the official IsThereAnyDeal API with the
  user's API key, and the "Price drop" scene trigger.
- One prices call per refresh interval for up to 50 games, lookups kept in
  `/data`, at most 120 calls per rolling hour, pauses after 429/5xx, refused
  key held back (two salted marks), test button.
- The official logo of IsThereAnyDeal on the cover, unchanged, with the
  non-affiliation notice in the README, the guides and the notices.

### Fixed

- A configuration saved (or Gladys reconnected) while a cycle was running no
  longer stops the readings: the prices are read again at the interval.
- A title whose lookup answers unreadable or with a 4xx error holds only that
  game: the prices of the others are read.
- A shop missing from a single answer, then back at the same price, no longer
  fires a false "Price drop".
- Another currency starts the reference again (never a drop) and the prices
  of a device created with another unit are held until "Update" is pressed in
  the Discovery tab (never dollars shown as euros).
- The prices of a game in drop are shown even when `/data` cannot be written;
  an unknown shop is left out of the "Best deal" text.

[Unreleased]: https://github.com/LM1LC3N7/gladys-isthereanydeal/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-isthereanydeal/releases/tag/v0.1.1
