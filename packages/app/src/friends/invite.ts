// Invite links: stray://add/<friend code>. Pure parsing, no Electron. A link is untrusted input
// from outside the app (a browser, a chat message), so it is parsed with one strict pattern and
// only ever leads to a question the person answers. It never adds a friend by itself.

import { isValidCode } from '@stray/protocol'

export const INVITE_SCHEME = 'stray'
/** Longest argument looked at; a real link is 22 to 30 characters. */
export const MAX_INVITE_LENGTH = 64
/** Only the first few command line arguments are scanned. */
const MAX_ARGS = 20

// lower case, no encoding, no query, no fragment, no credentials; one optional trailing slash,
// which some browsers add
const INVITE = /^stray:\/\/add\/([a-z]{3,7}-[a-z]{3,7}-\d{2})\/?$/

/** The friend code in an invite link, or null for anything else. */
export function parseInviteUrl(arg: unknown): string | null {
  if (typeof arg !== 'string' || arg.length > MAX_INVITE_LENGTH) return null
  const m = INVITE.exec(arg)
  return m && isValidCode(m[1]!) ? m[1]! : null
}

/** The invite in a process command line (first launch or second-instance), or null. */
export function inviteFromArgv(argv: readonly unknown[]): string | null {
  for (const a of argv.slice(0, MAX_ARGS)) {
    const code = parseInviteUrl(a)
    if (code) return code
  }
  return null
}

/** The link to give a friend. The code must already be valid. */
export function inviteLink(code: string): string {
  return `${INVITE_SCHEME}://add/${code}`
}
