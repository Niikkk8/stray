import type { VisitMessage } from './messages.js'
import type { VisitRefusal } from './whitelists.js'

/** A guest may take one item per visit. */
export const MAX_STEALS_PER_VISIT = 1
/** A guest may leave at most this many prints per visit (the relay enforces the same number). */
export const MAX_MESS_PER_VISIT = 30

export interface HostState {
  accepts: 'friends' | 'nobody'
  /** a guest is already here */
  hosting: boolean
  /** this cat is away visiting someone */
  away: boolean
  focusRound: boolean
  bedtime: boolean
  hidden: boolean
  /** the sender is an accepted friend */
  isFriend: boolean
}

/** May a guest come in now? null = yes, else why not. Order follows AgentPet. */
export function refusal(s: HostState): VisitRefusal | null {
  if (!s.isFriend || s.accepts === 'nobody') return 'nobody'
  if (s.focusRound) return 'focus'
  if (s.bedtime) return 'asleep'
  if (s.hosting || s.away || s.hidden) return 'busy'
  return null
}

export interface ActiveVisit {
  visitId: string
  /** user id of the guest */
  guest: string
  startedAt: number
}

/**
 * In-visit messages (steal, drop, shoo, mess) only count while that visit is active, from the
 * right side, and before it expires. Pure: the caller passes the sender (from the channel)
 * and the clock.
 */
export function acceptsInVisit(
  msg: VisitMessage,
  active: ActiveVisit | null,
  senderIsGuest: boolean,
  now: number,
  visitMs: number
): boolean {
  if (!active || msg.visitId !== active.visitId) return false
  if (now - active.startedAt > visitMs) return false
  switch (msg.type) {
    case 'steal':
    case 'drop':
    case 'mess':
      return senderIsGuest
    case 'shoo':
      return !senderIsGuest
    default:
      return false
  }
}
