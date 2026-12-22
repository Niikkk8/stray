// Signs and reminders on the floor. Pure and time-stepped like the cats.
// A courier is a friend's cat walking in with a sign; a home sign is one your own cat holds.

import type { AccessoryId, CoatId, ReplyId, SignId } from '@stray/protocol'
import type { Dir } from '../core/manifest'

export const SIGN_TEXT: Record<SignId, string> = {
  break: 'break?',
  lunch: 'lunch?',
  water: 'drink water',
  ping: 'ping me',
  call: 'call?',
  gg: 'gg',
  heart: '\u2665',
  bed: 'go to bed'
}
export const REPLY_TEXT: Record<ReplyId, string> = { yes: 'yes', five: '5 min', later: 'later' }

/** A button drawn under a sign. */
export interface SignButton {
  key: string
  label: string
}
export const REPLY_BUTTONS: SignButton[] = (['five', 'yes', 'later'] as const).map((key) => ({
  key,
  label: REPLY_TEXT[key]
}))
/** Under a friend's sign when chat works: answer in your own words. */
export const WRITE_BUTTON: SignButton = { key: 'write', label: 'write...' }
/** Under a message a friend's cat brings. */
export const NOTE_BUTTONS: SignButton[] = [
  { key: 'open', label: 'reply' },
  { key: 'seen', label: 'ok' }
]
export const REMINDER_BUTTONS: SignButton[] = [
  { key: 'done', label: 'done' },
  { key: 'snooze', label: 'in 10 min' }
]

export interface CourierLook {
  name: string
  coat: CoatId
  accessory: AccessoryId
}
/** What the friend's cat holds up: one of the signs, or a message in the friend's own words. */
export interface Card {
  kind: 'sign' | 'note'
  title: string
  icon: string
  buttons: SignButton[]
}
export function signCard(sign: SignId, write: boolean): Card {
  return {
    kind: 'sign',
    title: SIGN_TEXT[sign],
    icon: sign,
    buttons: write ? [...REPLY_BUTTONS, WRITE_BUTTON] : REPLY_BUTTONS
  }
}
export function noteCard(text: string): Card {
  return { kind: 'note', title: text, icon: 'note', buttons: NOTE_BUTTONS }
}
export interface Courier {
  id: string
  card: Card
  look: CourierLook
  phase: 'in' | 'hold' | 'out'
  x: number
  targetX: number
  dir: Dir
  /** ms in the current phase, also drives the animation */
  t: number
}
export interface HomeSign {
  id: string
  title: string
  sub: string
  buttons: SignButton[]
  /** ms left before it goes by itself, or null to stay until answered */
  ms: number | null
}

/** How long a friend's cat waits for an answer. */
export const COURIER_WAIT_MS = 60_000
const COURIER_SPEED = 0.9 // cat sizes per second

export function newCourier(
  id: string,
  card: Card,
  look: CourierLook,
  width: number,
  size: number,
  homeCentre: number
): Courier {
  // come in from the side the home cat is not on, and stop short of it
  const fromLeft = homeCentre > width / 2
  const x = fromLeft ? -size : width
  const targetX = fromLeft
    ? Math.max(0, Math.min(width * 0.25, homeCentre - size * 3))
    : Math.min(width - size, Math.max(width * 0.7, homeCentre + size * 2))
  return { id, card, look, phase: 'in', x, targetX: Math.round(targetX), dir: fromLeft ? 'right' : 'left', t: 0 }
}

/** The courier turns round and walks off the side it came from. */
export function sendOff(c: Courier, width: number, size: number): Courier {
  if (c.phase === 'out') return c
  const left = c.x + size / 2 < width / 2
  return { ...c, phase: 'out', t: 0, targetX: left ? -size : width, dir: left ? 'left' : 'right' }
}

/** Returns null once it has left the screen. */
export function stepCourier(c: Courier, width: number, size: number, dt: number): Courier | null {
  const next = { ...c, t: c.t + dt }
  if (c.phase === 'hold') return next.t >= COURIER_WAIT_MS ? sendOff(next, width, size) : next
  const step = (COURIER_SPEED * size * dt) / 1000
  if (Math.abs(c.targetX - c.x) > step) return { ...next, x: c.x + Math.sign(c.targetX - c.x) * step }
  if (c.phase === 'out') return null
  return { ...next, x: c.targetX, phase: 'hold', t: 0 }
}
