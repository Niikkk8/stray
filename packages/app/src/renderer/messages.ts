// Plain-language replies shared by the windows.
import type { ChatSendStatus } from '../friends/transport'
import type { ReportReason } from '../settings/schema'
import type { AddFriendReply, RestoreReply } from '../shared'

const FORMAT = 'That does not look like a code. It is two words and two digits, like otter-comet-42.'

export function addFriendMessage(res: AddFriendReply, relay: boolean): string {
  if (res.ok) return relay ? `Request sent to ${res.code}. They need to accept.` : `Added ${res.code}.`
  switch (res.reason) {
    case 'self':
      return 'That is your own code.'
    case 'already':
      return 'Already a friend.'
    case 'blocked':
      return 'You blocked that code. Unblock it first.'
    case 'full':
      return 'Friend list is full.'
    case 'not_found':
      return 'No cat has that code.'
    case 'limit':
    case 'rate_limited':
      return 'Too many requests. Try again later.'
    case 'offline':
      return 'Not connected to the friends server yet.'
    default:
      return FORMAT
  }
}

export const REASON_LABEL: Record<ReportReason, string> = {
  spam: 'Spam',
  annoying: 'Annoying',
  bad_name: 'Bad name',
  other: 'Other'
}

/** Why a message did not go, by the status the server or the app gave. */
export const SEND_FAILED: Partial<Record<ChatSendStatus, string>> & { error: string } = {
  not_friend: 'Not sent. You are not friends any more.',
  off: 'Not sent. They have messages switched off.',
  limit: 'Not sent. That was a lot of messages, wait a minute.',
  full: 'Not sent. 50 of your messages are waiting for them already.',
  offline: 'Not sent. No connection.',
  unavailable: 'Not sent. This friends server does not have messages.',
  bad: 'Not sent. The server did not take this text.',
  error: 'Not sent.'
}

/** What happened to a recovery key somebody typed. */
export function restoreMessage(r: RestoreReply): string {
  switch (r) {
    case 'ok':
      return 'Your cat is back, and so are its friends.'
    case 'bad':
      return 'That does not look like a recovery key. It has seven groups of four letters and digits.'
    case 'not_found':
      return 'No cat has that key. If you made a newer key, only that one works.'
    case 'limit':
      return 'Too many tries. Wait an hour.'
    case 'unavailable':
      return 'This friends server does not have recovery keys.'
    default:
      return 'Not connected to the friends server. Try again in a moment.'
  }
}
