# Privacy

Stray is a desktop pet. It does not look at what you do on your computer, and it has no analytics, no crash reporting, no advertising and no accounts. This page lists what the app stores, what it can send, to whom, and how to delete it. It describes the code in this repository; if the two disagree, the code wins and the page is a bug.

## What the app never does

- It takes no screenshots and reads no window titles, files, clipboard or keystrokes. The cat reacts to the pointer position only.
- It sends no telemetry, usage statistics or crash reports. The only thing it does on the network besides the friends service is look for a new version (below).
- It connects to one friends service (below), for your friend code, your friends' visits and your messages to them. It writes your code, invite link or recovery key to the clipboard when you click Copy, and never reads the clipboard.

## What is stored on your computer

All files are in `%APPDATA%\Stray` (open it from Settings, About).

| File                 | Contents                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.json`      | Your cat's name and look, your own name and the names you gave friends, if any, preferences, your friend code, a random install id, your friends' codes and which friendship each belongs to, items your cat brought home, blocked codes, local report notes, and, if you use a relay, the relay address, your relay user id and your relay token (encrypted with Windows DPAPI through Electron `safeStorage`). |
| `online-session.bin` | Your anonymous sign-in to the friends service. Encrypted the same way.                                                                                                                                                                                                                                                                                                                                           |
| `recovery.bin`       | Your recovery key. Encrypted the same way. On the rare computer where Windows cannot encrypt, this file and the sign-in are stored as plain text.                                                                                                                                                                                                                                                                |
| `chats.bin`          | The last 100 messages with each friend, both directions. Encrypted the same way; if Windows cannot encrypt, messages are kept in memory only and are gone when you quit.                                                                                                                                                                                                                                         |
| `*.unreadable`       | A copy of one of the files above that Windows could not decrypt, kept so that nothing is lost by accident.                                                                                                                                                                                                                                                                                                       |
| `log.txt`            | Events of the app (start, connection state, refused messages, how many messages arrived) with friend codes and short ids; never a token, a recovery key or the text of a message. Rotated at 1 MB to `log.1.txt`.                                                                                                                                                                                                |

A downloaded update waits in `%LOCALAPPDATA%\@strayapp-updater`, next to a copy of the installer that the next update is compared with. The uninstaller removes that folder.

If "Start with Windows" is on, Windows keeps a login item for Stray. If you installed with the installer, Windows also stores the uninstall entry and the registration of the `stray://` link scheme.

## What can leave your computer

Stray connects on first launch, so you have a friend code straight away. The app signs in to a Supabase project anonymously (no email, no password) and keeps that sign-in in an encrypted file in its data folder. The project stores:

- your own name, only if you typed one under Settings, Your cat. Friends and cats you asked to be friends with see it. Empty the box and it is deleted there;
- your cat's name, look, level and friend code, your friendships and blocks, and the times of friend requests for two days;
- a SHA-256 hash of your recovery key, not the key. When you use a key, the key itself is sent once over TLS, checked and not stored;
- messages you send, until your friend's app has picked them up (next section);
- if you used a recovery key: that your cat moved away from the old sign-in, and when;
- whether you switched messages off, the times you sent messages and the times you tried a recovery key (for one day, to enforce limits);
- the times you changed your friend code or entered a wrong one, not which code (for one day, to enforce limits), and, if you change your code, the old one next to a block somebody put on you.

Signs and visits pass through private channels that only you and that friend can use, and are not stored by the app. Supabase, as the host, can see your IP address and the time of connections.

### Messages

Messages, your cat's name and your own name if you give one are the only text you type that leaves your computer. You can switch messages off in Settings, Preferences.

