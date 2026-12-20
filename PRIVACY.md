# Privacy

Stray is a desktop pet. It does not look at what you do on your computer, and it has no analytics, no crash reporting, no advertising and no accounts. This page lists what the app stores, what it can send, to whom, and how to delete it. It describes the code in this repository; if the two disagree, the code wins and the page is a bug.

## What the app never does

- It takes no screenshots and reads no window titles, files, clipboard or keystrokes. The cat reacts to the pointer position only.
- It sends no telemetry, usage statistics or crash reports. There is no update check and no other background network call.
- It connects to one friends service (below), for your friend code and your friends’ visits. It writes your code or invite link to the clipboard when you click Copy, and never reads it.

## What is stored on your computer

All files are in `%APPDATA%\Stray` (open it from Settings, About).

| File            | Contents                                                                                                                                                                                                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.json` | Your cat's name and look, preferences, your friend code, a random install id, your friends' codes, items your cat brought home, blocked codes, local report notes, and, if you use a relay, the relay address, your relay user id and your relay token (encrypted with Windows DPAPI through Electron `safeStorage`). |
| `log.txt`       | Events of the app (start, connection state, refused messages) with friend codes and short ids; never the relay token. Rotated at 1 MB to `log.1.txt`.                                                                                                                                                                 |

If "Start with Windows" is on, Windows keeps a login item for Stray. If you installed with the installer, Windows also stores the uninstall entry and the registration of the `stray://` link scheme.

## What can leave your computer

Stray connects on first launch, so you have a friend code straight away. The app signs in to a Supabase project anonymously (no email, no password, no name of yours) and keeps that sign-in in an encrypted file in its data folder. The project stores your cat's name, look, level and friend code, your friendships and blocks, and the times of friend requests for two days. Signs and visits pass through private channels that only you and that friend can use, and are not stored by the app. Supabase, as the host, can see your IP address and the time of connections.

If instead you choose your own friends server (Settings, Friends, Advanced), the app opens a WebSocket to the address you entered (default `127.0.0.1:8787`, which is your own machine) and sends:

- on connecting: a request for an identity, or your stored relay user id and token to resume it;
- your cat's name (up to 24 characters), its look (coat, pattern, eyes, accessory, as fixed ids), and a level number;
- friend requests, accepts, declines, removals and blocks, each naming a friend code or relay user id;
- while visiting or being visited: visit messages made of fixed ids and numbers (visit id, item id, print kind, positions as percentages of the screen) and your cat's name.
- when you send a sign or answer one: the sign or answer as a fixed id, and, with a sign, your cat's name and look.

Reminders, including the words you type for them, stay in the settings file on your computer and are never sent.

A friend sees your cat's name and look, and that you are online. A friend you block no longer receives anything from you.

Nothing else is sent. In particular, nothing from your screen.

## What the operator of a relay can see

Whoever runs the relay you point the app at sees what any server sees: your IP address while you are connected, the time of each connection and message, the metadata of the friend graph (who requested, accepted or blocked whom), and the names, looks and visit messages above. The reference relay in this repository stores a hash of your token, your cat's name, look, level and friend code, and the friendships, in one JSON file in its data folder. Its log holds event types, sizes and short id prefixes, and the IP address on three events (a refused connection, an oversized frame, a closed slow reader). Connection counters keyed by IP address live in memory only and are cleared on restart.

The relay does not delete anything on its own: identities, pets and friendships stay in its state file until the operator removes them. Because the relay is run by whoever hosts it, ask that person about their own retention. Today nobody hosts a relay for you; you run one yourself or a friend does.

The Supabase schema in `packages/protocol` is a design that has not been applied to any database, and the app does not use it.

## Delete everything

- In the app: Settings, About, Danger zone, "Delete all my data" (in-window confirmation). It removes your settings, friends, loot and identity from the computer and restarts the first-run window. "Reset my cat" keeps friends and only resets the cat.
- By hand: quit Stray and delete `%APPDATA%\Stray`. The uninstaller asks whether to remove this folder too.
- On the relay: your identity, friendships and cat record stay in the relay's state until its operator deletes them. There is no delete request in the protocol today.

## Changes

Changes to this page are recorded in the [changelog](CHANGELOG.md).
