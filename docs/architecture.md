# Architecture

Stray is a small Electron app (the cat), a protocol package that both ends share, a reference relay server, and a package that draws the art from code. This page explains how they fit together. Security is covered separately in [security.md](security.md).

## Packages

```
packages/art        pixel art generator (no dependencies)
packages/protocol   ids, message validation, wire frames, friend codes, host rules, chat text, SQL
packages/relay      reference WebSocket relay, client, simulated cats, attack bot
packages/app        the Electron app
```

| Package           | Imports                                        | Imported by                                     |
| ----------------- | ---------------------------------------------- | ----------------------------------------------- |
| `@stray/art`      | nothing                                        | `@stray/app` (sprites are copied at build time) |
| `@stray/protocol` | nothing                                        | `@stray/relay`, `@stray/app`                    |
| `@stray/relay`    | `@stray/protocol`, `ws`                        | `@stray/app` (`@stray/relay/client` only)       |
| `@stray/app`      | `@stray/protocol`, `@stray/relay/client`, `ws` |                                                 |

There is one list of coats, accessories and items, in `packages/protocol/src/whitelists.ts`. The app, the relay, the bots and the SQL all take their ids from it, and tests fail if the SQL or the drawn sprites disagree with it.

## The app

- `src/main/` is the Electron main process: one transparent, frameless, always-on-top, click-through strip window along the bottom of the primary work area, the tray, the settings, messages and first-run windows, the settings file, the encrypted files (`secrets.ts`) and the log.
- `src/renderer/overlay.ts` runs the world and draws it on a canvas. It ticks only when something animates: at the sprite frame rate while idle (5 fps sitting, 1.5 fps asleep) and at 20 fps while something moves. Identical frames are not redrawn.
- Click-through: the strip ignores the mouse (`setIgnoreMouseEvents(true, { forward: true })`) except while the pointer is over an opaque pixel of a cat or an item. The renderer reads the sprite alpha to decide.
- Pages are served from an `app://` scheme limited to `static/`, `dist/` and `assets/`, so sprite alpha can be read for hit tests without `file://`.
- `src/behaviour/` is the brain: `cat.ts` (home cat), `visitor.ts` (visiting cat), `world.ts` (items, effects, both cats). It is pure TypeScript without Electron or the DOM. Each machine is `step(state, input, env, dt)` and returns the next state and events. Randomness comes from `env.rnd`, so a seed gives the same run, and animation lengths come from the sprite manifests, never from code. Distances are measured in cat sizes, so the cat behaves the same at 96, 144 and 192 px.
- `src/friends/` is the friends layer: `session.ts` (visit rules and receive-side limits), `transport.ts` (the `FriendsTransport` interface), `chat.ts` and `chatLog.ts` (messages), `codes.ts` (what is kept about a friend follows them to a new friend code), `supabase.ts` (the default transport), `simulator.ts` (a scripted friend used only by tests and screenshot runs), `relay/transport.ts` (the relay client wrapped as a transport), `autoVisits.ts`, `invite.ts` (the `stray://add/<code>` parser).

### Home cat

```
  sit --(pause over)--> walk --(arrived)--> sit
   |                     |
   |  pointer near and moving
   |                     v
   +------------------> stare --(pointer far for 1.2 s)--> sit        click --> swipe --> sit
   |
   +--(no interaction for the sleep delay)--> sleep --(pointer near, or click)--> stare / swipe

  commands from the friends session:
  leave --(walked off the nearer edge)--> away --(return with an item)--> drop --> sit
  wake --> sit   (a visitor arrived)
```

From sitting the cat picks walk, nap, groom, glance or sit on, after a pause of 2.5 to 7 s. After staring or swiping it ignores the pointer for 12 seconds, and a resting hand does not count as movement. Stray never reads the keyboard, so "typing" simply means the pointer is still. The two cats keep their centres at least 0.85 sizes apart: a walking home cat stops, and a blocked visitor waits and then gives up on that goal.

### Visitor and world

A visitor spawns at the edge away from the home cat, walks in leaving paw prints, and works through a queue of goals set by the session: knock an item over, steal an item and leave, or just leave. Shooing drops what it carries and makes it bolt off the nearer edge. The world holds the home cat, at most one visitor, floor items and effects. A visit places one to three items; they vanish with a dust puff 90 seconds after the visit, and loot the cat brought home after three minutes.

