// Chat on the relay: the same rules as stray.send_chat, chat_sync, ack_chat and set_chat in
// packages/protocol/supabase/migrations/002_chat_and_restore.sql. A message waits in the state file
// until the friend's app has picked it up, at most CHAT_KEEP_DAYS. The relay logs that one was sent,
// never its text.
import {
  CHAT_KEEP_DAYS,
  CHAT_PER_DAY,
  CHAT_PER_MIN,
  CHAT_WAITING_MAX,
  SIGNS,
  isChatText,
  isOneOf,
  type ChatBox,
  type ChatStatus
} from '@stray/protocol'
import type { Clock } from './limits.js'
import type { Store } from './store.js'

const DAY = 86_400_000
/** Messages handed over in one go, small enough for the client and oldest first. */
const PAGE = 100

export class ChatDesk {
  constructor(
    private store: Store,
    private clock: Clock,
    private areFriends: (a: string, b: string) => boolean
  ) {}

  send(from: string, to: unknown, text: unknown, about: unknown): { status: ChatStatus; id?: number } {
    const s = this.store.state
    if (!isChatText(text) || (about !== undefined && about !== null && !isOneOf(SIGNS, about))) return { status: 'bad' }
    if (typeof to !== 'string' || to === from || !this.areFriends(from, to)) return { status: 'not_friend' }
    if (s.chatOff.includes(to)) return { status: 'off' }
    this.purge()
    const now = this.clock()
    const log = s.chatLog[from] ?? []
    if (log.filter((t) => t > now - 60_000).length >= CHAT_PER_MIN || log.length >= CHAT_PER_DAY)
      return { status: 'limit' }
    if (s.chat.filter((m) => m.from === from && m.to === to).length >= CHAT_WAITING_MAX) return { status: 'full' }
    s.chatLog[from] = [...log, now]
    const id = s.nextChatId++
    s.chat.push({ id, from, to, text, about: isOneOf(SIGNS, about) ? about : null, at: now })
    this.store.touch()
    return { status: 'sent', id }
  }

  sync(me: string): ChatBox {
    this.purge()
    const { chat } = this.store.state
    return {
      messages: chat
        .filter((m) => m.to === me && this.areFriends(me, m.from))
        .slice(0, PAGE)
        .map(({ id, from, text, about, at }) => ({ id, from, text, about, at })),
      waiting: chat.filter((m) => m.from === me).map((m) => m.id)
    }
  }

  ack(me: string, ids: readonly number[]): void {
    this.drop((m) => m.to === me && ids.includes(m.id))
  }

  set(me: string, on: boolean): void {
    const s = this.store.state
    s.chatOff = s.chatOff.filter((u) => u !== me)
    if (!on) {
      s.chatOff.push(me)
      this.drop((m) => m.to === me)
    }
    this.store.touch()
  }

  /** Unfriended or blocked: whatever still waits between the two goes. */
  endBetween(a: string, b: string): void {
    this.drop((m) => (m.from === a && m.to === b) || (m.from === b && m.to === a))
  }

  purge(): void {
    const now = this.clock()
    this.drop((m) => m.at < now - CHAT_KEEP_DAYS * DAY)
    const log = this.store.state.chatLog
    for (const [uid, times] of Object.entries(log)) {
      const keep = times.filter((t) => t > now - DAY)
      if (keep.length === 0) delete log[uid]
      else log[uid] = keep
    }
  }

  private drop(gone: (m: { id: number; from: string; to: string; at: number }) => boolean): void {
    const s = this.store.state
    const keep = s.chat.filter((m) => !gone(m))
    if (keep.length === s.chat.length) return
    s.chat = keep
    this.store.touch()
  }
}
