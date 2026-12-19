// Quiet hours: a daily window (local time) in which the app behaves like Do Not Disturb.
// Pure. Callers pass the current time, so tests need no real clock.

import { MINUTES_PER_DAY, type Settings } from './schema'

interface QuietWindow {
  enabled: boolean
  start: number
  end: number
}

/** Minutes after local midnight. */
function minuteOfDay(now: Date): number {
  return now.getHours() * 60 + now.getMinutes()
}

/**
 * Is `now` inside the window? The window runs from `start` up to, not including, `end`, and may
 * cross midnight (22:00 to 08:00). Equal start and end is an empty window, not a whole day.
 */
export function inQuietHours(w: QuietWindow, now: Date): boolean {
  if (!w.enabled || w.start === w.end) return false
  const m = minuteOfDay(now)
  return w.start < w.end ? m >= w.start && m < w.end : m >= w.start || m < w.end
}

/** 8 * 60 -> "08:00". */
export function formatMinute(m: number): string {
  const n = ((Math.round(m) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
  return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
}

/** "08:00" -> 480, or null for anything that is not a 24 hour time. */
export function parseTime(text: unknown): number | null {
  if (typeof text !== 'string') return null
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

const windowOf = (s: Settings): QuietWindow => ({
  enabled: s.quietEnabled,
  start: s.quietStart,
  end: s.quietEnd
})

interface DndState {
  /** visits are refused and auto visits stop */
  active: boolean
  /** who asked: the switch, or the quiet hours */
  source: 'manual' | 'quiet' | null
  /** the line for the tray: "Do not disturb until 08:00", "Do not disturb", or null when off */
  label: string | null
}

export function dndState(s: Settings, now: Date): DndState {
  if (s.doNotDisturb) return { active: true, source: 'manual', label: 'Do not disturb' }
  if (inQuietHours(windowOf(s), now))
    return { active: true, source: 'quiet', label: `Do not disturb until ${formatMinute(s.quietEnd)}` }
  return { active: false, source: null, label: null }
}

/** Quiet hours say the cat should be out of sight right now. */
export function quietHides(s: Settings, now: Date): boolean {
  return s.quietMode === 'hide' && inQuietHours(windowOf(s), now)
}