### Rendering budget

The overlay asks the world whether anything is moving. Moving: 20 fps. Otherwise it sleeps until the next sprite frame, or one second at most.

## Friends and visits

```
 overlay world  <-- WorldCommand --  FriendsSession  -- sendVisit -->  FriendsTransport
 (draws cats)   --- WorldEvent  -->  (rules, timers) <-- onMessage --  (Supabase, relay or simulator)
```

`FriendsSession` runs every incoming message through the protocol's field-by-field parser and the host rules, whatever the transport. Anything invalid, from the wrong side, for another visit or after expiry is dropped and logged.

| Message     | From   | Payload                                                  | Effect                                                      |
| ----------- | ------ | -------------------------------------------------------- | ----------------------------------------------------------- |
| `visit`     | guest  | visitId, from, name, appearance, level                   | the host checks the rules, answers `visit_ok` or `visit_no` |
| `visit_ok`  | host   | visitId                                                  | the guest's cat walks off the edge                          |
| `visit_no`  | host   | visitId, reason (nobody, busy, focus, asleep)            | the guest gets "maybe later"                                |
| `visit_end` | either | visitId, by                                              | the visitor leaves, or the cat comes home                   |
| `mess`      | guest  | visitId, print (paw, fur, scratch, spill), optional x, y | prints appear, or an item is knocked over                   |
| `steal`     | guest  | visitId, item, optional x, y                             | the visitor takes that item and leaves                      |
| `drop`      | guest  | visitId, item, optional x, y                             | the guest put its loot down                                 |
| `shoo`      | host   | visitId                                                  | the guest drops its loot and the visit ends                 |

A guest cannot see the host's screen, so both ends derive the one to three floor items of a visit from the visit id with `itemsForVisit(visitId)`, and the host rejects a `steal` for any other item. A visit lasts 150 seconds; no answer within 10 seconds means "maybe later".

Refusals on the host: not a friend, blocked, that friend's Visits switch off, or do not disturb gives `nobody`; paused gives `focus`; a hidden cat or a visit already on gives `busy`. Friends only is not a setting. Limits per visit and per sender are listed in [security.md](security.md).

### Transports

- **LocalSimulator** is a test fixture. It emits raw broadcasts, so the session's validation runs on every message. Only tests and the `--selftest` and `--capture` runs use it; a person using the app cannot select it.
- **RelayTransport** connects to a relay over WebSocket with the client from `@stray/relay/client`. It sends `hello` (resuming the stored identity), `pet.upsert` (which returns the friend code) and `friend.list`, then waits. On close it reconnects with backoff from 1 s up to 60 s with jitter; `rate_limited` waits 60 s; `bad_token` stops with "failed". The session speaks friend codes and the relay speaks user ids; the transport maps them from `friend.list` and drops anything from a user that is not an accepted friend. Friend requests are explicit: in Settings, Friends, whoever asks stands at the front door, with Let in and Decline.
- **SupabaseTransport** (`src/friends/supabase.ts`) is the default. It signs in anonymously and calls the functions in `packages/protocol/supabase/migrations`. Each friend has two private channels, one per direction, plus a presence channel per cat. The friends list is read every 15 seconds and on changes.

### What a friend is called, and the page they live on

- **Names** (`friends/names.ts`). A friend has up to three: the cat's, the person's own (optional, sent with the friendship) and a nickname kept in the viewer's `settings.json`. Nickname wins over the person's own name. Sentences use `labelOf` ("Niket (Biscuit)"), the name tag and signs on the desktop use `tagOf` ("Niket's Biscuit"), both fall back to the cat's name and never to the friend code. Names from others go through `shownName` first.
- **The house** (`renderer/house.ts`) draws the friends page. It never moves a friend because of who is online, builds a window or an open room again only when something in it changed, and keeps the keyboard where it was.

With "Auto visits" on (the default), the cat visits a random online friend every 6 to 12 minutes, never while it sleeps, a visit is on, or the app is paused.

### Who is online