- Only accepted friends can write to you, up to 200 characters a message.
- A message is stored on the server until your friend's app picks it up, then deleted there. If nobody picks it up it is deleted after 7 days. That clean-up runs when someone uses messages, not on a timer, so on a quiet day it can be late.
- **They are not end-to-end encrypted.** Traffic is encrypted on the way (TLS), but whoever runs the project can read a message while it waits. Do not send passwords.
- After pick-up the text exists only on the two computers, in `chats.bin`. "Clear messages" deletes your copy, not your friend's.
- Unfriending, blocking or switching messages off deletes what was still waiting.
- Links are shown as plain text and cannot be clicked.

If instead you choose your own friends server (Settings, Preferences), the app opens a WebSocket to the address you entered (default `127.0.0.1:8787`, which is your own machine) and sends:

- on connecting: a request for an identity, or your stored relay user id and token to resume it;
- your cat's name (up to 24 characters), its look (coat, pattern, eyes, accessory, as fixed ids), and a level number;
- your own name, if you gave one;
- friend requests, accepts, declines, removals and blocks, each naming a friend code or relay user id;
- while visiting or being visited: visit messages made of fixed ids and numbers (visit id, item id, print kind, positions as percentages of the screen) and your cat's name.
- when you send a sign or answer one: the sign or answer as a fixed id, and, with a sign, your cat's name and look;
- when you write to a friend: the text of the message and, if it answers a sign, which one. A relay speaks plain `ws://`, so without a tunnel the text is readable on the way.

Reminders, including the words you type for them, stay in the settings file on your computer and are never sent. The same goes for the names you give your friends: only you see them.

A friend sees your cat's name and look, your own name if you gave one, and that you are online. A friend you block no longer receives anything from you.

### Looking for a new version

When it starts, and then once a day, Stray asks github.com for the latest release of this repository. If there is a newer one, the installed app downloads it from GitHub; the portable copy only tells you. If a look fails, it tries again an hour later.

GitHub sees what any website sees: your IP address, the time, your language, and that the request comes from an updater. A download also shows which version you have, because only the parts that changed are fetched. Nothing about you, your cat or your friends is sent, and no id: the updater Stray uses normally makes a random id for every install and sends it along, and Stray switches that off. GitHub's own privacy statement covers what it keeps.

Settings, Preferences, "Keep Stray up to date" turns all of this off. Then you look for new versions yourself.

Nothing else is sent. In particular, nothing from your screen.

## What the operator of a relay can see

Whoever runs the relay you point the app at sees what any server sees: your IP address while you are connected, the time of each connection and message, the metadata of the friend graph (who requested, accepted or blocked whom), and the names, looks and visit messages above. The reference relay in this repository stores a hash of your token, your cat's name, look, level and friend code, your own name if you gave one, the friendships, and messages until they are picked up (7 days at most), in one JSON file in its data folder. Its log holds event types, sizes and short id prefixes, and the IP address on three events (a refused connection, an oversized frame, a closed slow reader). Connection counters keyed by IP address live in memory only and are cleared on restart.

Apart from messages, the relay does not delete anything on its own: identities, pets and friendships stay in its state file until the operator removes them. Because the relay is run by whoever hosts it, ask that person about their own retention. Today nobody hosts a relay for you; you run one yourself or a friend does.

## Delete everything

- In the app: Settings, About, "Delete all my data" (asks first). It deletes your cat, friend code, recovery key, friendships and waiting messages from the friends service, then your settings, sign-in, key, messages and log on this computer, and restarts the first-run window. If the service cannot be reached the app says so, and what is on the server stays there. What stays: an empty anonymous user id in the project's sign-in table, a block someone else put on you, and the times behind the daily limits until they are cleared. "Reset my cat" keeps friends and only resets the cat.
- By hand: quit Stray and delete `%APPDATA%\Stray`. The uninstaller asks whether to remove this folder too, and keeps it unless you say yes. This does not delete anything from the server.
- On a relay: your identity, friendships and cat record stay in the relay's state until its operator deletes them. There is no delete request in the relay protocol today.

## Changes

Changes to this page are recorded in the [changelog](CHANGELOG.md).
