// A block made while offline, or one the server did not answer, exists only on this computer: the other
// person would still be a friend there and see when you are online. So it is said again whenever the
// friends list is read, until the server has it.
import type { RelayFriend } from './relay/transport'

interface Port {
  friends: readonly RelayFriend[]
  respond(id: number, action: 'block'): Promise<string>
}

export class BlockSync {
  private busy = false

  /** Safe to call from the friends callback: `respond` reads the list again, which lands here again. */
  async run(port: Port, blocked: readonly string[]): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      for (const f of port.friends.filter((x) => x.kind !== 'blocked' && blocked.includes(x.code)))
        await port.respond(f.id, 'block')
    } finally {
      this.busy = false
    }
  }
}