A cat is online when it is tracked on its own presence channel. realtime-js joins a channel again by itself after sleep or a dropped connection, but it does not repeat `track()`. Version 0.1.0 called it once, so after the first drop that cat looked offline to its friends while its own visits still went out. The app now tracks on every join, opens a channel again when the server closed it, and retries one failed channel without giving up on the rest.

Presence is a hint, not a gate. A message heard from a friend counts as online for two minutes, and a cat or sign the person sends by hand goes out whatever the dot says; if nobody answers, they are told. Only automatic visits need the dot.

### Messages

```
 send_chat --> stray.chat_messages --> chat_sync (friend's app) --> chats.bin on their PC --> ack_chat deletes the row
          \--> "chat" on the channel, no text: come and look
```

The text goes through a table, not a broadcast, for two reasons: the database can enforce friendship, length and rate where a channel policy cannot read a payload; and a friend who is offline still gets it. The nudge only makes it fast. Without it the app looks once a minute, or every 15 seconds while a message of its own is waiting.

Under your own message it says "Waiting for their PC" while the server holds it and "Sent" after that. It does not say "Delivered": the server also deletes a message when the friend switched messages off or unfriended you, and does not say which it was.

The receiving app stores first and acknowledges second, so a crash in between means the message comes again, and a repeated id is dropped. The cat brings a new message as a sign, unless Do not disturb, pause, a hidden cat or that friend's visits switch says no; then it is only counted as unread.

### Keeping your friends

The friends list is on the server and hangs on an anonymous user id. What used to lose it was losing the sign-in:

| Cause                                                                     | What happens now                                                                                |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Network error while the sign-in is renewed: 0.1.0 signed in as a new user | It waits and tries again. A new user is made only when the server says the old one is not valid |
| Uninstalling: the question defaulted to deleting the data                 | It defaults to keeping it, and a new install finds it                                           |
| Windows cannot decrypt the file (a reset password or profile)             | The file is kept aside, Settings says so, and the recovery key brings the cat back              |
| A new computer                                                            | The recovery key                                                                                |

A key is made for every cat and registered in the background, so it also repairs the case where the sign-in is lost and `recovery.bin` is not, without the person doing anything.

Rejected: restoring by friend code or name (friends know both, so anyone could take your cat), an email account (the point of Stray is not needing one), syncing on install by a machine id (it is not a secret, and it does not help on a second computer), and one cat on two computers at once (two hosts for one visit). The key moves the cat instead. The sign-in it moved away from cannot make another cat (a trigger on `stray.pets`), so a name change on the old computer does not leave two.

A relay has none of this: its identity lives in `settings.json` and a lost token is a lost cat.

## Art pipeline

`packages/art` renders every sprite from code into `dist/`. `packages/app/scripts/sync-art.mjs` builds it if needed and copies `dist/cat` and `dist/fx` into the app's git-ignored `assets/` before each build and test run. Frame counts, rates, loops and anchors are read from each `manifest.json`. See [the art README](../packages/art/README.md).

## Packaging

`npm run dist -w @stray/app` bundles with esbuild, then electron-builder produces a per-user NSIS installer and a portable zip in `packages/app/release/`. An `afterPack` hook flips the Electron fuses (see [security.md](security.md)). The installer is not code-signed. `latest.yml` and the `.blockmap` next to it are what installed copies read to update themselves (`src/main/updates.ts`, [security.md](security.md#updates)).

## Footprint

Measured on the unpacked portable build of 0.1.0 (Windows 11, one 1920 x 1080 screen, `Stray.exe --selftest`, the cat idle for 20 seconds): about 340 to 350 MB of working set summed over the four Electron processes (shared pages are counted once per process, so the real figure is lower) and about 0.5 percent CPU. The unpacked folder is 360 MB, of which Electron is almost all; the installer is 123 MB and the zip 155 MB. Starting the build with Chromium's `--disable-gpu` switch, the equivalent of `app.disableHardwareAcceleration()`, saved about 9 percent of memory (312 MB against 344 MB, two runs each) and used slightly more CPU. That is under the 15 percent bar for adopting it, and the screenshots were not byte-identical to the default ones, so hardware acceleration stays on.
