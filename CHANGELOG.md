# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-20

First release.

### Added

- Sign buttons work while another app is in front.

- Quiet by design: Windows pop-ups only when something you asked for does not work.

- Friends over the internet, through Supabase: anonymous sign-in, friend codes, online dot, visits and signs on private channels. On from first launch.
- Signs you send to a friend, carried by a cat and answered with one tap. Fixed ids only, rate limited, friends only, and refused while Do not disturb is on.
- Reminders delivered by your cat: three presets and your own, once or repeating, with done and snooze.
- Drag the cat, "Come here", "Sit and stay", keyboard steering with Ctrl+Alt+arrows (off by default), and a fuller right-click and tray menu.
- A pixel cat that lives on the bottom edge of the primary screen: it walks, grooms, naps, watches the pointer, swipes when clicked and sleeps when left alone. The overlay is click-through except over the cat and items.
- Six coats, six accessories, a name and three sizes, with a live preview in a first-run window.
- Friends by code (`otter-comet-42`) and invite links (`stray://add/<code>`). A friend's cat can visit, leave paw prints, knock things over and steal one of eleven items; click it to shoo it and it drops what it took. Your cat can visit them and bring loot home.
- Per-friend visit switch, block and report, Do not disturb, quiet hours, pause and a tray menu.
- A local relay (`@stray/relay`) with simulated friends.
- Copy buttons for your code and invite link; clipboard writing is the only permission the app grants itself.
- A hardened Electron app: sandboxed windows with a strict content security policy, validated IPC, Electron fuses, and a relay token encrypted at rest.
- An attack suite that runs 41 hostile cases against the relay.
- A Windows installer (per-user NSIS) and a portable zip, unsigned.
- Pixel art generated from code (`@stray/art`).
- `SECURITY.md`, `PRIVACY.md`, `docs/architecture.md` and `docs/security.md`.

[Unreleased]: https://github.com/Niikkk8/stray/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Niikkk8/stray/releases/tag/v0.1.0
