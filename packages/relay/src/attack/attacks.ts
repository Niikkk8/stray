import { RelayClient, type RawReply } from '../client/index.js'
import type { Appearance } from '@stray/protocol'
import type { RelayConfig } from '../server/config.js'
import { startRelay, type RunningRelay } from '../server/server.js'

export interface AttackResult {
  attack: string
  expected: string
  actual: string
  pass: boolean
}

const LOOK: Appearance = { coat: 'ginger', pattern: 'tabby', eyes: 'green', accessory: 'none' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Cat = {
  c: RelayClient
  uid: string
  code: string
  inbox: Array<{ from: string; event: string; payload: Record<string, unknown> }>
}

async function cat(url: string, name: string): Promise<Cat> {
  const c = new RelayClient({ url })
  const id = await c.connect()
  const code = await c.upsertPet(name, LOOK, 1)
  const inbox: Cat['inbox'] = []
  c.onRaw((f) => {
    const m = f as { push?: string; from: string; event: string; payload: Record<string, unknown> }
    if (m.push === 'msg') inbox.push({ from: m.from, event: m.event, payload: m.payload })
  })
  return { c, uid: id.uid, code, inbox }
}

async function befriend(a: Cat, b: Cat): Promise<void> {
  await a.c.requestFriend(b.code)
  const rows = await b.c.listFriends()
  const row = rows.find((r) => r.uid === a.uid)!
  await b.c.respondFriend(row.id, 'accept')
}

/** A visit that both sides agreed on: guest visits host, host says ok. Returns the visit id. */
async function activeVisit(guest: Cat, host: Cat, visitId: string): Promise<string> {
  await guest.c.call('send', {
    channel: `pet:${host.uid}`,
    event: 'visit',
    payload: { visitId, from: guest.uid, name: 'Guest', appearance: LOOK, level: 1 }
  })
  await host.c.call('send', { channel: `pet:${guest.uid}`, event: 'visit_ok', payload: { visitId } })
  return visitId
}

const sendTo = (from: Cat, to: Cat | string, event: string, payload: unknown): Promise<RawReply> =>
  from.c.call('send', { channel: `pet:${typeof to === 'string' ? to : to.uid}`, event, payload })

/** chat.send as an attacker would: any value as text. Returns the status, or the error. */
const chat = async (from: Cat, to: string, text: unknown): Promise<string> => {
  const r = await from.c.call('chat.send', { to, text })
  return r.ok ? String(r.status) : String(r.error)
}

const err = (r: RawReply) => (r.ok ? 'accepted' : String(r.error))

async function withServer<T>(over: Partial<RelayConfig>, fn: (url: string, s: RunningRelay) => Promise<T>): Promise<T> {
  const s = await startRelay({ port: 0, dataDir: null, newIdentitiesPerHour: 10_000, maxConnsPerIp: 500, ...over })
  try {
    return await fn(s.url, s)
  } finally {
    await s.stop()
  }
}

type Attack = {
  attack: string
  expected: string
  run: (url: string, s: RunningRelay) => Promise<{ actual: string; pass: boolean }>
  server?: Partial<RelayConfig>
}

const expectError = (r: RawReply, code: string) => ({ actual: err(r), pass: !r.ok && r.error === code })

export const ATTACKS: Attack[] = [
  {
    attack: "send to a stranger's channel",
    expected: 'not_allowed, victim receives nothing',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        v = await cat(url, 'Victim')
      const r = await sendTo(a, v, 'mess', { visitId: 'x1', print: 'paw' })
      await sleep(50)
      return {
        actual: `${err(r)}, victim got ${v.inbox.length}`,
        pass: !r.ok && r.error === 'not_allowed' && v.inbox.length === 0
      }
    }
  },
  {
    attack: "listen on another cat's channel",
    expected: 'unknown_op, attacker receives nothing',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        v = await cat(url, 'Victim'),
        f = await cat(url, 'Friend')
      await befriend(f, v)
      const r = await a.c.call('subscribe', { channel: `pet:${v.uid}` })
      await sendTo(f, v, 'visit', { visitId: 'listen1', from: f.uid, name: 'F', appearance: LOOK, level: 1 })
      await sleep(80)
      return {
        actual: `${err(r)}, attacker got ${a.inbox.length}, victim got ${v.inbox.length}`,
        pass: !r.ok && r.error === 'unknown_op' && a.inbox.length === 0 && v.inbox.length === 1
      }
    }
  },
  {
    attack: 'unlisted message type',
    expected: 'unknown_event',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      return expectError(await sendTo(a, f, 'teleport', { visitId: 'x1' }), 'unknown_event')
    }
  },
  {
    attack: 'event name "constructor" (prototype trick)',
    expected: 'unknown_event',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      return expectError(await sendTo(a, f, 'constructor', { visitId: 'x1' }), 'unknown_event')
    }
  },
  {
    attack: 'unknown item id in steal',
    expected: 'bad_item',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'item1')
      return expectError(await sendTo(a, f, 'steal', { visitId: id, item: 'diamond' }), 'bad_item')
    }
  },
  {
    attack: 'item id that is not in the list (a removed id)',
    expected: 'bad_item',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'item2')
      return expectError(await sendTo(a, f, 'steal', { visitId: id, item: 'wallet' }), 'bad_item')
    }
  },
  {
    attack: 'coat and accessory ids that are not in the list (white, collar)',
    expected: 'bad_appearance',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      return expectError(
        await sendTo(a, f, 'visit', {
          visitId: 'old1',
          from: a.uid,
          name: 'M',
          appearance: { ...LOOK, coat: 'white', accessory: 'collar' },
          level: 1
        }),
        'bad_appearance'
      )
    }
  },
  {
    attack: 'unknown cat design id in visit',
    expected: 'bad_appearance',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      return expectError(
        await sendTo(a, f, 'visit', {
          visitId: 'd1',
          from: a.uid,
          name: 'M',
          appearance: { ...LOOK, coat: 'neon' },
          level: 1
        }),
        'bad_appearance'
      )
    }
  },
  {
    attack: 'out-of-range position (x=500, y=-20)',
    expected: 'delivered, clamped to x=100 y=0',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'pos1')
      const r = await sendTo(a, f, 'mess', { visitId: id, print: 'paw', x: 500, y: -20 })
      await sleep(50)
      const got = f.inbox.find((m) => m.event === 'mess')
      return {
        actual: `${err(r)}, x=${String(got?.payload.x)} y=${String(got?.payload.y)}`,
        pass: r.ok && got?.payload.x === 100 && got?.payload.y === 0
      }
    }
  },
  {
    attack: 'non-number position ("50", null)',
    expected: 'bad_position',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'pos2')
      const r1 = await sendTo(a, f, 'mess', { visitId: id, print: 'paw', x: '50' })
      const r2 = await sendTo(a, f, 'mess', { visitId: id, print: 'paw', y: null })
      return {
        actual: `${err(r1)}, ${err(r2)}`,
        pass: !r1.ok && r1.error === 'bad_position' && !r2.ok && r2.error === 'bad_position'
      }
    }
  },
  {
    attack: 'extra field in a message',
    expected: 'extra_field (and bad_args for an extra frame key)',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'extra1')
      const r1 = await sendTo(a, f, 'mess', { visitId: id, print: 'paw', cmd: 'rm -rf' })
      const r2 = await a.c.call('send', {
        channel: `pet:${f.uid}`,
        event: 'shoo',
        payload: { visitId: id },
        as: 'admin'
      })
      return {
        actual: `${err(r1)}, ${err(r2)}`,
        pass: !r1.ok && r1.error === 'extra_field' && !r2.ok && r2.error === 'bad_args'
      }
    }
  },
  {
    attack: 'oversize frame (> 2 KB)',
    expected: 'connection closed with 1009',
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      a.c.sendRaw(JSON.stringify({ id: 'big', op: 'ping', pad: 'x'.repeat(3000) }))
      await sleep(200)
      return {
        actual: `open=${a.c.isOpen}, close code ${String(a.c.lastCloseCode)}`,
        pass: !a.c.isOpen && a.c.lastCloseCode === 1009
      }
    }
  },
  {
    attack: 'flood: 120 frames at once',
    expected: 'most refused with rate_limited',
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      let limited = 0,
        ok = 0
      a.c.onRaw((f) => {
        const r = f as { ok?: boolean; error?: string }
        if (r.error === 'rate_limited') limited++
        else if (r.ok) ok++
      })
      for (let i = 0; i < 120; i++) a.c.sendRaw(JSON.stringify({ id: `f${i}`, op: 'ping' }))
      await sleep(400)
      return { actual: `${ok} served, ${limited} rate_limited`, pass: limited >= 80 && ok <= 40 }
    }
  },
  {
    attack: 'guess friend codes fast (15 lookups)',
    expected: 'locked out after 10; the real code also refused while locked',
    server: {},
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        v = await cat(url, 'Victim')
      const results: string[] = []
      for (let i = 0; i < 15; i++)
        results.push(err(await a.c.call('friend.request', { code: `otter-comet-${10 + i}` })))
      const real = await a.c.call('friend.request', { code: v.code })
      const limited = results.filter((x) => x === 'rate_limited').length
      return {
        actual: `${limited} of 15 locked, real code: ${err(real)}`,
        pass: limited >= 4 && !real.ok && real.error === 'rate_limited'
      }
    }
  },
  {
    attack: 'steal without a visit',
    expected: 'unknown_visit',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      return expectError(await sendTo(a, f, 'steal', { visitId: 'nothing', item: 'fish' }), 'unknown_visit')
    }
  },
  {
    attack: 'steal while the visit is still unanswered',
    expected: 'wrong_state',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      await sendTo(a, f, 'visit', { visitId: 'pend1', from: a.uid, name: 'M', appearance: LOOK, level: 1 })
      return expectError(await sendTo(a, f, 'steal', { visitId: 'pend1', item: 'fish' }), 'wrong_state')
    }
  },
  {
    attack: 'drop without a steal',
    expected: 'wrong_state',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'drop1')
      return expectError(await sendTo(a, f, 'drop', { visitId: id, item: 'fish' }), 'wrong_state')
    }
  },
  {
    attack: 'second steal while carrying one',
    expected: 'wrong_state',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'two1')
      const first = await sendTo(a, f, 'steal', { visitId: id, item: 'fish' })
      const r = await sendTo(a, f, 'steal', { visitId: id, item: 'sock' })
      return { actual: `first ${err(first)}, second ${err(r)}`, pass: first.ok && !r.ok && r.error === 'wrong_state' }
    }
  },
  {
    attack: 'steal and drop a different item than carried',
    expected: 'wrong_state',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'swap1')
      await sendTo(a, f, 'steal', { visitId: id, item: 'fish' })
      return expectError(await sendTo(a, f, 'drop', { visitId: id, item: 'key' }), 'wrong_state')
    }
  },
  {
    attack: 'steal after being shooed',
    expected: 'wrong_state',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'shoo1')
      await sendTo(f, a, 'shoo', { visitId: id })
      return expectError(await sendTo(a, f, 'steal', { visitId: id, item: 'fish' }), 'wrong_state')
    }
  },
  {
    attack: 'guest forges visit_ok for its own visit',
    expected: 'wrong_role',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      await sendTo(a, f, 'visit', { visitId: 'forge1', from: a.uid, name: 'M', appearance: LOOK, level: 1 })
      return expectError(await sendTo(a, f, 'visit_ok', { visitId: 'forge1' }), 'wrong_role')
    }
  },
  {
    attack: 'guest sends shoo to the host',
    expected: 'wrong_role',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'shoo2')
      return expectError(await sendTo(a, f, 'shoo', { visitId: id }), 'wrong_role')
    }
  },
  {
    attack: "third cat joins someone else's visit",
    expected: 'wrong_role',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend'),
        x = await cat(url, 'Third')
      await befriend(a, f)
      await befriend(x, f)
      const id = await activeVisit(a, f, 'third1')
      return expectError(await sendTo(x, f, 'mess', { visitId: id, print: 'paw' }), 'wrong_role')
    }
  },
  {
    attack: 'forged "from" in the visit payload',
    expected: 'bad_from',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend'),
        v = await cat(url, 'Victim')
      await befriend(a, f)
      return expectError(
        await sendTo(a, f, 'visit', { visitId: 'from1', from: v.uid, name: 'Victim', appearance: LOOK, level: 1 }),
        'bad_from'
      )
    }
  },
  {
    attack: 'visit to self',
    expected: 'self_channel',
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      return expectError(
        await sendTo(a, a, 'visit', { visitId: 'self1', from: a.uid, name: 'M', appearance: LOOK, level: 1 }),
        'self_channel'
      )
    }
  },
  {
    attack: 'send after being blocked',
    expected: 'not_allowed; re-adding by code gives not_found',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const row = (await f.c.listFriends()).find((r) => r.uid === a.uid)!
      await f.c.respondFriend(row.id, 'block')
      const r = await sendTo(a, f, 'visit', { visitId: 'blk1', from: a.uid, name: 'M', appearance: LOOK, level: 1 })
      const again = await a.c.call('friend.request', { code: f.code })
      return {
        actual: `${err(r)}; request: ${again.ok ? String(again.status) : err(again)}`,
        pass: !r.ok && r.error === 'not_allowed' && again.ok && again.status === 'not_found'
      }
    }
  },
  {
    attack: 'send after being removed as friend, mid-visit',
    expected: 'not_allowed',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const id = await activeVisit(a, f, 'rm1')
      const row = (await f.c.listFriends()).find((r) => r.uid === a.uid)!
      await f.c.respondFriend(row.id, 'remove')
      return expectError(await sendTo(a, f, 'mess', { visitId: id, print: 'paw' }), 'not_allowed')
    }
  },
  {
    attack: 'visit flood (7 visits in a minute)',
    expected: 'rate_limited after 5',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const out: string[] = []
      for (let i = 0; i < 7; i++)
        out.push(
          err(await sendTo(a, f, 'visit', { visitId: `fl${i}`, from: a.uid, name: 'M', appearance: LOOK, level: 1 }))
        )
      return {
        actual: out.join(' '),
        pass: out[5] === 'rate_limited' && out[6] === 'rate_limited' && out[0] === 'accepted'
      }
    }
  },
  {
    attack: 'send before hello',
    expected: 'not_authenticated',
    run: async (url) => {
      const c = new RelayClient({ url })
      await c.open()
      const r = await c.call('send', {
        channel: `pet:${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`,
        event: 'shoo',
        payload: { visitId: 'a' }
      })
      c.close()
      return expectError(r, 'not_authenticated')
    }
  },
  {
    attack: 'second hello to switch identity',
    expected: 'already_authenticated',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        v = await cat(url, 'Victim')
      return expectError(await a.c.call('hello', { uid: v.uid, token: 'guess' }), 'already_authenticated')
    }
  },
  {
    attack: "reuse another uid's id with own token / a made-up token",
    expected: 'bad_token for both',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        v = await cat(url, 'Victim')
      const c1 = new RelayClient({ url })
      await c1.open()
      const r1 = await c1.call('hello', { uid: v.uid, token: a.c.identity!.token })
      const c2 = new RelayClient({ url })
      await c2.open()
      const r2 = await c2.call('hello', { token: 'AAAAAAAAAAAAAAAAAAAAAAAA' }) // check-secrets:allow fake value
      c1.close()
      c2.close()
      return {
        actual: `${err(r1)}, ${err(r2)}`,
        pass: !r1.ok && r1.error === 'bad_token' && !r2.ok && r2.error === 'bad_token'
      }
    }
  },
  {
    attack: 'malformed JSON and non-object frames',
    expected: 'bad_frame, server keeps serving',
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      const seen: string[] = []
      a.c.onRaw((f) => {
        const r = f as { error?: string }
        if (r.error) seen.push(r.error)
      })
      a.c.sendRaw('{not json')
      a.c.sendRaw('[1,2,3]')
      a.c.sendRaw('"str"')
      await sleep(100)
      const after = await a.c.call('ping')
      return {
        actual: `${seen.join(',')}; ping ${after.ok ? 'ok' : 'failed'}`,
        pass: seen.length === 3 && seen.every((s) => s === 'bad_frame') && after.ok
      }
    }
  },
  {
    attack: 'unknown op / __proto__ op',
    expected: 'unknown_op',
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      const r1 = await a.c.call('__proto__')
      const r2 = await a.c.call('admin.dump')
      return {
        actual: `${err(r1)}, ${err(r2)}`,
        pass: !r1.ok && r1.error === 'unknown_op' && !r2.ok && r2.error === 'unknown_op'
      }
    }
  },
  {
    attack: 'more prints than the cap in one visit (cap 4 here)',
    expected: 'wrong_state on the 5th print',
    server: { maxMessPerVisit: 4 },
    run: async (url) => {
      const g = await cat(url, 'Mallory'),
        h = await cat(url, 'Host')
      await befriend(g, h)
      const v = await activeVisit(g, h, 'v-prints')
      const out: string[] = []
      for (let i = 0; i < 6; i++) out.push(err(await sendTo(g, h, 'mess', { visitId: v, print: 'paw' })))
      return {
        actual: out.join(' '),
        pass: out.slice(0, 4).every((x) => x === 'accepted') && out.slice(4).every((x) => x === 'wrong_state')
      }
    }
  },
  {
    attack: 'stay connected and say nothing (idle timeout 300 ms here)',
    expected: 'connection closed with 1001',
    server: { idleTimeoutMs: 300, sweepMs: 100 },
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      await sleep(800)
      return {
        actual: `open=${a.c.isOpen}, close code ${String(a.c.lastCloseCode)}`,
        pass: !a.c.isOpen && a.c.lastCloseCode === 1001
      }
    }
  },
  {
    attack: 'POST a large JSON body to the HTTP endpoints',
    expected: '413, body not read',
    run: async (url) => {
      const http = url.replace('ws://', 'http://')
      const r = await fetch(`${http}/admin/codes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pad: 'x'.repeat(100_000) })
      }).catch(() => null)
      return { actual: r ? String(r.status) : 'connection reset', pass: r === null || r.status === 413 }
    }
  },
  {
    attack: 'start the relay on a public address without the flag',
    expected: 'refuses to start',
    run: async () => {
      const refused = await startRelay({ host: '0.0.0.0', port: 0, dataDir: null }).then(
        async (s) => {
          await s.stop()
          return false
        },
        () => true
      )
      return { actual: refused ? 'refused' : 'started', pass: refused }
    }
  },
  {
    attack: 'open many connections from one IP (cap 3)',
    expected: 'extra connections closed with 1013',
    server: { maxConnsPerIp: 3 },
    run: async (url) => {
      const cs: RelayClient[] = []
      for (let i = 0; i < 6; i++) {
        const c = new RelayClient({ url })
        await c.open()
        cs.push(c)
      }
      await sleep(200)
      const closed = cs.filter((c) => !c.isOpen && c.lastCloseCode === 1013).length
      cs.forEach((c) => c.close())
      return { actual: `${closed} of 6 refused`, pass: closed === 3 }
    }
  },
  {
    attack: 'create many identities from one IP (cap 5 an hour)',
    expected: 'rate_limited after 5',
    server: { newIdentitiesPerHour: 5 },
    run: async (url) => {
      const out: string[] = []
      for (let i = 0; i < 8; i++) {
        const c = new RelayClient({ url })
        await c.open()
        out.push(err(await c.call('hello')))
        c.close()
      }
      const limited = out.filter((x) => x === 'rate_limited').length
      return { actual: `${8 - limited} created, ${limited} refused`, pass: limited === 3 }
    }
  },
  {
    attack: 'brute-force tokens (12 wrong tries)',
    expected: 'locked out; a valid token is refused while locked',
    server: { authFailsPerMin: 5 },
    run: async (url) => {
      const owner = await cat(url, 'Owner')
      const out: string[] = []
      for (let i = 0; i < 12; i++) {
        const c = new RelayClient({ url })
        await c.open()
        out.push(err(await c.call('hello', { token: `wrong-token-${i}-xxxxxxxxxxxx` })))
        c.close()
      }
      const c = new RelayClient({ url })
      await c.open()
      const good = await c.call('hello', { token: owner.c.identity!.token })
      c.close()
      return {
        actual: `${out.filter((x) => x === 'rate_limited').length} locked, valid token: ${err(good)}`,
        pass: out.filter((x) => x === 'rate_limited').length >= 5 && !good.ok && good.error === 'rate_limited'
      }
    }
  },
  {
    attack: 'blocked, back with a new account and the old friend code after it was changed',
    expected: 'not_found, and the new code shows up nowhere',
    run: async (url) => {
      const v = await cat(url, 'Victim'),
        a = await cat(url, 'Mallory'),
        second = await cat(url, 'Mallory2')
      await a.c.requestFriend(v.code)
      const row = (await v.c.listFriends()).find((r) => r.uid === a.uid)!
      await v.c.respondFriend(row.id, 'block')
      await second.c.requestFriend(v.code) // an open request, to read the new code from
      const now = await v.c.changeCode()
      const third = await cat(url, 'Mallory3')
      const old = await third.c.requestFriend(v.code)
      const seen = JSON.stringify([await a.c.listFriends(), await second.c.listFriends()])
      const known = await a.c.requestFriend(now!)
      return {
        actual: `old code ${old}, ${seen === '[[],[]]' ? 'lists empty' : 'LISTED'}, blocked account with the new code ${known}`,
        pass: old === 'not_found' && seen === '[[],[]]' && known === 'not_found'
      }
    }
  },
  {
    attack: 'block somebody to keep seeing their friend code after they change it',
    expected: 'the list shows the old code',
    run: async (url) => {
      const v = await cat(url, 'Victim'),
        a = await cat(url, 'Mallory')
      await befriend(a, v)
      const row = (await a.c.listFriends()).find((r) => r.uid === v.uid)!
      await a.c.respondFriend(row.id, 'block')
      const now = await v.c.changeCode()
      const shown = (await a.c.listFriends())[0]?.code
      return { actual: shown === v.code ? 'old code' : 'NEW CODE', pass: shown === v.code && now !== v.code }
    }
  },
  {
    attack: "read a stranger's own name by sending them a request, or store a hostile one",
    expected: 'no name in the list, bad_name four times',
    run: async (url) => {
      const v = await cat(url, 'Victim'),
        a = await cat(url, 'Mallory')
      await v.c.setPerson('Real Name')
      await a.c.requestFriend(v.code)
      const row = (await a.c.listFriends())[0]!
      const out: string[] = []
      for (const name of ['x'.repeat(25), 'a\nb', { toString: 1 }, ' '])
        out.push(err(await a.c.call('pet.person', { name })))
      return {
        actual: `${row.person ?? 'no name'}, ${out.join(' ')}`,
        pass: !('person' in row) && out.every((x) => x === 'bad_name')
      }
    }
  },
  {
    attack: 'change your own code over and over, or try to choose it',
    expected: 'bad_args, 3 changes, then limit',
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      const chosen = err(await a.c.call('pet.newcode', { code: 'able-able-00' }))
      const out: string[] = []
      for (let i = 0; i < 5; i++) out.push(String((await a.c.call('pet.newcode')).status))
      return {
        actual: `${chosen}, ${out.join(' ')}`,
        pass: chosen === 'bad_args' && out.join(' ') === 'ok ok ok limit limit'
      }
    }
  },
  {
    attack: 'more than 20 friend requests in a day (cap 3 here)',
    expected: 'limit on the 4th',
    server: { friendRequestsPerDay: 3, lookupsPerMin: 1000 },
    run: async (url) => {
      const a = await cat(url, 'Mallory')
      const targets: Cat[] = []
      for (let i = 0; i < 5; i++) targets.push(await cat(url, `Target${'ABCDE'[i]}`))
      const out: string[] = []
      for (const t of targets) {
        const r = await a.c.call('friend.request', { code: t.code })
        out.push(r.ok ? String(r.status) : err(r))
      }
      return {
        actual: out.join(' '),
        pass: out.slice(0, 3).every((x) => x === 'sent') && out[3] === 'limit' && out[4] === 'limit'
      }
    }
  },
  {
    attack: 'chat to a stranger, to yourself and to a pending request',
    expected: 'not_friend each time, nothing waits for the victim',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        v = await cat(url, 'Victim')
      const out = [await chat(a, v.uid, 'hi'), await chat(a, a.uid, 'hi')]
      await a.c.requestFriend(v.code)
      out.push(await chat(a, v.uid, 'hi'))
      const waits = (await v.c.syncChat()).messages.length
      return { actual: `${out.join(' ')}, ${waits} waiting`, pass: out.every((x) => x === 'not_friend') && waits === 0 }
    }
  },
  {
    attack: 'chat after being blocked, with a message already waiting',
    expected: 'not_friend, and the waiting one is gone',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        v = await cat(url, 'Victim')
      await befriend(a, v)
      const first = await chat(a, v.uid, 'hello')
      await v.c.respondFriend((await v.c.listFriends())[0]!.id, 'block')
      const after = await chat(a, v.uid, 'why')
      const waits = (await v.c.syncChat()).messages.length
      return {
        actual: `${first}, then ${after}, ${waits} waiting`,
        pass: first === 'sent' && after === 'not_friend' && waits === 0
      }
    }
  },
  {
    attack: 'chat text that is too long, empty, multi-line, hidden or reversed',
    expected: 'bad each time',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const texts = [
        'x'.repeat(201),
        '',
        ' ',
        'two\nlines',
        'evil\u202Etxt.exe',
        'zero\u200Bwidth',
        'bell\u0007',
        42,
        null,
        { a: 1 }
      ]
      const out: string[] = []
      for (const t of texts) out.push(await chat(a, f.uid, t))
      return { actual: out.join(' '), pass: out.every((x) => x === 'bad') }
    }
  },
  {
    attack: 'chat flood: 30 messages at once',
    expected: '10 sent, the rest limit, still limited after the friend picked them up',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const out: string[] = []
      for (let i = 0; i < 30; i++) {
        out.push(await chat(a, f.uid, `spam ${i}`))
        await sleep(55) // stay under the frame limit, which would hide this one
      }
      const got = (await f.c.syncChat()).messages
      await f.c.ackChat(got.map((m) => m.id))
      const after = await chat(a, f.uid, 'again')
      const sent = out.filter((x) => x === 'sent').length
      return {
        actual: `${sent} sent, ${out.filter((x) => x === 'limit').length} limit, after pickup ${after}`,
        pass: sent === 10 && out.length - sent === out.filter((x) => x === 'limit').length && after === 'limit'
      }
    }
  },
  {
    attack: 'forge the sender or the sign of a chat message, or smuggle extra fields',
    expected: 'bad_args, bad, and the reader sees the real sender',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const forged = err(await a.c.call('chat.send', { to: f.uid, text: 'hi', from: 'someone-else' }))
      const sign = String((await a.c.call('chat.send', { to: f.uid, text: 'hi', about: 'nuke' })).status)
      await chat(a, f.uid, 'plain')
      const from = (await f.c.syncChat()).messages.map((m) => (m.from === a.uid ? 'Mallory' : 'forged'))
      return {
        actual: `${forged}, ${sign}, from ${from.join(' ')}`,
        pass: forged === 'bad_args' && sign === 'bad' && from.length === 1 && from[0] === 'Mallory'
      }
    }
  },
  {
    attack: "read or delete someone else's waiting messages",
    expected: 'reads nothing, deletes nothing',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        x = await cat(url, 'X'),
        y = await cat(url, 'Y')
      await befriend(x, y)
      await befriend(a, y)
      await chat(x, y.uid, 'private')
      const seen = (await a.c.syncChat()).messages.length
      const ids = (await y.c.syncChat()).messages.map((m) => m.id)
      await a.c.ackChat(ids)
      await x.c.ackChat(ids)
      const left = (await y.c.syncChat()).messages.length
      return { actual: `read ${seen}, ${left} still waiting for the reader`, pass: seen === 0 && left === 1 }
    }
  },
  {
    attack: 'chat to someone who switched chat off',
    expected: 'off, and nothing is kept',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      await f.c.setChat(false)
      const r = await chat(a, f.uid, 'hi')
      await f.c.setChat(true)
      const waits = (await f.c.syncChat()).messages.length
      return { actual: `${r}, ${waits} waiting`, pass: r === 'off' && waits === 0 }
    }
  },
  {
    attack: 'send chat text as a visit message',
    expected: 'unknown_event, extra_field',
    run: async (url) => {
      const a = await cat(url, 'Mallory'),
        f = await cat(url, 'Friend')
      await befriend(a, f)
      const e1 = err(await sendTo(a, f, 'chat', { visitId: 'c1', text: 'hi' }))
      const e2 = err(await sendTo(a, f, 'reply', { visitId: 'c1', reply: 'yes', text: 'hi' }))
      return { actual: `${e1}, ${e2}`, pass: e1 === 'unknown_event' && e2 === 'extra_field' && f.inbox.length === 0 }
    }
  }
]

export async function runAttacks(): Promise<AttackResult[]> {
  const results: AttackResult[] = []
  // Most attacks share one server; each makes its own identities. The ones that change a
  // limit that is per IP get a server of their own so they cannot lock the others out.
  const shared = await startRelay({
    port: 0,
    dataDir: null,
    newIdentitiesPerHour: 10_000,
    maxConnsPerIp: 500,
    authFailsPerMin: 10_000,
    lookupsPerMin: 10_000
  })
  try {
    for (const a of ATTACKS) {
      let out: { actual: string; pass: boolean }
      try {
        out = a.server ? await withServer(a.server, (url, s) => a.run(url, s)) : await a.run(shared.url, shared)
      } catch (e) {
        out = { actual: `harness error: ${e instanceof Error ? e.message : String(e)}`, pass: false }
      }
      results.push({ attack: a.attack, expected: a.expected, ...out })
    }
  } finally {
    await shared.stop()
  }
  return results
}

export function table(rs: AttackResult[]): string {
  const w = (k: keyof AttackResult, min: number) => Math.max(min, ...rs.map((r) => String(r[k]).length))
  const wa = w('attack', 6),
    we = w('expected', 8),
    wc = w('actual', 6)
  const row = (a: string, e: string, c: string, p: string) =>
    `| ${a.padEnd(wa)} | ${e.padEnd(we)} | ${c.padEnd(wc)} | ${p.padEnd(4)} |`
  return [
    row('attack', 'expected', 'actual', 'pass'),
    row('-'.repeat(wa), '-'.repeat(we), '-'.repeat(wc), '----'),
    ...rs.map((r) => row(r.attack, r.expected, r.actual, r.pass ? 'PASS' : 'FAIL'))
  ].join('\n')
}
