# @stray/protocol

The single source of truth for what Stray's apps and relay may say to each other: id lists, message validation, wire frames, friend codes, host rules and a draft Supabase schema. The app and the relay import this package; nothing is copied. The schema and visit messages are adapted from AgentPet (MIT), see [NOTICE](../../NOTICE).

```
npm test -w @stray/protocol     # tsc, then node --test
```

## What it defines

- **Appearance.** Exactly four keys, `coat` (ginger, black, cream, grey, cocoa, lilac), `pattern`, `eyes` and `accessory` (none, bandana, scarf, bell, bow, crown, glasses), each a whitelisted id from `src/whitelists.ts`. The cat name is the only free text (1 to 24 characters, no control characters). Patterns and eyes are part of the protocol but not drawn yet; the app always sends `tabby` and `green`.
- **Friend code.** Two words from a curated list of 1024 (`src/words.ts`) and two digits, lower case, hyphen separated: `otter-comet-42`. About 1e8 codes (26.7 bits). A code is not a credential: it only lets someone ask to be your friend. `generateCode(rand)` takes an injected random source; `normalizeCode()` ignores case and accepts spaces, underscores or hyphens as separators. An invite link is `stray://add/<code>`.
- **Messages.** `visit`, `visit_ok`, `visit_no`, `visit_end`, `steal`, `drop`, `shoo` and `mess`, each checked field by field; a bad or extra field rejects the whole message. The shapes are in [docs/architecture.md](../../docs/architecture.md). `itemsForVisit(visitId)` gives the one to three items on the host's floor, identical on both ends.
- **Wire frames** for the relay (`src/frames.ts`) and the error codes `parseMessage(event, payload)` returns as `{ ok: true, msg }` or `{ ok: false, error }`.
- **Host rules.** `refusal()` decides whether a visit is allowed (not a friend, focus, bedtime, busy) and `acceptsInVisit()` allows `steal`, `drop` and `mess` only from the guest and `shoo` only from the host, for the active visit and before it expires. A visit lasts 150 seconds.

## The Supabase schema (draft)

`supabase/migrations/001_friends.sql` describes one way to host the same rules on Supabase: anonymous sign-in, a `stray` schema with `pets`, `friendships` and `friend_request_log`, row level security, functions for friend requests, and a private Realtime channel `pet:<uid>` that only that user and accepted friends may join. A test compares its id lists with the TypeScript lists.

It has not been applied to any database, and the row level security and Realtime policies are untested. The header of the file lists the dashboard settings it assumes and how to roll it back. The app does not use it: the only networked transport today is the relay in [`@stray/relay`](../relay/README.md), which re-implements these rules in TypeScript.

## Who a message is from, on Supabase

The sender is the channel it arrived on, never the payload. Each direction of a friendship has its own private channel, `pet:<from>:<to>`, that only `<from>` may write to and only the two may read, so a friend cannot speak as another friend. `pet:<uid>` carries presence only, and only that user may write to it. What the database cannot check is the shape of a payload, so the receiving app validates every message. See [docs/security.md](../../docs/security.md).
