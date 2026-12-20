// Validation of everything that crosses the IPC boundary from a renderer to the main process.
// Pure: no electron import, so the tests run it directly and both preload scripts bundle it.
// Rules for every parser: unknown keys reject the whole payload, types and ranges are checked,
// strings and arrays are bounded. A parser never throws; it returns null for "reject".

import { ITEMS, REPLIES, SIGNS, isOneOf, normalizeCode, type ItemId, type SignId } from '@stray/protocol'
import type { WorldEvent } from '../behaviour/world'
import {
  FRIEND_ACTIONS,
  MAX_CODE_INPUT,
  NAME_MAX,
  PATCH_KEYS,
  QUIET_MODES,
  REPORT_REASONS,
  parseMinute,
  SIZES,
  SLEEP_MAX,
  SLEEP_MIN,
  parseAddress,
  type FriendAction,
  type ReportReason,
  type Settings
} from '../settings/schema'
import { MAX_REMINDERS, parseReminders } from '../settings/reminders'

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

/** True if the object has only keys from `allowed`. */
function onlyKeys(o: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(o).every((k) => allowed.includes(k))
}

/** The hit-test flag the overlay sends: true while the pointer is over the cat. */
export function parseHit(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

/** An event from the overlay world. Exactly the five the session knows, with exact keys. */
export function parseWorldEvent(v: unknown): WorldEvent | null {
  if (!isObj(v) || typeof v.type !== 'string') return null
  switch (v.type) {
    case 'shooed':
    case 'catAway':
      return onlyKeys(v, ['type']) ? ({ type: v.type } as WorldEvent) : null
    case 'guestGone':
      if (!onlyKeys(v, ['type', 'carrying'])) return null
      if (v.carrying !== null && !isOneOf(ITEMS, v.carrying)) return null
      return { type: 'guestGone', carrying: v.carrying as ItemId | null }
    case 'catHome':
      if (!onlyKeys(v, ['type', 'item'])) return null
      if (v.item !== null && !isOneOf(ITEMS, v.item)) return null
      return { type: 'catHome', item: v.item as ItemId | null }
    case 'catSleep':
      return onlyKeys(v, ['type', 'asleep']) && typeof v.asleep === 'boolean'
        ? { type: 'catSleep', asleep: v.asleep }
        : null
    case 'signReply':
      if (!onlyKeys(v, ['type', 'id', 'reply']) || typeof v.id !== 'string' || v.id.length > 64) return null
      return isOneOf(REPLIES, v.reply) ? { type: 'signReply', id: v.id, reply: v.reply } : null
    case 'reminder':
      if (!onlyKeys(v, ['type', 'id', 'action']) || typeof v.id !== 'string' || v.id.length > 64) return null
      return v.action === 'done' || v.action === 'snooze' ? { type: 'reminder', id: v.id, action: v.action } : null
    default:
      return null
  }
}

/** Whatever a person typed in a friend code field, or a code from a list: the canonical code. */
export function parseCodeArg(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > MAX_CODE_INPUT) return null
  return normalizeCode(v)
}

/** A partial settings update from the settings window. Unknown keys, wrong types or out-of-range values reject it. */
export function parseSettingsPatch(v: unknown): Partial<Settings> | null {
  if (!isObj(v)) return null
  const keys = Object.keys(v)
  if (keys.length === 0 || keys.length > PATCH_KEYS.length || !onlyKeys(v, PATCH_KEYS)) return null
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    const x = v[k]
    switch (k) {
      case 'catName':
        // the validator trims and strips control characters; here only the bound
        if (typeof x !== 'string' || x.length > NAME_MAX * 4) return null
        break
      case 'coat':
      case 'accessory':
        // the id lists are checked by the settings validator; here the shape
        if (typeof x !== 'string' || x.length > 32) return null
        break
      case 'size':
        if (typeof x !== 'string' || !Object.hasOwn(SIZES, x)) return null
        break
      case 'sleepDelaySec':
        if (typeof x !== 'number' || !Number.isFinite(x) || x < SLEEP_MIN || x > SLEEP_MAX) return null
        break
      case 'quietStart':
      case 'quietEnd':
        if (parseMinute(x) === null) return null
        break
      case 'quietMode':
        if (!isOneOf(QUIET_MODES, x)) return null
        break
      case 'friendsSource':
        if (x !== 'relay' && x !== 'supabase') return null
        break
      case 'relayAddress':
        if (typeof x !== 'string' || x.length > 300 || parseAddress(x) === null) return null
        break
      case 'reminders':
        // every entry must be good: a page that sends junk gets nothing changed
        if (!Array.isArray(x) || x.length > MAX_REMINDERS || parseReminders(x).length !== x.length) return null
        break
      default: // the boolean switches
        if (typeof x !== 'boolean') return null
    }
    out[k] = x
  }
  return out as Partial<Settings>
}

export function parseSignArg(v: unknown): { code: string; sign: SignId } | null {
  if (!isObj(v) || !onlyKeys(v, ['code', 'sign'])) return null
  const code = parseCodeArg(v.code)
  return code && isOneOf(SIGNS, v.sign) ? { code, sign: v.sign } : null
}

interface RespondArg {
  id: number
  action: FriendAction
}
export function parseRespond(v: unknown): RespondArg | null {
  if (!isObj(v) || !onlyKeys(v, ['id', 'action'])) return null
  if (typeof v.id !== 'number' || !Number.isSafeInteger(v.id) || v.id < 1) return null
  if (typeof v.action !== 'string' || !(FRIEND_ACTIONS as readonly string[]).includes(v.action)) return null
  return { id: v.id, action: v.action as FriendAction }
}

interface PrefsArg {
  code: string
  allowVisits: boolean
}
export function parsePrefs(v: unknown): PrefsArg | null {
  if (!isObj(v) || !onlyKeys(v, ['code', 'allowVisits'])) return null
  const code = parseCodeArg(v.code)
  return code && typeof v.allowVisits === 'boolean' ? { code, allowVisits: v.allowVisits } : null
}

interface ReportArg {
  code: string
  reason: ReportReason
}
export function parseReport(v: unknown): ReportArg | null {
  if (!isObj(v) || !onlyKeys(v, ['code', 'reason'])) return null
  const code = parseCodeArg(v.code)
  return code && isOneOf(REPORT_REASONS, v.reason) ? { code, reason: v.reason } : null
}

/** Channels that carry no data: anything but nothing is refused. */
export function parseNothing(v: unknown): true | null {
  return v === undefined ? true : null
}

const RESET_KINDS = ['cat', 'all'] as const
type ResetKind = (typeof RESET_KINDS)[number]
interface ResetArg {
  what: ResetKind
  confirmed: true
}
/** Reset and delete need the confirmation the person gave in the window, stated explicitly. */
export function parseReset(v: unknown): ResetArg | null {
  if (!isObj(v) || !onlyKeys(v, ['what', 'confirmed'])) return null
  if (v.confirmed !== true || !isOneOf(RESET_KINDS, v.what)) return null
  return { what: v.what, confirmed: true }
}

interface InviteAnswer {
  add: boolean
}
/** The answer to "Add <code> as a friend?" */
export function parseInviteAnswer(v: unknown): InviteAnswer | null {
  if (!isObj(v) || !onlyKeys(v, ['add']) || typeof v.add !== 'boolean') return null
  return { add: v.add }
}
