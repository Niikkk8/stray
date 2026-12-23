// Settings shape, defaults and validation. Pure: the store (main process) does the file IO.
// validateSettings never throws: each bad or missing field falls back to its default, so a
// hand-edited or half-written file can never stop the app from starting.

import {
  ACCESSORIES,
  COATS,
  ITEMS,
  isOneOf,
  isValidCode,
  normalizeCode,
  shownName,
  type AccessoryId,
  type CoatId,
  type ItemId
} from '@stray/protocol'
import { isFriendKey, type CodeMoves } from '../friends/codes'
import { parseReminders, type Reminder } from './reminders'

export const SIZES = { small: 96, medium: 144, large: 192 } as const
export type SizeId = keyof typeof SIZES
export const NAME_MAX = 20
const MAX_FRIENDS = 50
export const MAX_LOOT = 50
/** 0.1.0's built-in friend. What it left behind is dropped. */
const RETIRED_PRETEND_FRIEND = 'noodle-pickle-47'
/** Longest text a friend code field may hold before it is not looked at. */
export const MAX_CODE_INPUT = 40
/** What the relay lets you do to a friendship row. */
export const FRIEND_ACTIONS = ['accept', 'decline', 'cancel', 'remove', 'block', 'unblock'] as const
export type FriendAction = (typeof FRIEND_ACTIONS)[number]
/** The settings the settings window may change. Everything else is owned by the main process. */
export const PATCH_KEYS = [
  'catName',
  'personName',
  'coat',
  'accessory',
  'size',
  'wander',
  'sleepDelaySec',
  'mouseReact',
  'startWithWindows',
  'hidden',
  'friendsSource',
  'relayAddress',
  'autoVisits',
  'doNotDisturb',
  'quietEnabled',
  'quietStart',
  'quietEnd',
  'quietMode',
  'reminders',
  'hotkeys',
  'chat',
  'keySaved',
  'autoUpdate'
] as const
export const MAX_BLOCKED = 200
const MAX_NICKNAMES = 200
export const MAX_REPORTS = 200
/** Friends whose code is remembered; far above the friend limit. */
const MAX_KNOWN = 1000

/**
 * Visits come from accepted friends only. This is a guarantee of the app, not a setting: there is
 * no field for it, the session always applies it, and a test pins it.
 */
export const FRIENDS_ONLY = true as const

/** Why a friend was reported. Fixed ids, never free text, so a report cannot carry content. */
export const REPORT_REASONS = ['spam', 'annoying', 'bad_name', 'other'] as const
export type ReportReason = (typeof REPORT_REASONS)[number]
/** A local record of a report. Nothing is uploaded; the relay only receives the block. */
export interface Report {
  code: string
  reason: ReportReason
  at: number
}
/** Per-friend choices. A friend with no entry gets the defaults. */
interface FriendPrefs {
  allowVisits: boolean
}
const DEFAULT_FRIEND_PREFS: FriendPrefs = { allowVisits: true }

export interface Friend {
  code: string
  addedAt: number
}
type FriendsSource = 'relay' | 'supabase'
/** The relay identity. The token is a secret: stored here, never logged, never shown. */
interface RelayIdentity {
  uid: string
  token: string
}
export interface Loot {
  item: ItemId
  from: string
  at: number
}

/** What the cat does while quiet hours are on. */
export const QUIET_MODES = ['sleep', 'hide'] as const
type QuietMode = (typeof QUIET_MODES)[number]
/** Minutes after local midnight, 0..1439. */
export const MINUTES_PER_DAY = 1440

export interface Settings {
  version: 1
  /** the first-run intro has been shown (or skipped); existing installs count as done */
  introDone: boolean
  catName: string
  /** your own name, for your friends; empty = not said */
  personName: string
  coat: CoatId
  accessory: AccessoryId
  size: SizeId
  wander: boolean
  sleepDelaySec: number
  mouseReact: boolean
  startWithWindows: boolean
  hidden: boolean
  /** two words and two digits (otter-comet-42), made once on first run and kept */
  friendCode: string | null
  /** random id for this install (stands in for the Supabase user id) */
  localId: string | null
  friends: Friend[]
  loot: Loot[]
  /** where friends come from: the hosted service or your own stray-relay server */
  friendsSource: FriendsSource
  /** host:port of the relay */
  relayAddress: string
  relayIdentity: RelayIdentity | null
  /** the friend code the relay gave this cat */
  relayCode: string | null
  /** friends drop in and the cat goes on trips by itself */
  autoVisits: boolean
  /** refuse every visit and stop auto visits, until switched off */
  doNotDisturb: boolean
  /** quiet hours: like Do not disturb, every day between start and end (local time) */
  quietEnabled: boolean
  quietStart: number
  quietEnd: number
  quietMode: QuietMode
  /** per-friend choices, keyed by friend code */
  friendPrefs: Record<string, FriendPrefs>
  /** what you call your friends, keyed by friend code; never sent anywhere */
  nicknames: Record<string, string>
  /** friend codes blocked on this computer */
  blocked: string[]
  /** which code each friend had when we last looked, by friendship (friends/codes.ts); never sent to a page */
  knownCodes: Record<string, string>
  /** local record of reports, newest last */
  reports: Report[]
  reminders: Reminder[]
  /** steer the cat with Ctrl+Alt+arrows */
  hotkeys: boolean
  /** friends may write to you and you to them */
  chat: boolean
  /** the recovery key was copied or saved, so Settings stops asking */
  keySaved: boolean
  /** look for new versions and install them on quit */
  autoUpdate: boolean
  /** the version the "is ready" pop-up was about, so it comes once */
  updateTold: string
}

