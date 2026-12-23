// The friends layer talks to the network only through this interface. Two implementations:
// LocalSimulator (plays a fake friend on this machine) and RelayTransport (talks to a relay).

import type { Appearance, ChatStatus, SignId, VisitMessage } from '@stray/protocol'

export interface Me {
  /** stable random id for this install (the real transport uses the Supabase user id) */
  userId: string
  code: string
  /** the cat's name */
  name: string
  /** the person's own name; empty = they did not say */
  person: string
  appearance: Appearance
}

/** Raw, unvalidated message: the session runs parseVisitMessage on every one. */
export type IncomingHandler = (fromCode: string, event: string, payload: unknown) => void

/** A chat message that arrived. The text is checked by the transport, so it is safe to show as text. */
export interface ChatIn {
  id: number
  code: string
  text: string
  about: SignId | null
  at: number
}
export type ChatSendStatus = ChatStatus | 'offline' | 'unavailable' | 'error'
export interface ChatSent {
  status: ChatSendStatus
  id?: number
}

/** Chat goes through the server (it counts and checks), never straight to the friend. */
export interface ChatPort {
  /** false while the server does not know chat (an older one) */
  readonly chatReady: boolean
  sendChat(code: string, text: string, about: SignId | null): Promise<ChatSent>
  /** tells the server whether friends may write to you */
  setChat(on: boolean): Promise<void>
  /** `fn` must have stored the messages when it returns: they are deleted from the server after that */
  onChat(fn: (messages: ChatIn[], waiting: ReadonlySet<number>) => void): () => void
}

export interface FriendsTransport {
  readonly kind: 'simulator' | 'relay' | 'supabase'
  /** false = isOnline is a good guess, so a visit may ask anyway and let the answer decide */
  readonly presenceIsExact: boolean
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
