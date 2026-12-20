// Reminders the cat delivers. Pure: the main process owns the clock. The text never leaves this computer.

export interface Reminder {
  id: string
  text: string
  /** minutes between repeats, or 0 for once */
  everyMin: number
  /** epoch ms when it is next due */
  due: number
}

export const PRESETS = [
  { id: 'water', text: 'drink water', everyMin: 60 },
  { id: 'stretch', text: 'stretch', everyMin: 90 },
  { id: 'eyes', text: 'rest your eyes', everyMin: 20 }
] as const

export const MAX_REMINDERS = 12
export const TEXT_MAX = 40
export const EVERY_MIN = 5
export const EVERY_MAX = 720
export const SNOOZE_MIN = 10
const ID = /^[A-Za-z0-9_-]{1,40}$/

/** One reminder from a file or a page, or null if anything about it is wrong. */
export function parseReminder(v: unknown): Reminder | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (typeof o.id !== 'string' || !ID.test(o.id)) return null
  if (typeof o.text !== 'string') return null
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const text = o.text.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!text || text.length > TEXT_MAX) return null
  const every = o.everyMin
  if (typeof every !== 'number' || !Number.isInteger(every)) return null
  if (every !== 0 && (every < EVERY_MIN || every > EVERY_MAX)) return null
  if (typeof o.due !== 'number' || !Number.isFinite(o.due) || o.due < 0) return null
  return { id: o.id, text, everyMin: every, due: o.due }
}

export function parseReminders(v: unknown): Reminder[] {
  const out: Reminder[] = []
  if (!Array.isArray(v)) return out
  for (const x of v) {
    const r = parseReminder(x)
    if (r && !out.some((y) => y.id === r.id)) out.push(r)
    if (out.length >= MAX_REMINDERS) break
  }
  return out
}

/** The one that has waited longest, or null. */
export function nextDue(list: readonly Reminder[], now: number): Reminder | null {
  let best: Reminder | null = null
  for (const r of list) if (r.due <= now && (!best || r.due < best.due)) best = r
  return best
}

/** The list after you answered one: snoozed, repeated, or gone. */
export function answerReminder(
  list: readonly Reminder[],
  id: string,
  action: 'done' | 'snooze',
  now: number
): Reminder[] {
  return list.flatMap((r) => {
    if (r.id !== id) return [r]
    if (action === 'snooze') return [{ ...r, due: now + SNOOZE_MIN * 60_000 }]
    return r.everyMin === 0 ? [] : [{ ...r, due: now + r.everyMin * 60_000 }]
  })
}

/** Add or replace by id. */
export function withReminder(list: readonly Reminder[], r: Reminder): Reminder[] {
  return parseReminders([r, ...list.filter((x) => x.id !== r.id)])
}