const DEFAULT_RELAY = '127.0.0.1:8787'
const ADDRESS = /^([A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})*):(\d{1,5})$/

/** host:port with a plain host name or IPv4 address and a port 1..65535, else null. */
export function parseAddress(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  const m = ADDRESS.exec(t)
  if (!m || t.length > 260) return null
  const port = Number(m[3])
  return port >= 1 && port <= 65535 ? t : null
}

export const SLEEP_MIN = 15
export const SLEEP_MAX = 1800

export const DEFAULTS: Settings = {
  version: 1,
  introDone: false,
  catName: 'Biscuit',
  personName: '',
  coat: 'ginger',
  accessory: 'none',
  size: 'medium',
  wander: true,
  sleepDelaySec: 90,
  mouseReact: true,
  startWithWindows: false,
  hidden: false,
  friendCode: null,
  localId: null,
  friends: [],
  loot: [],
  friendsSource: 'supabase',
  relayAddress: DEFAULT_RELAY,
  relayIdentity: null,
  relayCode: null,
  autoVisits: true,
  doNotDisturb: false,
  quietEnabled: false,
  quietStart: 22 * 60,
  quietEnd: 8 * 60,
  quietMode: 'sleep',
  friendPrefs: {},
  nicknames: {},
  blocked: [],
  knownCodes: {},
  reports: [],
  reminders: [],
  hotkeys: false,
  chat: true,
  keySaved: false,
  autoUpdate: true,
  updateTold: ''
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = [...shownName(v.replace(/[\t\r\n]/g, ''))].slice(0, NAME_MAX).join('').trim()
  return t.length >= 1 ? t : null
}

function bool(v: unknown, d: boolean): boolean {
  return typeof v === 'boolean' ? v : d
}

/** A minute of the day: an integer 0..1439, else null. */
export function parseMinute(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < MINUTES_PER_DAY ? v : null
}

/**
 * Upgrades a settings file written before the intro existed. A file that has any content but no
 * `introDone` key belongs to someone who already uses the app, so they do not see the intro
 * (Settings, About, "Replay the intro" shows it on request). An empty or missing file is a new install.
 */
export function migrateSettings(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw
  const o = raw as Record<string, unknown>
  if (Object.keys(o).length === 0 || 'introDone' in o) return raw
  return { ...o, introDone: true }
}

