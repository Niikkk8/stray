# Stray

A small pixel cat that lives on your Windows desktop and visits your friends.

[![CI](https://github.com/Niikkk8/stray/actions/workflows/ci.yml/badge.svg)](https://github.com/Niikkk8/stray/actions/workflows/ci.yml) [![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

![A black cat called Bean walks in along the bottom of the screen, leaves paw prints and takes a sock. A click, and it drops the sock and runs.](docs/media/visit.gif)

Stray puts a cat along the bottom edge of your screen. It walks, grooms, naps, watches your pointer and swipes when you click it. Give a friend your code and their cat can visit you: it leaves paw prints, knocks things over and steals an item, until you click it and it drops the loot and bolts. It never looks at what is on your screen, and it is free and open source.

![Stray's six coats, and the ginger cat walking](docs/media/cats.png)

## Features

- A cat that behaves on its own: wanders, grooms, naps, glances at the pointer, sleeps when you are away. It sits above the taskbar and the overlay is click-through except over the cat and items.
- Six coats, six accessories, three sizes, your cat's name.
- Friends by code (`otter-comet-42`) or invite link. Visits, paw prints, spilled things and eleven items to steal.
- Signs: your cat's double carries "break?", "lunch?", "drink water" and five more to a friend, who answers with one tap (5 min, yes, later).
- Your friends survive a reinstall, as long as you let the uninstaller keep your data.
- Reminders the cat walks over with: water, stretch, eyes, or your own words, once or repeating. They stay on your computer.
- You are in charge: drag the cat, call it, make it sit, or steer it with Ctrl+Alt+arrows (off by default). Right-click it for the menu.
- Control: a switch per friend, block, report, Do not disturb, quiet hours, pause.
- No account, no telemetry, no screenshots. See [Privacy](#privacy).

## Install

Windows 11, 64 bit. Download from the [Releases page](https://github.com/Niikkk8/stray/releases/latest).

| File                           | What it is                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `Stray-Setup-<version>.exe`    | Installer. Installs for your user only (no administrator rights), adds shortcuts, registers `stray://` invite links, uninstalls cleanly. |
| `Stray-<version>-portable.zip` | The same app in a folder. Unzip anywhere and run `Stray.exe`. Nothing is installed.                                                      |
| `SHA256SUMS.txt`               | Checksums of the files above.                                                                                                            |

### Windows protected your PC

The installer and the app are not code-signed yet, because a signing certificate costs money and a new unsigned file has no reputation with Microsoft SmartScreen. So Windows shows a blue "Windows protected your PC" window the first time you run a file you downloaded. This is expected for this release and says nothing about the contents either way, so check the file yourself:

1. In PowerShell, in the folder you downloaded to, run `Get-FileHash .\Stray-Setup-0.2.0.exe -Algorithm SHA256` (use the file name you downloaded).
2. Compare the hash with the line for that file in `SHA256SUMS.txt` from the same release. If they differ, delete the file.
3. If they match, click "More info" in the blue window, then "Run anyway".

If your Windows has Smart App Control turned on, it blocks unsigned programs outright and offers no "Run anyway". In that case build Stray from source (below), or change the setting in Windows Security if you decide to. The source is public so you can read what you run.

## How friends work

Every cat has a friend code, and you add a friend by typing their code or opening their invite link; they accept, and from then on visits go both ways, unless you switch visits off for that friend, block them or turn on Do not disturb. The app connects to the hosted service (Supabase, with an anonymous sign-in: no account, no email) on first launch and gives you your code. If you reinstall, your friends are still there as long as you let the uninstaller keep your data. You can instead point the app, under Settings, Friends, Advanced, at a relay you run yourself ([`packages/relay`](packages/relay/README.md)).

## Privacy

What leaves your computer: your cat's name and look, your friend code, friend requests, and visits and signs made of fixed ids. Never: screenshots, window titles, files, clipboard, keystrokes or anything else on your screen. No analytics, no crash reports. The full list, what a server operator can see, and how to delete everything is in [PRIVACY.md](PRIVACY.md).

## Build from source

Needs Node 22 or newer and npm. The app runs on Windows 11; the other packages also run on Linux.

```
git clone https://github.com/Niikkk8/stray.git
cd stray
npm ci
npm run build
npm start          # opens the cat and a tray icon
npm run dist       # builds the installer and the portable zip into packages/app/release
```

| Package                                  | What it is                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`packages/app`](packages/app)           | The Electron app: overlay, tray, settings, friends layer.                                            |
| [`packages/protocol`](packages/protocol) | Id lists, message validation, wire frames, friend codes and visit rules shared by the app and relay. |
| [`packages/relay`](packages/relay)       | A reference WebSocket relay, its client, simulated friends and an attack bot.                        |
| [`packages/art`](packages/art)           | The pixel art, generated from code.                                                                  |

## Repository layout

```
packages/app        Electron app (src/, static/, scripts/, installer/, test/)
packages/protocol   shared protocol, plus the Supabase SQL
packages/relay      relay server, client, bots, attack suite
packages/art        sprite generator
docs/               architecture and security notes
scripts/            repository checks (secrets, licences, release)
.github/            CI, release workflow, templates
```

## Security, contributing, licence

- Report vulnerabilities privately, see [SECURITY.md](SECURITY.md). How the app is protected, and what it does not protect against, is in [docs/security.md](docs/security.md).
- Contributions are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). How it fits together: [docs/architecture.md](docs/architecture.md).
- [MIT](LICENSE). The friends schema and visit messages adapt parts of AgentPet (MIT), see [NOTICE](NOTICE).
