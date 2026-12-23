import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Appearance, SignId } from '@stray/protocol'

export interface Identity {
  tokenHash: string
  createdAt: number
}
export interface Pet {
  name: string
  appearance: Appearance
  level: number
  code: string
}
export interface Friendship {
  id: number
  requester: string
  addressee: string
  status: 'pending' | 'accepted' | 'blocked'
  blockedBy: string | null
  /** the code the blocker knew, once the blocked person changed theirs */
  blockedCode?: string
  createdAt: number
}
export interface WaitingChat {
  id: number
  from: string
  to: string
  text: string
  about: SignId | null
  at: number
}
export interface State {
  version: 1
  nextFriendId: number
  identities: Record<string, Identity>
  pets: Record<string, Pet>
  /** the person's name per uid, for those who set one */
  people: Record<string, string>
  friendships: Friendship[]
  /** friend request timestamps per uid (the 20 a day limit survives a restart) */
  requestLog: Record<string, number[]>
  /** when somebody changed their friend code, for a day */
  codeLog: Record<string, number[]>
  /** chat messages nobody has picked up yet */
  chat: WaitingChat[]
  nextChatId: number
  /** when somebody sent a message, for a day (the rate limit); no text, no reader */
  chatLog: Record<string, number[]>
  /** uids that switched chat off */
  chatOff: string[]
}

const emptyState = (): State => ({
  version: 1,
  nextFriendId: 1,
  identities: {},
  pets: {},
  people: {},
  friendships: [],
  requestLog: {},
  codeLog: {},
  chat: [],
  nextChatId: 1,
  chatLog: {},
  chatOff: []
})

/** JSON file store. Writes go to a temp file first, then rename over the real one. */
export class Store {
  state: State
  private timer: NodeJS.Timeout | null = null
  private dirty = false
  constructor(
    private file: string | null,
    private debounceMs = 200
  ) {
    this.state = emptyState()
    if (file && existsSync(file)) {
      try {
        const s = JSON.parse(readFileSync(file, 'utf8')) as State
        if (s.version === 1) this.state = { ...emptyState(), ...s }
      } catch {
        // A corrupt file is moved aside, never overwritten silently.
        renameSync(file, `${file}.corrupt-${Date.now()}`)
      }
    }
  }
  touch(): void {
    if (!this.file) return
    this.dirty = true
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), this.debounceMs)
    this.timer.unref()
  }
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.file || !this.dirty) return
    this.dirty = false
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 })
    renameSync(tmp, this.file)
  }
}
