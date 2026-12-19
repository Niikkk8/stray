// The friends layer talks to the network only through this interface. Two implementations:
// LocalSimulator (plays a fake friend on this machine) and RelayTransport (talks to a relay).

import type { Appearance, VisitMessage } from '@stray/protocol'

export interface Me {
  /** stable random id for this install (the real transport uses the Supabase user id) */
  userId: string
  code: string
  name: string
  appearance: Appearance
}

/** Raw, unvalidated message: the session runs parseVisitMessage on every one. */
export type IncomingHandler = (fromCode: string, event: string, payload: unknown) => void

export interface FriendsTransport {
  readonly kind: 'simulator' | 'relay' | 'supabase'
  connect(me: Me): Promise<void>
  disconnect(): Promise<void>
  /** presence: is this friend online right now */
  isOnline(friendCode: string): boolean
  /** broadcast one visit message on the friend's channel */
  sendVisit(toCode: string, msg: VisitMessage): void
  /** subscribe to messages on my channel; returns an unsubscribe function */
  onMessage(fn: IncomingHandler): () => void
}

/** Timers behind an interface so the simulator and the session run on a fake clock in tests. */
export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}