export function validateSettings(raw: unknown): Settings {
  const o = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const d = DEFAULTS
  const sleep =
    typeof o.sleepDelaySec === 'number' && Number.isFinite(o.sleepDelaySec)
      ? Math.round(Math.min(SLEEP_MAX, Math.max(SLEEP_MIN, o.sleepDelaySec)))
      : d.sleepDelaySec
  const friends: Friend[] = []
  if (Array.isArray(o.friends)) {
    for (const f of o.friends) {
      if (typeof f !== 'object' || f === null) continue
      const ff = f as Record<string, unknown>
      if (typeof ff.code !== 'string' || !isValidCode(ff.code)) continue
      if (friends.some((x) => x.code === ff.code)) continue
      friends.push({ code: ff.code, addedAt: typeof ff.addedAt === 'number' ? ff.addedAt : 0 })
      if (friends.length >= MAX_FRIENDS) break
    }
  }
  const loot: Loot[] = []
  if (Array.isArray(o.loot)) {
    for (const l of o.loot) {
      if (typeof l !== 'object' || l === null) continue
      const ll = l as Record<string, unknown>
      if (!isOneOf(ITEMS, ll.item) || typeof ll.from !== 'string' || !isValidCode(ll.from)) continue
      if (ll.from === RETIRED_PRETEND_FRIEND) continue
      loot.push({ item: ll.item, from: ll.from, at: typeof ll.at === 'number' ? ll.at : 0 })
    }
  }
  const friendPrefs: Record<string, FriendPrefs> = {}
  if (typeof o.friendPrefs === 'object' && o.friendPrefs !== null && !Array.isArray(o.friendPrefs)) {
    for (const [code, v] of Object.entries(o.friendPrefs as Record<string, unknown>)) {
      if (!isValidCode(code) || typeof v !== 'object' || v === null) continue
      if (Object.keys(friendPrefs).length >= MAX_FRIENDS * 2) break
      friendPrefs[code] = { allowVisits: bool((v as Record<string, unknown>).allowVisits, true) }
    }
  }
  const nicknames: Record<string, string> = {}
  if (typeof o.nicknames === 'object' && o.nicknames !== null && !Array.isArray(o.nicknames)) {
    for (const [code, v] of Object.entries(o.nicknames as Record<string, unknown>).slice(-MAX_NICKNAMES)) {
      const name = isValidCode(code) ? cleanName(v) : null
      if (name) nicknames[code] = name
    }
  }
  const blocked = Array.isArray(o.blocked)
    ? [...new Set((o.blocked as unknown[]).filter((c): c is string => typeof c === 'string' && isValidCode(c)))].slice(
        0,
        MAX_BLOCKED
      )
    : []
  const knownCodes: Record<string, string> = {}
  if (typeof o.knownCodes === 'object' && o.knownCodes !== null && !Array.isArray(o.knownCodes)) {
    for (const [key, code] of Object.entries(o.knownCodes as Record<string, unknown>).slice(-MAX_KNOWN))
      if (isFriendKey(key) && typeof code === 'string' && isValidCode(code)) knownCodes[key] = code
  }
  const reports: Report[] = []
  if (Array.isArray(o.reports)) {
    for (const r of o.reports) {
      if (typeof r !== 'object' || r === null) continue
      const rr = r as Record<string, unknown>
      if (typeof rr.code !== 'string' || !isValidCode(rr.code) || !isOneOf(REPORT_REASONS, rr.reason)) continue
      reports.push({
        code: rr.code,
        reason: rr.reason,
        at: typeof rr.at === 'number' && Number.isFinite(rr.at) ? rr.at : 0
      })
    }
  }
  let relayIdentity: RelayIdentity | null = null
  const ri = o.relayIdentity as Record<string, unknown> | null | undefined
  if (
    ri &&
    typeof ri === 'object' &&
    typeof ri.uid === 'string' &&
    UUID.test(ri.uid) &&
    typeof ri.token === 'string' &&
    /^[A-Za-z0-9_-]{16,128}$/.test(ri.token)
  ) {
    relayIdentity = { uid: ri.uid.toLowerCase(), token: ri.token }
  }
  return {
    version: 1,
    introDone: bool(o.introDone, d.introDone),
    catName: cleanName(o.catName) ?? d.catName,
    personName: cleanName(o.personName) ?? '',
    coat: isOneOf(COATS, o.coat) ? o.coat : d.coat,
    accessory: isOneOf(ACCESSORIES, o.accessory) ? o.accessory : d.accessory,
    size: typeof o.size === 'string' && o.size in SIZES ? (o.size as SizeId) : d.size,
    wander: bool(o.wander, d.wander),
    sleepDelaySec: sleep,
    mouseReact: bool(o.mouseReact, d.mouseReact),
    startWithWindows: bool(o.startWithWindows, d.startWithWindows),
    hidden: bool(o.hidden, d.hidden),
    friendCode: typeof o.friendCode === 'string' && isValidCode(o.friendCode) ? o.friendCode : null,
    localId: typeof o.localId === 'string' && UUID.test(o.localId) ? o.localId.toLowerCase() : null,
    friends,
    loot: loot.slice(-MAX_LOOT),
    // anything else, including the pretend friend of 0.1.0, goes online
    friendsSource: o.friendsSource === 'relay' ? 'relay' : 'supabase',
    relayAddress: parseAddress(o.relayAddress) ?? d.relayAddress,
    relayIdentity,
    relayCode: typeof o.relayCode === 'string' && isValidCode(o.relayCode) ? o.relayCode : null,
    autoVisits: bool(o.autoVisits, d.autoVisits),
    doNotDisturb: bool(o.doNotDisturb, d.doNotDisturb),
    quietEnabled: bool(o.quietEnabled, d.quietEnabled),
    quietStart: parseMinute(o.quietStart) ?? d.quietStart,
    quietEnd: parseMinute(o.quietEnd) ?? d.quietEnd,
    quietMode: isOneOf(QUIET_MODES, o.quietMode) ? o.quietMode : d.quietMode,
    friendPrefs,
    nicknames,
    blocked,
    knownCodes,
    reports: reports.slice(-MAX_REPORTS),
    reminders: parseReminders(o.reminders),
    hotkeys: bool(o.hotkeys, d.hotkeys),
    chat: bool(o.chat, d.chat),
    keySaved: bool(o.keySaved, d.keySaved),
    autoUpdate: bool(o.autoUpdate, d.autoUpdate),
    updateTold: typeof o.updateTold === 'string' && /^[\w.+-]{1,40}$/.test(o.updateTold) ? o.updateTold : ''
  }
}

