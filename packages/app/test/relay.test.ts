// Runs the RelayClient and the app's RelayTransport against a real relay process
// (packages/relay/dist/server/main.js, built by npm run build) on a random port with a throwaway data folder. The relay is
// started and stopped by PID inside this file. Skipped if the relay is not built.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { RelayClient } from '@stray/relay/client'
import { isValidCode, itemsForVisit, type VisitMessage } from '@stray/protocol'
import { RelayTransport, backoffMs, type RelayStatus } from '../src/friends/relay/transport'
import { FriendsSession } from '../src/friends/session'
import { realClock, type Me } from '../src/friends/transport'
import type { WorldCommand } from '../src/behaviour/world'

const RELAY_MAIN = resolve('..', 'relay', 'dist', 'server', 'main.js')
const HAVE_RELAY = existsSync(RELAY_MAIN)
let relayProc: ChildProcess | null = null
let port = 0
let dataDir = ''
const relayOut: string[] = []

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => res(p))
    })
    s.on('error', rej)
  })
}

function startRelay(): Promise<void> {
  return new Promise((res, rej) => {
    const p = spawn(process.execPath, [RELAY_MAIN, '--host', '127.0.0.1', '--port', String(port), '--data', dataDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    relayProc = p
    const t = setTimeout(() => rej(new Error('relay did not start')), 10_000)
    p.stdout!.on('data', (d) => {
      relayOut.push(String(d))
      if (String(d).includes('listening')) {
        clearTimeout(t)
        res()
      }
    })
    p.on('exit', () => {
      if (relayProc === p) relayProc = null
    })
  })
}

function stopRelay(): Promise<void> {
  const p = relayProc
  if (!p || p.exitCode !== null) return Promise.resolve()
  return new Promise((res) => {
    p.once('exit', () => res())
    process.kill(p.pid!)
  })
}

async function waitFor(pred: () => boolean, ms = 8000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

const me: Me = {
  userId: '00000000-0000-4000-8000-000000000000',
  code: 'biscuit-comet-23',
  name: 'Biscuit',
  person: '',
  appearance: { coat: 'lilac', pattern: 'tabby', eyes: 'green', accessory: 'scarf' }
}

before(async () => {
  if (!HAVE_RELAY) return
  port = await freePort()
  dataDir = mkdtempSync(join(tmpdir(), 'stray-relay-test-'))
  await startRelay()
})

after(async () => {
  await stopRelay()
  if (dataDir) rmSync(dataDir, { recursive: true, force: true })
})

test('backoff doubles to a cap with jitter', () => {
  assert.ok(backoffMs(1, () => 0.5) === 1000)
  assert.ok(backoffMs(3, () => 0.5) === 4000)
  assert.ok(backoffMs(20, () => 0.5) === 60_000)
  assert.ok(backoffMs(2, () => 0) === 1500 && backoffMs(2, () => 1) === 2500)
})

test('nothing listening: the transport says reconnecting with a reason, then stops cleanly', async () => {
  // a port nothing uses; one that was just free can be taken by a test file running next to this one
  const dead = 1
  const t = new RelayTransport({
    address: `127.0.0.1:${dead}`,
    identity: null,
    onIdentity: () => undefined,
    clock: realClock,
    rnd: () => 0.5,
    log: () => undefined
  })
  try {
    await t.connect(me)
    assert.equal(t.status.state, 'reconnecting')
    assert.match((t.status as Extract<RelayStatus, { state: 'reconnecting' }>).reason, /refused/)
  } finally {
    await t.disconnect() // or its retries keep the test run alive for good
  }
  assert.equal(t.status.state, 'idle')
})

test(
  'end to end over a real relay: friend, visit both ways, ids pass through, validation, reconnect',
  { skip: !HAVE_RELAY && 'the relay is not built' },
  async () => {
    const address = `127.0.0.1:${port}`
    let identity = null as { uid: string; token: string } | null
    const logs: string[] = []
    const app = new RelayTransport({
      address,
      identity: null,
      onIdentity: (id) => {
        identity = id
      },
      clock: realClock,
      rnd: () => 0.5,
      log: (s) => logs.push(s)
    })
    const world: WorldCommand[] = []
    const session = new FriendsSession({
      transport: app,
      clock: realClock,
      rnd: () => 0.5,
      me: () => ({ ...me, userId: identity?.uid ?? me.userId }),
      isFriend: (c) => app.isFriend(c),
      consent: () => ({ doNotDisturb: false, blocked: new Set(), noVisits: new Set() }),
      flags: () => ({ paused: false, hidden: false }),
      world: (c) => world.push(c),
      tell: () => undefined,
      nameOf: (c) => c,
      tagOf: (_, cat) => cat,
      canWrite: () => true,
      onWrite: () => undefined,
      notify: () => undefined,
      log: () => undefined,
      onLoot: () => undefined,
      onReply: () => undefined
    })
    session.start()
    let bot: RelayClient | null = null
    try {
      await app.connect(me)
      assert.equal(app.status.state, 'connected')
      assert.ok(app.code && isValidCode(app.code))
      assert.ok(identity, 'identity handed over for storage')
      assert.ok(!logs.some((l) => l.includes(identity!.token)), 'token never logged')

      // a bot cat befriends the app
      bot = new RelayClient({ url: `ws://${address}` })
      await bot.connect()
      const botCode = await bot!.upsertPet(
        'Mochi',
        { coat: 'lilac', pattern: 'plain', eyes: 'blue', accessory: 'bow' },
        1
      )
      assert.equal(await bot!.requestFriend(app.code!), 'sent')
      await waitFor(() => app.friends.some((f) => f.kind === 'incoming'), 5000, 'incoming request')
      const req = app.friends.find((f) => f.kind === 'incoming')!
      assert.equal(await app.respond(req.id, 'accept'), 'ok')
      await waitFor(() => app.isOnline(botCode), 5000, 'bot online')

      // the bot visits: the app answers visit_ok and the look arrives unchanged (a bow)
      const botGot: VisitMessage[] = []
      bot!.onMessage((_f, m) => botGot.push(m))
      await bot!.sendVisit(identity!.uid, {
        visitId: 'v1',
        name: 'Mochi',
        appearance: { coat: 'lilac', pattern: 'plain', eyes: 'blue', accessory: 'bow' },
        level: 1
      })
      await waitFor(() => botGot.some((m) => m.type === 'visit_ok'), 5000, 'visit_ok')
      const arrive = world.find((c) => c.type === 'guestArrive') as Extract<WorldCommand, { type: 'guestArrive' }>
      assert.deepEqual(
        { coat: arrive.look.coat, accessory: arrive.look.accessory },
        { coat: 'lilac', accessory: 'bow' }
      )
      // positions: the relay clamps 250 to 100 and the app sees 100
      await bot!.send(identity!.uid, { type: 'mess', visitId: 'v1', print: 'paw', x: 250 } as VisitMessage)
      await bot!.send(identity!.uid, { type: 'mess', visitId: 'v1', print: 'spill', x: 30, y: 60 } as VisitMessage)
      const floor = itemsForVisit('v1')
      await bot!.send(identity!.uid, { type: 'steal', visitId: 'v1', item: floor[0], x: 40 } as VisitMessage)
      await waitFor(() => world.some((c) => c.type === 'guestSteal'), 5000, 'steal')
      assert.ok(
        world.some((c) => c.type === 'guestMess' && c.print === 'spill'),
        'mess spill delivered'
      )
      assert.deepEqual(
        world.find((c) => c.type === 'guestMess'),
        { type: 'guestMess', print: 'paw', x: 100 }
      )
      assert.deepEqual(
        world.find((c) => c.type === 'guestSteal'),
        { type: 'guestSteal', item: floor[0], x: 40 }
      )
      await bot!.send(identity!.uid, { type: 'visit_end', visitId: 'v1', by: 'guest' })
      await waitFor(() => world.some((c) => c.type === 'guestEnd'), 5000, 'end')

      // items beyond the old five of the relay can be stolen, each on a visit whose floor has it (3 more
      // visits: the session allows 4 visits a minute per sender, so v1 plus these three is the most)
      for (const item of ['pen', 'duck', 'usb'] as const) {
        let n = 0
        while (!itemsForVisit(`it-${item}-${n}`).includes(item)) n++
        const visitId = `it-${item}-${n}`
        const before = world.length
        await bot!.sendVisit(identity!.uid, {
          visitId,
          name: 'Mochi',
          appearance: { coat: 'lilac', pattern: 'plain', eyes: 'blue', accessory: 'bow' },
          level: 1
        })
        await waitFor(
          () => botGot.some((m) => m.type === 'visit_ok' && m.visitId === visitId),
          5000,
          `visit_ok ${item}`
        )
        await bot!.send(identity!.uid, { type: 'steal', visitId, item } as VisitMessage)
        await waitFor(
          () => world.slice(before).some((c) => c.type === 'guestSteal' && c.item === item),
          5000,
          `steal ${item}`
        )
        await bot!.send(identity!.uid, { type: 'visit_end', visitId, by: 'guest' })
        await waitFor(() => world.slice(before).some((c) => c.type === 'guestEnd'), 5000, `end ${item}`)
      }

      // the app's cat visits the bot: from is the relay uid, the look goes out unchanged (a scarf)
      assert.equal(session.visitFriend(botCode), 'sent')
      await waitFor(() => botGot.some((m) => m.type === 'visit'), 5000, 'visit at the bot')
      const v = botGot.find((m) => m.type === 'visit') as Extract<VisitMessage, { type: 'visit' }>
      assert.equal(v.from, identity!.uid)
      assert.deepEqual(v.appearance, { coat: 'lilac', pattern: 'tabby', eyes: 'green', accessory: 'scarf' })
      await bot!.send(identity!.uid, { type: 'visit_no', visitId: v.visitId, reason: 'asleep' })
      await waitFor(() => session.away === null, 5000, 'refusal handled')

      // reconnect: kill the relay by PID, the app says reconnecting, restart it, the same cat comes back
      // the relay saves its state 200 ms after a change; a hard kill (Windows) before that loses it
      await new Promise((r) => setTimeout(r, 500))
      const { readFileSync } = await import('node:fs')
      const st = JSON.parse(readFileSync(join(dataDir, 'state.json'), 'utf8')) as {
        identities: Record<string, unknown>
      }
      assert.ok(
        st.identities[identity!.uid],
        `relay state has the app identity: ${Object.keys(st.identities).join(',')} vs ${identity!.uid}`
      )
      await stopRelay()
      await waitFor(() => app.status.state === 'reconnecting', 5000, 'reconnecting')
      await startRelay()
      await waitFor(() => app.status.state === 'connected', 15_000, 'reconnected').catch((e) => {
        throw new Error(
          `${(e as Error).message}: ${JSON.stringify(app.status)}\n${relayOut.join('').split('\n').slice(-12).join('\n')}`
        )
      })
      assert.equal((app.status as Extract<RelayStatus, { state: 'connected' }>).code, app.code)
      assert.equal(session.dropped, 0)
    } finally {
      bot?.close()
      session.stop()
      await app.disconnect()
    }
  }
)
