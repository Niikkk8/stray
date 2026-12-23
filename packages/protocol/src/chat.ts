// Chat text between friends: the only free text in Stray that a person types and sends.
// The same limits are in supabase/migrations/002_chat_and_restore.sql and a test compares them.

/** Longest message, in characters as a person counts them (code points, like char_length in SQL). */
export const CHAT_MAX = 200
/** Messages one person may send in a minute and in a day. The server counts, not the app. */
export const CHAT_PER_MIN = 10
export const CHAT_PER_DAY = 200
/** Messages that may wait for one friend from one sender. */
export const CHAT_WAITING_MAX = 50
/** A message nobody picked up is deleted after this many days. */
export const CHAT_KEEP_DAYS = 7

export type ChatStatus = 'sent' | 'bad' | 'not_friend' | 'off' | 'limit' | 'full'

/** A message waiting on the server for its reader. */
export interface ChatIncoming {
  id: number
  /** user id of the sender, stamped by the server */
  from: string
  text: string
  /** the sign this answers, if any */
  about: string | null
  at: number
}

/** What one look at the server returns. */
export interface ChatBox {
  messages: ChatIncoming[]
  /** ids of your own messages that the friend's app has not picked up yet */
  waiting: number[]
}

// Control characters, zero-width characters and direction overrides: they hide or reorder text.
// The zero-width joiner and non-joiner stay, emoji and several scripts need them.
const HIDDEN = '\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u200b\\u200e\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff'
const HIDDEN_ALL = new RegExp(`[${HIDDEN}]`, 'g')
const HIDDEN_ANY = new RegExp(`[${HIDDEN}]`)

/** What a person typed -> the text to send, or null if nothing sendable is left or it is too long. */
export function cleanChatText(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > CHAT_MAX * 10) return null
  const t = input.replace(/\s+/g, ' ').replace(HIDDEN_ALL, '').trim()
  return isChatText(t) ? t : null
}

/** Text from the network: accepted as it is or not at all. */
export function isChatText(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > CHAT_MAX * 2) return false
  const n = [...v].length
  return n >= 1 && n <= CHAT_MAX && v.trim() === v && !HIDDEN_ANY.test(v) && !/\p{Cs}/u.test(v)
}

/** Longest name of a cat or a person that is shown, in code points. */
export const SHOWN_NAME_MAX = 24
/**
 * A name as the server hands it out, of a cat or of its person -> what to show. The database checks only its
 * length, so a changed app can store line breaks, direction overrides or nothing visible. Empty when nothing is
 * left: the app has words for that, and they are never the friend code.
 */
export function shownName(v: unknown): string {
  if (typeof v !== 'string') return ''
  return [...v.replace(/\s+/g, ' ').replace(HIDDEN_ALL, '')].slice(0, SHOWN_NAME_MAX).join('').trim()
}
