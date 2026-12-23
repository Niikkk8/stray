import type { Appearance } from './appearance.js'
import type { ParseError } from './messages.js'
import type { EventName } from './whitelists.js'

export type FriendAction = 'accept' | 'decline' | 'cancel' | 'remove' | 'block' | 'unblock'
export type RequestStatus = 'sent' | 'accepted' | 'already' | 'not_found' | 'self' | 'limit'
type FriendKind = 'friend' | 'blocked' | 'incoming' | 'outgoing'

export interface FriendRow {
  id: number
  kind: FriendKind
  uid: string
  name: string
  /** the person's name, if they set one and it is for you (friends, and whoever asks you) */
  person?: string
  appearance: Appearance
  level: number
  code: string
  online: boolean
}

export type ErrorCode =
  | ParseError
  | 'bad_frame'
  | 'unknown_op'
  | 'not_authenticated'
  | 'already_authenticated'
  | 'bad_token'
  | 'rate_limited'
  | 'bad_args'
  | 'no_pet'
  | 'bad_code'
  | 'not_allowed'
  | 'bad_channel'
  | 'unknown_visit'
  | 'wrong_state'
  | 'wrong_role'
  | 'visit_busy'
  | 'not_found'
  | 'self_channel'

export type Reply =
  ({ id?: string; ok: true } & Record<string, unknown>) | { id?: string; ok: false; error: ErrorCode; retryMs?: number }

export type Push =
  | { push: 'msg'; channel: string; from: string; event: EventName; payload: Record<string, unknown> }
  | { push: 'friends' }
  /** a chat message waits: fetch it with chat.sync */
  | { push: 'chat' }
