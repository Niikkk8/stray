# Security policy

## Reporting a vulnerability

Please report privately, not in a public issue. Use GitHub's private vulnerability reporting: on the repository page, open the Security tab and choose "Report a vulnerability". Include what you found, how to reproduce it, and the version or commit.

This is a solo-maintained project. You will get an acknowledgement within 7 days and, for a confirmed issue, a fix or a plan within 30 days. If it needs longer I will say so. Please give me that time before you publish; I will credit you in the release notes if you want.

## Supported versions

Only the latest release and the `main` branch receive fixes. The project is pre-1.0.

## In scope

- The desktop app (`packages/app`): window and IPC hardening, anything that lets a page, a friend or the relay run code, read files or the screen, or learn the relay token.
- The wire protocol and validation (`packages/protocol`): anything that lets a message get past the whitelist, forge a sender or break the visit rules.
- The relay (`packages/relay`) as a reference implementation: limit bypasses, authentication bypass, state corruption, log leaks.
- The Supabase SQL (`packages/protocol/supabase/migrations`): a policy or function that lets a user read or write what the design says they cannot, for example reading someone else's messages, writing to a stranger, or taking over a cat without its recovery key.

## Out of scope

- The relay running on a non-loopback address without TLS: this is documented and refused by default.
- Attacks that need an attacker already running code as the owner's Windows user (see "What we do not protect against" in `docs/security.md`).
- A friend who stays within the documented rate limits being annoying, in signs, visits or messages. Block, the messages switch and Do not disturb are the answer.
- The operator of the server reading a message that waits for pick-up. Messages are not end-to-end encrypted, and [PRIVACY.md](PRIVACY.md) says so.
- Someone who has your recovery key. It is a credential: whoever holds it can move your cat to their computer.
- Denial of service by volume against a relay you run on your own machine.
- Findings in build-time dependencies that are not reachable from this repo's own files.
- Social engineering, physical access, and vulnerabilities in Electron or Windows themselves (report those upstream).

## No bug bounty

There is no bounty and no payment. Credit and a thank-you only.

The threat model, what each layer enforces and what is not protected is in [docs/security.md](docs/security.md).
