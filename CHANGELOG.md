# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-23

If friends show as offline while they are online, this is the version that fixes it. Both of you should update.

### Fixed

- A friend who was online could show as offline until they restarted Stray. After sleep or a dropped connection the app rejoined but did not announce itself again. The fault was in the friend's app, so both of you need this version.
- Sending a cat or a sign no longer depends on the dot: if you ask for it, it goes out, and you are told when nobody answers.
- Friends could stay unreachable after one failed connection attempt, or after the server closed a channel.
- A network error while the sign-in was being renewed could start a new cat with an empty friends list. The app now waits and tries again.
- A sign-in file Windows cannot open is kept aside instead of being overwritten.

### Changed

- The uninstaller keeps your cat and friends unless you choose to delete them. Before, pressing Enter deleted them.
- The friends list shows each friend's cat, with Message, Send cat and Sign on the row and the rest under More.
- Block and Remove ask for a second click.
- New look for every window and for the signs on the desktop, drawn in the cat's own pixels, by day and by night. A switch is your cat's head: awake is on, asleep is off. The bundled typeface is Jersey 10.

### In the app, not working yet

- Messages between friends, answering a sign in your own words, a recovery key, and deleting your data from the friends service. The app has the code, the hosted friends service does not have its half yet. Until it does, the Messages window says that the server does not have messages, Settings shows no recovery key, the key box in the first-run window cannot bring a cat back, signs have no "write..." answer, and "Delete all my data" clears this computer only and says so.

### Tested

On one Windows 11 computer. Not tried yet: two real computers, or a laptop that really goes to sleep.

- The 0.2.0 installer over an installed and running 0.1.0, and an uninstall (with the default answer) followed by a new install: friend code, friends and items were still there both times, and visits went both ways after each. The second cat was another copy of the app on the same computer, connected through the local relay.
- The offline bug: 0.1.0 shows it when its connection is cut, 0.2.0 on the same data comes back within seconds. This ran on builds from source against a local copy of the friends service, not the hosted one. An earlier run of the same check against the hosted service passed twice out of three; in the third the friend was shown online the whole time, although the connection had been cut.
- The unit and integration tests, and the attack suite (49 cases) against the relay.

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

[Unreleased]: https://github.com/Niikkk8/stray/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Niikkk8/stray/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Niikkk8/stray/releases/tag/v0.1.0
