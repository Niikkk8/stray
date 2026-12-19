# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-19

First release.

### Added

- A pixel cat that lives on the bottom edge of the primary screen: it walks, grooms, naps, watches the pointer, swipes when clicked and sleeps when left alone. The overlay is click-through except over the cat and items.
- Six coats, six accessories, a name and three sizes, with a live preview in a first-run window.
- Friends by code (`otter-comet-42`) and invite links (`stray://add/<code>`). A friend's cat can visit, leave paw prints, knock things over and steal one of eleven items; click it to shoo it and it drops what it took. Your cat can visit them and bring loot home.
- Per-friend visit switch, block and report, Do not disturb, quiet hours, pause and a tray menu.
- A local relay (`@stray/relay`) with simulated friends, plus a local simulator that needs no network.
- A hardened Electron app: sandboxed windows with a strict content security policy, validated IPC, Electron fuses, and a relay token encrypted at rest.
- An attack suite that runs 41 hostile cases against the relay.
- A Windows installer (per-user NSIS) and a portable zip, unsigned.
- Pixel art generated from code (`@stray/art`).
- `SECURITY.md`, `PRIVACY.md`, `docs/architecture.md` and `docs/security.md`.

[Unreleased]: https://github.com/Niikkk8/stray/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Niikkk8/stray/releases/tag/v0.1.0
