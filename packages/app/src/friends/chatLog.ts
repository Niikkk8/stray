// The messages kept on this computer. Pure: the file and its encryption belong to the caller.
// The server drops a message once it was picked up, so this is the only copy.
import { SIGNS, isChatText, isOneOf, isValidCode, type SignId } from '@stray/protocol'
import type { CodeMoves } from './codes'
import type { ChatIn, ChatSendStatus } from './transport'

/** Messages kept per friend; the oldest go first. */
export const KEEP_PER_FRIEND = 100
/** Friends with a conversation; far above the friend limit. */
const MAX_CONVERSATIONS = 200

/** yours: sending -> waiting (on the server) -> delivered, or expired or failed. Theirs: in. */
export const CHAT_STATES = ['in', 'sending', 'waiting', 'delivered', 'expired', 'failed'] as const
export type ChatState = (typeof CHAT_STATES)[number]

export interface ChatEntry {
  /** position in this log, unique on this computer */
  key: number
  /** the server's id, null until it has one */
  id: number | null
  text: string
  /** the sign it answers */
  about: SignId | null
  at: number
  state: ChatState
  /** why it failed */
  why?: ChatSendStatus
}
interface Conversation {
  entries: ChatEntry[]
  unread: number
}

export class ChatLog {
  private all = new Map<string, Conversation>()
  private next = 1

  /** `save` must throw when it could not store: the server keeps the messages then. */
  constructor(
    raw: unknown,
    private save: (data: unknown) => void
  ) {
    const chats = (raw as { chats?: unknown } | null)?.chats
    if (typeof chats !== 'object' || chats === null) return
    for (const [code, v] of Object.entries(chats)) {
      const c = v as { entries?: unknown; unread?: unknown } | null
      if (!isValidCode(code) || !Array.isArray(c?.entries) || this.all.size >= MAX_CONVERSATIONS) continue
      const entries = c.entries
        .map((e: unknown) => this.parse(e))
        .filter((e): e is ChatEntry => e !== null)
        .slice(-KEEP_PER_FRIEND)
      const unread = Number.isSafeInteger(c.unread) ? Math.min(entries.length, Math.max(0, c.unread as number)) : 0
      this.all.set(code, { entries, unread })
    }
  }

  private parse(v: unknown): ChatEntry | null {
    const e = v as Record<string, unknown> | null
    if (typeof e !== 'object' || e === null || !isChatText(e.text) || !isOneOf(CHAT_STATES, e.state)) return null
    return {
      key: this.next++,
      id: Number.isSafeInteger(e.id) ? (e.id as number) : null,
      text: e.text,
      about: isOneOf(SIGNS, e.about) ? e.about : null,
      at: typeof e.at === 'number' && Number.isFinite(e.at) ? e.at : 0,
      // the app was closed in the middle of sending: nobody knows, so the person may try again
      state: e.state === 'sending' ? 'failed' : e.state
    }
  }

  private store(): void {
    this.save({ v: 1, chats: Object.fromEntries(this.all) })
  }

  private of(code: string): Conversation {
    let c = this.all.get(code)
    if (!c) this.all.set(code, (c = { entries: [], unread: 0 }))
    return c
  }

  entries(code: string): readonly ChatEntry[] {
    return this.all.get(code)?.entries ?? []
  }
  unread(code: string): number {
    return this.all.get(code)?.unread ?? 0
  }

  /** Messages from friends. One that is already here (the server was not told in time) is skipped. */
  receive(messages: readonly ChatIn[]): ChatIn[] {
    const fresh: ChatIn[] = []
    const before = [...this.all].map(([code, c]) => [code, { ...c, entries: [...c.entries] }] as [string, Conversation])
    for (const m of messages) {
      const c = this.of(m.code)
      if (c.entries.some((e) => e.state === 'in' && e.id === m.id && e.at === m.at)) continue
      c.entries.push({ key: this.next++, id: m.id, text: m.text, about: m.about, at: m.at, state: 'in' })
      c.entries = c.entries.slice(-KEEP_PER_FRIEND)
      c.unread = Math.min(c.unread + 1, c.entries.length)
      fresh.push(m)
    }
    if (messages.length)
      try {
        this.store()
      } catch (e) {
        // not stored is not received: they come again, and are announced then
        this.all = new Map(before)
        throw e
      }
    return fresh
  }

  add(code: string, text: string, about: SignId | null, at: number): ChatEntry {
    const c = this.of(code)
    const e: ChatEntry = { key: this.next++, id: null, text, about, at, state: 'sending' }
    c.entries = [...c.entries, e].slice(-KEEP_PER_FRIEND)
    this.store()
    return e
  }

  /** The same message again, at the end, after it failed. */
  takeFailed(code: string, key: number): ChatEntry | null {
    const c = this.all.get(code)
    const e = c?.entries.find((x) => x.key === key && x.state === 'failed')
    if (!c || !e) return null
    c.entries = c.entries.filter((x) => x !== e)
    return e
  }

  /** By key alone: the friend may have changed their code while the message was on its way. */
  sent(key: number, r: { status: ChatSendStatus; id?: number }): void {
    const e = [...this.all.values()].flatMap((c) => c.entries).find((x) => x.key === key)
    if (!e) return
    if (r.status === 'sent') {
      e.state = 'waiting'
      e.id = r.id ?? null
    } else {
      e.state = 'failed'
      e.why = r.status
    }
    this.store()
  }

  /**
   * `waiting` = ids the server still holds. One that is gone was picked up or deleted (they switched messages
   * off, unfriended you, or it ran out of time); the server does not say which, so the words must not either.
   * One confirmed only just now may be missing from an answer that was already on its way.
   */
  settle(waiting: ReadonlySet<number>, now: number, keepMs: number, graceMs = 10_000): boolean {
    let changed = false
    for (const c of this.all.values())
      for (const e of c.entries) {
        if (e.state !== 'waiting' || e.id === null || waiting.has(e.id) || now - e.at < graceMs) continue
        e.state = now - e.at >= keepMs ? 'expired' : 'delivered'
        changed = true
      }
    if (changed) this.store()
    return changed
  }

  read(code: string): boolean {
    const c = this.all.get(code)
    if (!c || c.unread === 0) return false
    c.unread = 0
    this.store()
    return true
  }

  /** Friends who changed their code keep their conversation. */
  move(moves: CodeMoves): void {
    if (![...moves.keys()].some((c) => this.all.has(c))) return
    const next = new Map<string, Conversation>()
    for (const [code, c] of this.all) {
      const to = moves.get(code) ?? code
      const there = next.get(to)
      next.set(
        to,
        there
          ? {
              entries: [...there.entries, ...c.entries].sort((a, b) => a.at - b.at).slice(-KEEP_PER_FRIEND),
              unread: Math.min(KEEP_PER_FRIEND, there.unread + c.unread)
            }
          : c
      )
    }
    this.all = next
    this.store()
  }

  forget(code: string): void {
    if (this.all.delete(code)) this.store()
  }

  clear(): void {
    this.all.clear()
    this.store()
  }
}
