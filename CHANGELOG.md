# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- First version: one device per game of the list (best price, regular price,
  all-time low, best deal) from the official IsThereAnyDeal API with the
  user's API key, and the "Price drop" scene trigger.
- One prices call per refresh interval for up to 50 games, lookups kept in
  `/data`, at most 120 calls per rolling hour, pauses after 429/5xx, refused
  key held back (two salted marks), test button.

[Unreleased]: https://github.com/LM1LC3N7/gladys-isthereanydeal/commits/main
