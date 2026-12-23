# @stray/relay

A small WebSocket relay for Stray, a client for it, simulated cats and an attack bot.

It is a reference implementation and a test tool, not a production service. It runs on one machine, keeps its state in one JSON file and speaks plain `ws://`. Every rule the Supabase design needs (see [the protocol package](../protocol/README.md)) is enforced here in TypeScript, so the rules can be tested without a database. It does not run the SQL, and nothing here talks to Supabase.

## Run it

Node 22. After `npm ci` at the repository root:

| Command                                        | What it does                                                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm start`                                    | Builds and starts the relay on `127.0.0.1:8787`. Options `--host`, `--port`, `--data`, or `STRAY_RELAY_HOST`, `STRAY_RELAY_PORT`, `STRAY_RELAY_DATA`.                     |
| `npm run bots -- --friend-code otter-comet-42` | Starts 3 simulated cats (`--count N`, `--seed N`, `--speed N`, `--url ws://...`). They befriend that code, then visit, wander, steal, drop, get shooed and answer visits. |
| `npm run owner-sim`                            | Stands in for the app: accepts friends, answers visits, shoos thieves, prints its friend code.                                                                            |
| `npm run dev:all`                              | Relay and bots in one process over a real WebSocket. Prints the bots' friend codes.                                                                                       |
| `npm run codes`                                | Prints the friend codes the running relay knows (reads `data/admin-token`).                                                                                               |
| `npm run attack`                               | Runs the adversarial bot and prints a table of attack, expected result, actual result.                                                                                    |
| `npm test`                                     | Builds, then runs the `node:test` suite.                                                                                                                                  |

The root `package.json` forwards `start:relay`, `bots` and `attack`. `GET /health` returns uptime, connection count and counters, no user data.

The relay refuses to bind to a non-loopback address unless you pass `--i-know-there-is-no-tls`. The flag adds no encryption: use an address inside an encrypted tunnel such as Tailscale, and read [docs/security.md](../../docs/security.md) first.

State lives in `data/` (git-ignored): `state.json`, `admin-token`, `bots.json` and `logs/`. The admin token guards `GET /admin/codes`; it is created with mode 0600, which Windows ignores, so keep `data/` inside your own user profile.

## Layout

```
src/server   relay.ts (rules), chat.ts (messages), visits.ts (visit state), limits.ts, store.ts, log.ts, server.ts (transport)
src/client   RelayClient, exported as @stray/relay/client and used by the app
src/bots     simulated cats
src/attack   the adversarial bot
src/test     tests
```

## Wire format

One WebSocket, UTF-8 text frames, each a JSON object of at most 2048 bytes. A bigger frame closes the connection with 1009; binary frames are refused; a connection that has not completed `hello` after 10 s is closed (1008).

Requests carry an optional `id` (string up to 32 characters, or integer) that is echoed in the reply, an `op`, and the op's arguments. Unknown ops give `unknown_op`; any key an op does not list gives `bad_args`.

```json
{ "id": "7", "op": "friend.request", "code": "otter-comet-42" }
{ "id": "7", "ok": true, "status": "sent" }
{ "id": "7", "ok": false, "error": "rate_limited", "retryMs": 60000 }
```

The server also pushes frames with no id. `from` is set by the server from the authenticated connection; a visit whose payload `from` differs from the sender is rejected.

```json
{ "push": "msg", "channel": "pet:<host uid>", "from": "<sender uid>", "event": "steal", "payload": { "visitId": "v1", "item": "fish" } }
{ "push": "friends" }
{ "push": "chat" }
```

`friends` means the list changed or a friend went on or offline; fetch `friend.list`. `chat` means a message waits; fetch `chat.sync`. The push carries no text.

| op               | arguments                                                                          | reply                                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`          | none for a new identity, or `token` (and optionally `uid`) to resume               | `{ uid, token, resumed: false }` (the token is shown once) or `{ uid, resumed: true }`                                                                                              |
| `ping`           | none                                                                               | `{ pong: true }`, works before `hello`                                                                                                                                              |
| `pet.upsert`     | `name`, `appearance`, `level`                                                      | `{ code }`; the code is made on the first call and kept                                                                                                                             |
| `pet.person`     | `name`: text, `""` to delete it, `null` to only ask                                | `{ name }`: what is stored, or `null`. Your own name, next to the cat's. Friends read it as `person` in `friend.list`, and so does whoever you sent a request to                    |
| `pet.newcode`    | none                                                                               | `{ status, code }`: `ok` with the new code, or `limit` (3 a day). The old code stops working, requests waiting for your answer are dropped, friends and blocks stay                 |
| `friend.request` | `code`                                                                             | `{ status }`: `sent`, `accepted`, `already`, `not_found` (also when you are blocked), `self`, `limit`                                                                               |
| `friend.respond` | `friendId`, `action` (`accept`, `decline`, `cancel`, `remove`, `block`, `unblock`) | `{}` or `not_found` / `not_allowed`                                                                                                                                                 |
| `friend.list`    | none                                                                               | `{ friends: [{ id, kind, uid, name, appearance, level, code, online }] }` where `kind` is `friend`, `incoming`, `outgoing` or `blocked`; `online` is only true for accepted friends |
| `send`           | `channel` (`pet:<uid>`), `event`, `payload`                                        | `{ delivered }`: how many connections of that cat got it; 0 means offline, nothing is queued                                                                                        |
| `chat.send`      | `to` (uid), `text`, optional `about` (a sign id)                                   | `{ status, sentId }`: `sent`, `bad`, `not_friend` (also when you are blocked), `off`, `limit`, `full`. `sentId` only when sent                                                      |
| `chat.sync`      | none                                                                               | `{ messages: [{ id, from, text, about, at }], waiting: [id] }`: what waits for you (oldest 100), and which of yours still wait                                                      |
| `chat.ack`       | `ids` (up to 200)                                                                  | `{}`; deletes those messages, only ones addressed to you                                                                                                                            |
| `chat.set`       | `on` (boolean)                                                                     | `{}`; off refuses new messages and deletes waiting ones                                                                                                                             |

Each cat has one channel, `pet:<uid>`. There is no subscribe op: everything addressed to your uid is pushed to you. You may send to a channel only if it is your own or an accepted, not blocked friend's. The message events and their payloads are in [docs/architecture.md](../../docs/architecture.md); the relay rebuilds every payload from its whitelisted fields before forwarding, so nothing extra can travel. `x` and `y` are optional numbers clamped to 0..100.

Errors: `bad_frame`, `unknown_op`, `not_authenticated`, `already_authenticated`, `bad_token`, `rate_limited`, `bad_args`, `no_pet`, `bad_code`, `not_allowed`, `bad_channel`, `unknown_event`, `bad_payload`, `extra_field`, `bad_visit_id`, `bad_from`, `bad_name`, `bad_appearance`, `bad_level`, `bad_reason`, `bad_by`, `bad_item`, `bad_print`, `bad_position`, `unknown_visit`, `wrong_state`, `wrong_role`, `visit_busy`, `not_found`, `self_channel`. Clients should treat an unknown error as a failure and not retry blindly.

The limits (defaults in `src/server/config.ts`) are listed in [docs/security.md](../../docs/security.md).

## Limits to know

- One JSON file with atomic writes: fine for a laptop and tens of cats, not for thousands.
- Plain `ws://`, so anyone on the path can read and alter traffic, including the token sent at `hello`.
- Identity is an anonymous uid plus a secret token. Lose the token, lose the identity.
- There is no recovery key on a relay: a lost token is a lost cat.
- Counters live in memory and reset on restart, except the daily friend-request count and the chat counts.
