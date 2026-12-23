# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-23

If friends show as offline while they are online, this is the version that fixes it. Both of you should update.

If you have 0.1.0, download this version once by hand and install it over the old one: 0.1.0 cannot update itself. Your cat and friends stay. From here on Stray keeps itself up to date.

### Added

- Stray updates itself. It looks on GitHub when it starts and once a day, downloads a new version in the background and installs it when you quit, or when you choose "Restart to update" (tray menu, or Settings, About), never during a visit. Settings, Preferences, "Keep Stray up to date" turns it off. The portable copy only tells you there is a new version. What protects an update while Stray is not code-signed: [docs/security.md](docs/security.md#updates).
- Whose cat is it? You can add your own name under Settings, Your cat, and friends see "Niket (Biscuit)" where they saw "Biscuit". You can also give a friend a name only you see (their window, More). Notices, visits, signs, requests and messages use those names, or the cat's name when there is none. A friend code is only shown where you share it.
- Change your friend code: Settings, Friends, "Change". The old code and old invite links stop working, your friends and blocks stay. Until now someone you had blocked could come back with a new cat and your old code.
- The friends server stops looking up codes for an hour after 10 wrong ones.
- Messages between friends, up to 200 characters. A message waits on the server until your friend's app picks it up, 7 days at most. Friends only, 10 a minute and 200 a day, counted by the server. Settings, Preferences has a switch to turn them off. They are not end-to-end encrypted, see [PRIVACY.md](PRIVACY.md).
- Answer a sign in your own words, with "write..." next to the ready answers.
- A recovery key (Settings, Preferences). It brings your cat, friend code and friends back on a new computer or after Windows was reset. Using it moves the cat: the other computer says so and can take it back.
- "Delete all my data" now also deletes your cat, friendships and waiting messages from the friends service, and tells you if it could not reach it.

### Changed

- Settings, Friends is a house. Every friend's cat has a window: lit when they are online, dark with the blind down when not. Open one for messages, signs, a bed to send your cat to, and the rest. Requests wait at the front door. You can also drag your cat to a window.
- "Brought home" moved to Your cat. The recovery key and the choice of friends server moved to Preferences.
- The settings window is a little taller where the screen has room for it.
- The uninstaller removes the installer copy that was left behind in `%LOCALAPPDATA%\@strayapp-updater`.
- The uninstaller keeps your cat and friends unless you choose to delete them. Before, pressing Enter deleted them.
- New look for every window and for the signs on the desktop, drawn in the cat's own pixels, by day and by night. A switch is your cat's head: awake is on, asleep is off. The bundled typeface is Jersey 10.

### Fixed

- The right-click menu on your cat closes with Escape or a click elsewhere.
- A right or middle click on a sign button no longer presses it.
- A friend's reply is no longer lost while your cat is hidden, away or paused.
- Auto visits carry on after "Sleep now" once the cat is woken.
- Names with "&" show correctly in menus. Invite links and Cancel on the invite window work reliably.

- Settings, Friends: "Let in" and "Decline" on a friend request can be clicked. The 0.2.0 download was replaced on 23 December to fix this: if you installed it before then, download it again and install it over the top.

- A friend who was online could show as offline until they restarted Stray. After sleep or a dropped connection the app rejoined but did not announce itself again. The fault was in the friend's app, so both of you need this version.
- Sending a cat or a sign no longer depends on the dot: if you ask for it, it goes out, and you are told when nobody answers.
- Friends could stay unreachable after one failed connection attempt, or after the server closed a channel.
- A network error while the sign-in was being renewed could start a new cat with an empty friends list. The app now waits and tries again.
- A sign-in file Windows cannot open is kept aside instead of being overwritten.
- When a friend removed you while you were writing to them, the Messages window went on to the next friend and your words with it. It now says who left, keeps what you typed on screen and waits until you pick someone.
- Quitting while the first-run window was still open could end in an error message instead of quitting.

### Tested

On one Windows 11 computer. Not tried yet: two real computers, or a laptop that really goes to sleep.

- The unit and integration tests, the attack suite (53 cases) against the relay, and two and three copies of the app against a local copy of the friends service.
- Against the hosted service: reconnecting after a dropped connection, a message, a name and a code change between two throwaway cats.
- An earlier 0.2.0 build installed over 0.1.0, and an uninstall (with the default answer) followed by a new install: friend code, friends and items were still there.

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
