// SupabaseTransport: a documented stub. The Supabase design (packages/protocol/supabase/migrations/001_friends.sql)
// has not been applied to a database, so this build makes no network calls through it.
//
// Plan for the real implementation (not written yet):
//   - supabase-js with the project URL and anon key only (never service_role), anonymous sign-in,
//     session stored locally.
//   - rpc stray.upsert_my_pet / send_friend_request / respond_friend / friends_overview.
//   - one private Realtime channel per user, topic `pet:<uid>`, joined with { private: true };
//     Presence for the online dot, Broadcast with event = message type for visits.
//   - every incoming payload goes through parseVisitMessage (the session already does this), and
//     the sender is taken from the channel, never from the payload's `from` (see "Known gap" in
//     the packages/protocol README).

import type { VisitMessage } from '@stray/protocol'
import type { FriendsTransport, IncomingHandler, Me } from './transport'

class NotConfiguredError extends Error {
  constructor() {
    super('not configured: friends over the internet are not set up in this build')
    this.name = 'NotConfiguredError'
  }
}

export class SupabaseTransport implements FriendsTransport {
  readonly kind = 'supabase' as const
  async connect(_me: Me): Promise<void> {
    throw new NotConfiguredError()
  }
  async disconnect(): Promise<void> {
    /* nothing to close */
  }
  isOnline(_friendCode: string): boolean {
    return false
  }
  sendVisit(_toCode: string, _msg: VisitMessage): void {
    throw new NotConfiguredError()
  }
  onMessage(_fn: IncomingHandler): () => void {
    throw new NotConfiguredError()
  }
}
