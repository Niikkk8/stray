// Plain-language replies shared by the windows that add friends.
import type { AddFriendReply } from '../shared'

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
