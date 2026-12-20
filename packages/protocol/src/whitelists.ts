// Fixed id lists. Only these ids ever cross the network; the receiving client draws from its
// own copy of the art. This file is the single source of truth for the whole monorepo: the
// relay, the app and the SQL all take their lists from here. supabase/migrations/001_friends.sql
// holds the same lists as SQL arrays, and a test in this package fails if they drift.
//
// The ids match the drawn art in packages/app/assets (the app has a test for that too).
export const ITEMS = ['sock', 'fish', 'key', 'coin', 'mug', 'pen', 'sticky', 'cookie', 'usb', 'duck', 'plant'] as const
export const COATS = ['ginger', 'black', 'cream', 'grey', 'cocoa', 'lilac'] as const
export const PATTERNS = ['plain', 'tabby', 'tuxedo', 'calico', 'spots'] as const
export const EYES = ['green', 'amber', 'blue', 'copper', 'yellow'] as const
export const ACCESSORIES = ['none', 'bandana', 'scarf', 'bell', 'bow', 'crown', 'glasses'] as const
/** What a visiting cat can leave behind. 'spill' is used for a knocked-over item. */
export const PRINTS = ['paw', 'fur', 'scratch', 'spill'] as const
/** Why a host says no to a visit. */
export const REFUSALS = ['nobody', 'busy', 'focus', 'asleep'] as const
/** A sign a friend's cat can carry over. Fixed ids: there is no free text to moderate. */
export const SIGNS = ['break', 'lunch', 'water', 'ping', 'call', 'gg', 'heart', 'bed'] as const
/** The one-tap answers to a sign. */
export const REPLIES = ['yes', 'five', 'later'] as const
/** The broadcast event names, one per message type. */
export const EVENTS = [
  'visit',
  'visit_ok',
  'visit_no',
  'visit_end',
  'steal',
  'drop',
  'shoo',
  'mess',
  'sign',
  'reply'
] as const

export type ItemId = (typeof ITEMS)[number]
export type CoatId = (typeof COATS)[number]
export type PatternId = (typeof PATTERNS)[number]
export type EyesId = (typeof EYES)[number]
export type AccessoryId = (typeof ACCESSORIES)[number]
export type PrintId = (typeof PRINTS)[number]
export type VisitRefusal = (typeof REFUSALS)[number]
export type SignId = (typeof SIGNS)[number]
export type ReplyId = (typeof REPLIES)[number]
export type EventName = (typeof EVENTS)[number]

export function isOneOf<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === 'string' && (list as readonly string[]).includes(v)
}
