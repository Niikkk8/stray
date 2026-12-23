// Chat on top of a transport: what is sent, kept, unread and shown. Runs in the main process.
// The server checks friendship, length and limits; here are the rules of this computer.
import { CHAT_KEEP_DAYS, cleanChatText, type SignId } from '@stray/protocol'
import type { ChatLog } from './chatLog'
import { SOMEBODY } from './names'
import type { ChatIn, ChatPort } from './transport'

interface ChatDeps {
  log: ChatLog
  now: () => number
  /** chat is switched on */
  on: () => boolean
  /** may this friend write to you (not blocked here) */
  allowed: (code: string) => boolean
  /** something to draw again: messages, unread counts */
  changed: () => void
  /** new messages, one friend at a time, already stored */
  arrived: (code: string, messages: ChatIn[]) => void
}

/** Whose conversation the Messages window shows. */
export interface OpenChat {
  code: string | null
  /** the friend who was really on show; null when they had left before that */
  id: string | null
  /** what to call them, for when they are no longer in the list */
  name: string
  /** they left the friends list while their conversation was open */
  gone: boolean
}
export const NO_CHAT: OpenChat = { code: null, id: null, name: '', gone: false }

/**
 * Keeps the open conversation in step with the friends list. If that friend is no longer in it, nobody takes
 * their place: the next words typed would go to somebody else. The person picks. `sure` = the list is what the
 * server says; while connecting it can be empty for a moment, and that is no reason to say somebody left.
 */
export function keepOpen(
  open: OpenChat,
  friends: readonly { id: string; code: string; label: string; unread: number }[],
  sure: boolean
): OpenChat {
  if (open.gone) return open
  if (open.code !== null) {
    const f = friends.find((x) => x.code === open.code)
    if (f) return { code: f.code, id: f.id, name: f.label, gone: false }
    return sure ? { code: null, id: open.id, name: open.name || SOMEBODY, gone: true } : open
  }
  const f = friends.find((x) => x.unread > 0) ?? friends[0]
  return f ? { code: f.code, id: f.id, name: f.label, gone: false } : open
}

export class Chat {
  private port: ChatPort | null = null
  private off: (() => void) | null = null

  constructor(private d: ChatDeps) {}

  attach(port: ChatPort | null): void {
    this.off?.()
    this.port = port
    this.off = port?.onChat((messages, waiting) => this.onSync(messages, waiting)) ?? null
  }

  get ready(): boolean {
    return this.port?.chatReady === true
  }

  /** The server keeps the switch, so friends get a clear answer instead of silence. */
  tellServer(): void {
    void this.port?.setChat(this.d.on())
  }

  private onSync(messages: ChatIn[], waiting: ReadonlySet<number>): void {
    const settled = this.d.log.settle(waiting, this.d.now(), CHAT_KEEP_DAYS * 86_400_000)
    const mine = this.d.on() ? messages.filter((m) => this.d.allowed(m.code)) : []
    const fresh = this.d.log.receive(mine)
    if (settled || fresh.length) this.d.changed()
    for (const code of new Set(fresh.map((m) => m.code)))
      this.d.arrived(
        code,
        fresh.filter((m) => m.code === code)
      )
  }

  /** Shows the message at once and sends it. False = nothing sendable in it. */
  send(code: string, input: string, about: SignId | null): boolean {
    const text = cleanChatText(input)
    if (!text || !this.d.on()) return false
    const e = this.d.log.add(code, text, about, this.d.now())
    this.d.changed()
    void (this.port?.sendChat(code, text, about) ?? Promise.resolve({ status: 'offline' as const }))
      .catch(() => ({ status: 'error' as const }))
      .then((r) => {
        this.d.log.sent(e.key, r)
        this.d.changed()
      })
    return true
  }

  retry(code: string, key: number): void {
    const e = this.d.on() ? this.d.log.takeFailed(code, key) : null
    if (e) this.send(code, e.text, e.about)
  }

  read(code: string): void {
    if (this.d.log.read(code)) this.d.changed()
  }
  forget(code: string): void {
    this.d.log.forget(code)
    this.d.changed()
  }
}