/** Merge a partial update from the settings window, then validate the whole thing. */
export function applyPatch(s: Settings, patch: unknown): Settings {
  if (typeof patch !== 'object' || patch === null) return s
  const allowed = PATCH_KEYS
  const p = patch as Record<string, unknown>
  const next: Record<string, unknown> = { ...s }
  for (const k of allowed) if (k in p) next[k] = p[k]
  return validateSettings(next)
}

type AddFriendResult =
  | { ok: true; settings: Settings; code: string }
  | { ok: false; reason: 'invalid' | 'self' | 'already' | 'full' | 'blocked' }

export function addFriend(s: Settings, input: string, now: number): AddFriendResult {
  const code = normalizeCode(input)
  if (!code) return { ok: false, reason: 'invalid' }
  if (code === s.friendCode) return { ok: false, reason: 'self' }
  if (s.blocked.includes(code)) return { ok: false, reason: 'blocked' }
  if (s.friends.some((f) => f.code === code)) return { ok: false, reason: 'already' }
  if (s.friends.length >= MAX_FRIENDS) return { ok: false, reason: 'full' }
  return { ok: true, code, settings: { ...s, friends: [...s.friends, { code, addedAt: now }] } }
}

export function removeFriend(s: Settings, code: string): Settings {
  return { ...s, friends: s.friends.filter((f) => f.code !== code) }
}

export function addLoot(s: Settings, item: ItemId, from: string, now: number): Settings {
  return { ...s, loot: [...s.loot, { item, from, at: now }].slice(-MAX_LOOT) }
}

export function allowsVisits(s: Settings, code: string): boolean {
  return (s.friendPrefs[code] ?? DEFAULT_FRIEND_PREFS).allowVisits
}

export function setAllowVisits(s: Settings, code: string, allow: boolean): Settings {
  if (!isValidCode(code)) return s
  return validateSettings({ ...s, friendPrefs: { ...s.friendPrefs, [code]: { allowVisits: allow } } })
}

/** Your own name for a friend; an empty one takes it away again. */
export function setNickname(s: Settings, code: string, name: string): Settings {
  if (!isValidCode(code)) return s
  const { [code]: _, ...rest } = s.nicknames
  return validateSettings({ ...s, nicknames: { ...rest, [code]: name } })
}

export function blockCode(s: Settings, code: string): Settings {
  if (!isValidCode(code) || s.blocked.includes(code)) return s
  return validateSettings({ ...s, blocked: [...s.blocked, code], friends: s.friends.filter((f) => f.code !== code) })
}

export function unblockCode(s: Settings, code: string): Settings {
  return { ...s, blocked: s.blocked.filter((c) => c !== code) }
}

/** Records a report locally and blocks the code. Returns the same settings if the code is not valid. */
export function reportCode(s: Settings, code: string, reason: ReportReason, now: number): Settings {
  if (!isValidCode(code)) return s
  const blocked = blockCode(s, code)
  return validateSettings({ ...blocked, reports: [...blocked.reports, { code, reason, at: now }] })
}

/** Friends who changed their code: what is kept here about them goes along. */
export function moveCodes(s: Settings, moves: CodeMoves): Settings {
  if (moves.size === 0) return s
  const to = (code: string): string => moves.get(code) ?? code
  return validateSettings({
    ...s,
    friends: s.friends.map((f) => ({ ...f, code: to(f.code) })),
    loot: s.loot.map((l) => ({ ...l, from: to(l.from) })),
    friendPrefs: Object.fromEntries(Object.entries(s.friendPrefs).map(([c, p]) => [to(c), p])),
    nicknames: Object.fromEntries(Object.entries(s.nicknames).map(([c, n]) => [to(c), n])),
    blocked: s.blocked.map(to),
    reports: s.reports.map((r) => ({ ...r, code: to(r.code) }))
  })
}

/** The settings as the pages may see them: the relay token and the ids of friends never leave the main process. */
export function redactSettings(s: Settings): Settings {
  return { ...s, relayIdentity: null, knownCodes: {}, nicknames: {} }
}

/** Back to a fresh cat: look, name and size only. Friends, loot and choices stay. */
export function resetCat(s: Settings): Settings {
  return { ...s, catName: DEFAULTS.catName, coat: DEFAULTS.coat, accessory: DEFAULTS.accessory, size: DEFAULTS.size }
}
