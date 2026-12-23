# @stray/protocol

The single source of truth for what Stray's apps and relay may say to each other: id lists, message validation, wire frames, friend codes, host rules, chat text, recovery keys and the Supabase schema. The app and the relay import this package; nothing is copied. The schema and visit messages are adapted from AgentPet (MIT), see [NOTICE](../../NOTICE).

```
npm test -w @stray/protocol     # tsc, then node --test
```

## What it defines

- **Appearance.** Exactly four keys, `coat` (ginger, black, cream, grey, cocoa, lilac), `pattern`, `eyes` and `accessory` (none, bandana, scarf, bell, bow, crown, glasses), each a whitelisted id from `src/whitelists.ts`. The cat name (1 to 24 characters, no control characters) and chat messages are the only free text. Patterns and eyes are part of the protocol but not drawn yet; the app always sends `tabby` and `green`.
- **Friend code.** Two words from a curated list of 1024 (`src/words.ts`) and two digits, lower case, hyphen separated: `otter-comet-42`. About 1e8 codes (26.7 bits). A code is not a credential: it only lets someone ask to be your friend. `generateCode(rand)` takes an injected random source; `normalizeCode()` ignores case and accepts spaces, underscores or hyphens as separators. An invite link is `stray://add/<code>`.
- **Messages.** `visit`, `visit_ok`, `visit_no`, `visit_end`, `steal`, `drop`, `shoo` and `mess`, each checked field by field; a bad or extra field rejects the whole message. The shapes are in [docs/architecture.md](../../docs/architecture.md). `itemsForVisit(visitId)` gives the one to three items on the host's floor, identical on both ends.
- **Chat text** (`src/chat.ts`): 1 to 200 characters, no control, zero-width or direction characters. The limits here and in the SQL are compared by a test.
- **Recovery key** (`src/recoveryKey.ts`): 28 characters of Crockford base32, 140 bits. A credential, unlike a friend code; the server stores its SHA-256.
- **Wire frames** for the relay (`src/frames.ts`) and the error codes `parseMessage(event, payload)` returns as `{ ok: true, msg }` or `{ ok: false, error }`.
- **Host rules.** `refusal()` decides whether a visit is allowed (not a friend, focus, bedtime, busy) and `acceptsInVisit()` allows `steal`, `drop` and `mess` only from the guest and `shoo` only from the host, for the active visit and before it expires. A visit lasts 150 seconds.

## The Supabase schema

`supabase/migrations` is what the app runs against. Run the files in order, each as a whole, in the SQL editor. All are idempotent and have a rollback at the end.

- `001_friends.sql`: a `stray` schema with `pets`, `friendships` and `friend_request_log`, row level security, functions for friend requests, and the policies for private Realtime channels. Its header lists the dashboard settings it assumes.
- `002_chat_and_restore.sql`: messages (`send_chat`, `chat_sync`, `ack_chat`, `set_chat`), the recovery key (`set_recovery_key`, `restore_cat`, `cat_state`) and `forget_me`. It adds tables and functions, and takes away the right to write to 001's tables directly. **Run it before you publish an app that needs it.** Its tables have no grant and no policy: only the functions touch them. An app on a project without it still works; messages and recovery keys show as unavailable.
- `003_change_code.sql`: `change_friend_code`, and a lockout for wrong friend codes in `send_friend_request`. It also replaces `restore_cat` and `forget_me`, so run it again if 002 is ever run again. An app on a project without it still works; changing the code shows as unavailable.
- `004_person_name.sql`: `set_person_name` and `friends_list`, which is `friends_overview` plus the name a person gave themselves. The old functions stay for older apps. It also replaces `forget_me`, so run it again if 002 or 003 is ever run again. An app on a project without it still works; friends see the cat's name only.

`test/sql.test.ts` and `test/code.test.ts` run them on a local Postgres (PGlite) and check the rules as different users. PGlite is not Supabase: Realtime's own behaviour is checked by hand with `npm run live -w @stray/app`.

## Who a message is from, on Supabase

The sender is the channel it arrived on, never the payload. Each direction of a friendship has its own private channel, `pet:<from>:<to>`, that only `<from>` may write to and only the two may read, so a friend cannot speak as another friend. `pet:<uid>` carries presence only, and only that user may write to it. What the database cannot check is the shape of a payload, so the receiving app validates every message. See [docs/security.md](../../docs/security.md).
