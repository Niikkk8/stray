# Contributing

Thanks for taking a look. Bug reports, art, fixes and small features are welcome. For anything larger than a fix, open an issue first so we can agree on the shape before you write it.

## Setup

You need Node 22 or newer and npm. The app targets Windows 11; everything else (protocol, relay, art, most of the app's tests) also runs on Linux.

```
git clone https://github.com/Niikkk8/stray.git
cd stray
npm ci
npm run build
npm start          # opens the cat and a tray icon
```

## Commands

Run these from the repository root.

| Command                                   | What it does                                                       |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `npm run build`                           | Builds every package.                                              |
| `npm run typecheck`                       | Type-checks the protocol, relay and app.                           |
| `npm run lint`                            | ESLint (flat config, typescript-eslint recommended).               |
| `npm run format`, `npm run format:check`  | Prettier: write, or only check.                                    |
| `npm test`                                | Runs the tests of every package.                                   |
| `npm run attack`                          | Runs the attack bot against a relay and prints the table.          |
| `npm run check:secrets`, `check:licenses` | Scan tracked files for secrets and personal paths; check licences. |
| `npm run audit:prod`                      | `npm audit` for production dependencies.                           |
| `npm run check`                           | Lint, format check, typecheck and tests in one go.                 |

Before you open a pull request, `npm run check` and `npm run check:secrets` should pass.

## How the packages depend on each other

```
art        (no dependencies)
protocol   (no dependencies)
relay      depends on protocol
app        depends on protocol and relay (the client only); copies sprites from art
```

Anything both the app and the relay must agree on lives in `packages/protocol`: id lists, message shapes, limits on field values, friend codes. Never copy it into another package. The architecture is described in [docs/architecture.md](docs/architecture.md).

## Adding a coat, an accessory or an item

Draw it in `packages/art`, add its id to `packages/protocol/src/whitelists.ts` (and the matching list in the SQL), and add a label in the app. The steps and code samples are in [packages/art/README.md](packages/art/README.md#adding-a-coat-an-accessory-or-an-item). The tests fail if the lists and the drawn sprites disagree, so a forgotten step shows up immediately.

## Tests

Tests use Node's built-in runner (`node:test`) and `node:assert/strict`. There is no mocking library.

- Time is injected. Behaviour code takes `dt` and a seeded random source, and the friends layer takes a clock, so tests run on a fake clock and never sleep for real.
- The relay tests start a real server on port 0 and talk to it with the real client. The attack suite does the same with hostile frames.
- The app tests bundle `test/*.test.ts` with esbuild and run them without Electron. Anything that needs Electron itself is checked by `npm run selftest`.
- A bug fix comes with a test that fails without it. A new rule in `packages/protocol` needs a test for the accepted and the rejected case.

## Code style

Strict TypeScript. No `any` without a comment that says why. Prettier decides formatting and ESLint the rest; do not disable a rule without a comment that gives the reason. Prefer small pure functions and keep Electron-specific code in `packages/app/src/main`.

Copy that users read (settings text, errors, docs) is plain and short, with no hype and no em dashes.

## Commits and pull requests

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `fix(relay): refuse a frame over the size limit`, `feat(app): quiet hours`, `docs: ...`, `test: ...`, `chore: ...`. Keep commits small and each one building.

A pull request needs:

- a description of what changed and why, linked to an issue when there is one;
- tests for behaviour changes;
- `npm run check` passing;
- an entry under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice;
- no new dependency unless it earns its place. Production dependencies are pinned to exact versions, and `npm run check:licenses` must still pass.

## Security

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).

## Conduct

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Releasing

A release is a tag. Bump the version in every `package.json` and in `APP_VERSION` (`packages/app/src/brand.ts`), move the "Unreleased" notes in [CHANGELOG.md](CHANGELOG.md) under the new version, run `npm run release:check`, merge, then push the tag `vX.Y.Z`. The Release workflow builds on Windows, runs the tests, and creates a **draft** GitHub release with the installer, the portable zip, `SHA256SUMS.txt`, and `latest.yml` and the `.blockmap` for the updater. Install the draft on a clean Windows machine, then publish it by hand. The installer is not code-signed, so Windows will show a SmartScreen warning on the first run.

Publishing the draft is the moment every installed copy updates itself, within about a day, so:

- Publish it as the latest release, not as a pre-release. The updater sees neither drafts nor pre-releases.
- Keep all the files on it, and do not replace one: `latest.yml` holds the installer's checksum. Leave older releases up; an update is compared with the `.blockmap` of the version it starts from.
- A bad release cannot be taken back from computers that have it. Publish a higher version with the fix.
