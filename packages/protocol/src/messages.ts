import { parseAppearance, parseCatName, type Appearance } from './appearance.js'
import {
  ITEMS,
  PRINTS,
  REFUSALS,
  REPLIES,
  SIGNS,
  isOneOf,
  type ItemId,
  type PrintId,
  type ReplyId,
  type SignId,
  type VisitRefusal
} from './whitelists.js'

export const VISIT_MS = 150_000
export const ANSWER_MS = 10_000

/** Optional position in percent of the host's screen (0..100). */
interface Pos {
  x?: number
  y?: number
}

export type VisitMessage =
  | { type: 'visit'; visitId: string; from: string; name: string; appearance: Appearance; level: number }
  | { type: 'visit_ok'; visitId: string }
  | { type: 'visit_no'; visitId: string; reason: VisitRefusal }
  | { type: 'visit_end'; visitId: string; by: 'host' | 'guest' }
  | ({ type: 'steal'; visitId: string; item: ItemId } & Pos)
  | ({ type: 'drop'; visitId: string; item: ItemId } & Pos)
  | { type: 'shoo'; visitId: string }
  | ({ type: 'mess'; visitId: string; print: PrintId } & Pos)
  /** a sign, on its own (no visit needed); visitId is just the message's id */
  | { type: 'sign'; visitId: string; sign: SignId; name: string; appearance: Appearance }
  | { type: 'reply'; visitId: string; reply: ReplyId }

const ID = /^[A-Za-z0-9_-]{1,64}$/
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Why a message was rejected. These are also the relay's wire error codes. */
export type ParseError =
  | 'unknown_event'
  | 'bad_payload'
  | 'extra_field'
  | 'bad_visit_id'
  | 'bad_from'
  | 'bad_name'
  | 'bad_appearance'
  | 'bad_level'
  | 'bad_reason'
  | 'bad_by'
  | 'bad_item'
  | 'bad_print'
  | 'bad_position'
  | 'bad_sign'

type ParseResult = { ok: true; msg: VisitMessage } | { ok: false; error: ParseError }
const bad = (error: ParseError): ParseResult => ({ ok: false, error })

// Any key not listed rejects the message. steal, drop and mess may carry x, y.
const KEYS: Record<string, readonly string[]> = {
  visit: ['visitId', 'from', 'name', 'appearance', 'level'],
  visit_ok: ['visitId'],
  visit_no: ['visitId', 'reason'],
  visit_end: ['visitId', 'by'],
  steal: ['visitId', 'item', 'x', 'y'],
  drop: ['visitId', 'item', 'x', 'y'],
  shoo: ['visitId'],
  mess: ['visitId', 'print', 'x', 'y'],
  sign: ['visitId', 'sign', 'name', 'appearance'],
  reply: ['visitId', 'reply']
}

/** null = bad position (not a finite number); numbers are clamped to 0..100. */
function parsePos(p: Record<string, unknown>): Pos | null {
  const out: Pos = {}
  for (const k of ['x', 'y'] as const) {
    const v = p[k]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v)) return null
    out[k] = Math.min(100, Math.max(0, v))
  }
  return out
}

/**
 * A message from the network, checked field by field. Unknown event, unknown or extra field,
 * a bad id or a non-number position rejects the message with a reason. A number outside 0..100
 * is clamped. The returned object is rebuilt, so nothing the sender added can travel on.
 * `from` is accepted in any letter case and returned lower case.
 */
export function parseMessage(event: unknown, payload: unknown): ParseResult {
  if (typeof event !== 'string' || !Object.hasOwn(KEYS, event)) return bad('unknown_event')
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return bad('bad_payload')
  const p = payload as Record<string, unknown>
  const allowed = KEYS[event]!
  for (const k of Object.keys(p)) if (!allowed.includes(k)) return bad('extra_field')
  if (typeof p.visitId !== 'string' || !ID.test(p.visitId)) return bad('bad_visit_id')
  const visitId = p.visitId
  switch (event) {
    case 'visit': {
      const name = parseCatName(p.name)
      const appearance = parseAppearance(p.appearance)
      if (typeof p.from !== 'string' || !UUID.test(p.from)) return bad('bad_from')
      if (!name) return bad('bad_name')
      if (!appearance) return bad('bad_appearance')
      const level = p.level
      if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 100000) return bad('bad_level')
      return { ok: true, msg: { type: 'visit', visitId, from: p.from.toLowerCase(), name, appearance, level } }
    }
    case 'visit_ok':
      return { ok: true, msg: { type: 'visit_ok', visitId } }
    case 'visit_no':
      return isOneOf(REFUSALS, p.reason)
        ? { ok: true, msg: { type: 'visit_no', visitId, reason: p.reason } }
        : bad('bad_reason')
    case 'visit_end':
      return p.by === 'host' || p.by === 'guest'
        ? { ok: true, msg: { type: 'visit_end', visitId, by: p.by } }
        : bad('bad_by')
    case 'steal':
    case 'drop': {
      if (!isOneOf(ITEMS, p.item)) return bad('bad_item')
      const ps = parsePos(p)
      if (!ps) return bad('bad_position')
      return { ok: true, msg: { type: event, visitId, item: p.item, ...ps } }
    }
    case 'shoo':
      return { ok: true, msg: { type: 'shoo', visitId } }
    case 'mess': {
      if (!isOneOf(PRINTS, p.print)) return bad('bad_print')
      const ps = parsePos(p)
      if (!ps) return bad('bad_position')
      return { ok: true, msg: { type: 'mess', visitId, print: p.print, ...ps } }
    }
    case 'sign': {
      const name = parseCatName(p.name)
      const appearance = parseAppearance(p.appearance)
      if (!isOneOf(SIGNS, p.sign)) return bad('bad_sign')
      if (!name) return bad('bad_name')
      if (!appearance) return bad('bad_appearance')
      return { ok: true, msg: { type: 'sign', visitId, sign: p.sign, name, appearance } }
    }
    case 'reply':
      return isOneOf(REPLIES, p.reply) ? { ok: true, msg: { type: 'reply', visitId, reply: p.reply } } : bad('bad_sign')
    default:
      return bad('unknown_event')
  }
}

/** Split a message into the wire event name and payload (everything but `type`). */
export function encodeVisitMessage(msg: VisitMessage): { event: string; payload: Record<string, unknown> } {
  const { type, ...payload } = msg
  return { event: type, payload }
}

/** parseMessage without the reason: null = drop it silently. */
export function parseVisitMessage(event: string, payload: unknown): VisitMessage | null {
  const r = parseMessage(event, payload)
  return r.ok ? r.msg : null
}

// ---------- visit plan ----------
/** FNV-1a, 32 bit. */
export function hashString(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** The 1 to 3 distinct items the host puts on the floor for this visit. Same on both ends. */
export function itemsForVisit(visitId: string): ItemId[] {
  let h = hashString(visitId) || 1
  const next = (): number => {
    h ^= h << 13
    h >>>= 0
    h ^= h >>> 17
    h ^= h << 5
    h >>>= 0
    return h
  }
  const count = 1 + (next() % 3)
  const pool: ItemId[] = [...ITEMS]
  const out: ItemId[] = []
  for (let i = 0; i < count; i++) {
    const idx = next() % pool.length
    out.push(pool[idx]!)
    pool.splice(idx, 1)
  }
  return out
}
