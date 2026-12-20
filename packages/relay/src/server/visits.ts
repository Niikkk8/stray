import type { ItemId } from '@stray/protocol'
import type { VisitMessage } from '@stray/protocol'
import type { ErrorCode } from '@stray/protocol'
import type { RelayConfig } from './config.js'

/** Signs plus replies one person may send in a minute. */
export const SIGNS_PER_MIN = 10

interface Visit {
  id: string
  guest: string
  host: string
  state: 'pending' | 'active'
  expiresAt: number
  carrying: ItemId | null
  shooed: boolean
  mess: number
}

type VisitCheck = { ok: true } | { ok: false; error: ErrorCode }

/**
 * Visit state rules the server enforces on top of the whitelist. Postgres policies cannot do
 * this: they only see "who may publish to which topic", not the content of a message.
 * Memory only; visits are short and a restart drops them (the cats go home).
 */
export class VisitTracker {
  private visits = new Map<string, Visit>()
  /** times of recent signs and replies, per sender */
  private signs = new Map<string, number[]>()
  constructor(private cfg: RelayConfig) {}

  private get(id: string): Visit | undefined {
    const v = this.visits.get(id)
    if (v && this.cfg.clock() > v.expiresAt) {
      this.visits.delete(id)
      return undefined
    }
    return v
  }

  private openFor(guest: string): Visit | undefined {
    for (const id of this.visits.keys()) {
      const v = this.get(id)
      if (v && v.guest === guest) return v
    }
    return undefined
  }

  /**
   * Check a message from `sender` to the channel owned by `target`, and apply it.
   * Nothing changes if the check fails.
   */
  apply(sender: string, target: string, m: VisitMessage): VisitCheck {
    const fail = (error: ErrorCode): VisitCheck => ({ ok: false, error })
    if (sender === target) return fail('self_channel')
    const now = this.cfg.clock()

    if (m.type === 'visit') {
      if (m.from !== sender) return fail('bad_from')
      if (this.visits.has(m.visitId) && this.get(m.visitId)) return fail('visit_busy')
      if (this.openFor(sender)) return fail('visit_busy')
      this.visits.set(m.visitId, {
        id: m.visitId,
        guest: sender,
        host: target,
        state: 'pending',
        expiresAt: now + this.cfg.answerMs + this.cfg.answerGraceMs,
        carrying: null,
        shooed: false,
        mess: 0
      })
      return { ok: true }
    }

    // signs and their replies stand alone: friendship is checked by the caller, only the rate is checked here
    if (m.type === 'sign' || m.type === 'reply') {
      const recent = (this.signs.get(sender) ?? []).filter((t) => now - t < 60_000)
      if (recent.length >= SIGNS_PER_MIN) return fail('rate_limited')
      this.signs.set(sender, [...recent, now])
      return { ok: true }
    }

    const v = this.get(m.visitId)
    if (!v) return fail('unknown_visit')
    const isGuest = sender === v.guest && target === v.host
    const isHost = sender === v.host && target === v.guest
    if (!isGuest && !isHost) return fail('wrong_role')

    switch (m.type) {
      case 'visit_ok':
      case 'visit_no':
        if (!isHost) return fail('wrong_role')
        if (v.state !== 'pending') return fail('wrong_state')
        if (m.type === 'visit_no') this.visits.delete(v.id)
        else {
          v.state = 'active'
          v.expiresAt = now + this.cfg.visitMs
        }
        return { ok: true }
      case 'visit_end':
        if ((m.by === 'host') !== isHost) return fail('wrong_role')
        this.visits.delete(v.id)
        return { ok: true }
      case 'steal':
        if (!isGuest) return fail('wrong_role')
        if (v.state !== 'active' || v.shooed || v.carrying) return fail('wrong_state')
        v.carrying = m.item
        return { ok: true }
      case 'drop':
        if (!isGuest) return fail('wrong_role')
        if (v.state !== 'active' || v.carrying !== m.item) return fail('wrong_state')
        v.carrying = null
        return { ok: true }
      case 'shoo':
        if (!isHost) return fail('wrong_role')
        if (v.state !== 'active' || v.shooed) return fail('wrong_state')
        v.shooed = true
        return { ok: true }
      case 'mess':
        if (!isGuest) return fail('wrong_role')
        if (v.state !== 'active' || v.shooed || v.mess >= this.cfg.maxMessPerVisit) return fail('wrong_state')
        v.mess += 1
        return { ok: true }
    }
  }

  /** A friendship ended or was blocked: any visit between the pair stops. */
  endBetween(a: string, b: string): void {
    for (const [id, v] of this.visits) {
      if ((v.guest === a && v.host === b) || (v.guest === b && v.host === a)) this.visits.delete(id)
    }
  }

  sweep(): void {
    for (const id of [...this.visits.keys()]) this.get(id)
    const now = this.cfg.clock()
    for (const [uid, times] of this.signs) if (times.every((t) => now - t >= 60_000)) this.signs.delete(uid)
  }

  size(): number {
    return this.visits.size
  }
}
