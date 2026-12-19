# Architecture

Stray is a small Electron app (the cat), a protocol package that both ends share, a reference relay server, and a package that draws the art from code. This page explains how they fit together. Security is covered separately in [security.md](security.md).

## Packages

```
packages/art        pixel art generator (no dependencies)
packages/protocol   ids, message validation, wire frames, friend codes, host rules, draft SQL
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

- `src/main/` is the Electron main process: one transparent, frameless, always-on-top, click-through strip window along the bottom of the primary work area, the tray, the settings and first-run windows, the settings file and the log.
- `src/renderer/overlay.ts` runs the world and draws it on a canvas. It ticks only when something animates: at the sprite frame rate while idle (5 fps sitting, 1.5 fps asleep) and at 20 fps while something moves. Identical frames are not redrawn.
- Click-through: the strip ignores the mouse (`setIgnoreMouseEvents(true, { forward: true })`) except while the pointer is over an opaque pixel of a cat or an item. The renderer reads the sprite alpha to decide.
- Pages are served from an `app://` scheme limited to `static/`, `dist/` and `assets/`, so sprite alpha can be read for hit tests without `file://`.
- `src/behaviour/` is the brain: `cat.ts` (home cat), `visitor.ts` (visiting cat), `world.ts` (items, effects, both cats). It is pure TypeScript without Electron or the DOM. Each machine is `step(state, input, env, dt)` and returns the next state and events. Randomness comes from `env.rnd`, so a seed gives the same run, and animation lengths come from the sprite manifests, never from code. Distances are measured in cat sizes, so the cat behaves the same at 96, 144 and 192 px.
- `src/friends/` is the friends layer: `session.ts` (visit rules and receive-side limits), `transport.ts` (the `FriendsTransport` interface), `simulator.ts` (a pretend friend), `relay/transport.ts` (the relay client wrapped as a transport), `autoVisits.ts`, `invite.ts` (the `stray://add/<code>` parser).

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
 (draws cats)   --- WorldEvent  -->  (rules, timers) <-- onMessage --  (LocalSimulator or RelayTransport)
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

- **LocalSimulator** plays a pretend friend on the same machine. It emits raw broadcasts, so the session's validation runs on every message. It is the default friends source, and the app opens no network connection with it.
- **RelayTransport** connects to a relay over WebSocket with the client from `@stray/relay/client`. It sends `hello` (resuming the stored identity), `pet.upsert` (which returns the friend code) and `friend.list`, then waits. On close it reconnects with backoff from 1 s up to 60 s with jitter; `rate_limited` waits 60 s; `bad_token` stops with "failed". The session speaks friend codes and the relay speaks user ids; the transport maps them from `friend.list` and drops anything from a user that is not an accepted friend. Friend requests are explicit: Settings, Friends lists incoming requests with Accept and Decline.
- **Supabase.** `src/friends/supabase.ts` is a stub: every call throws "not configured". The SQL in `packages/protocol/supabase/migrations/001_friends.sql` is a design that has not been run against a database. See [the protocol README](../packages/protocol/README.md).

With "Auto visits" on (the default), a pretend friend drops in every 3 to 8 minutes in simulator mode, and in both modes the cat visits a random online friend every 6 to 12 minutes, never while it sleeps, a visit is on, or the app is paused.

## Art pipeline

`packages/art` renders every sprite from code into `dist/`. `packages/app/scripts/sync-art.mjs` builds it if needed and copies `dist/cat` and `dist/fx` into the app's git-ignored `assets/` before each build and test run. Frame counts, rates, loops and anchors are read from each `manifest.json`. See [the art README](../packages/art/README.md).

## Packaging

`npm run dist -w @stray/app` bundles with esbuild, then electron-builder produces a per-user NSIS installer and a portable zip in `packages/app/release/`. An `afterPack` hook flips the Electron fuses (see [security.md](security.md)). The installer is not code-signed.

## Footprint

Measured on the unpacked portable build of 0.1.0 (Windows 11, one 1920 x 1080 screen, `Stray.exe --selftest`, the cat idle for 20 seconds): about 340 to 350 MB of working set summed over the four Electron processes (shared pages are counted once per process, so the real figure is lower) and about 0.5 percent CPU. The unpacked folder is 360 MB, of which Electron is almost all; the installer is 123 MB and the zip 155 MB. Starting the build with Chromium's `--disable-gpu` switch, the equivalent of `app.disableHardwareAcceleration()`, saved about 9 percent of memory (312 MB against 344 MB, two runs each) and used slightly more CPU. That is under the 15 percent bar for adopting it, and the screenshots were not byte-identical to the default ones, so hardware acceleration stays on.
