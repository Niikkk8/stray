import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { RelayClient } from '../client/index.js'
import { isLoopback, safeSend, startRelay, type Sendable } from '../server/server.js'
import { befriend, LOOK, newCat, sleep, testServer, tmpDir } from './helpers.js'

test('the relay refuses a host that is not loopback unless the flag is given', async () => {
  for (const h of ['127.0.0.1', '127.1.2.3', '::1', 'localhost']) assert.ok(isLoopback(h), h)
  for (const h of ['0.0.0.0', '::', '192.168.1.5', '100.64.0.1', 'example.com', '']) assert.ok(!isLoopback(h), h)
  await assert.rejects(startRelay({ host: '0.0.0.0', port: 0, dataDir: null }), /no TLS/)
  await assert.rejects(startRelay({ host: '100.64.0.1', port: 0, dataDir: null }), /--i-know-there-is-no-tls/)
  const s = await startRelay({ host: '0.0.0.0', port: 0, dataDir: null, allowNonLoopback: true })
  await s.stop()
})

test('a slow reader is cut off instead of buffered without limit', () => {
  const calls: string[] = []
  const fake = (buffered: number, state = 1): Sendable => ({
    OPEN: 1,
    readyState: state,
    bufferedAmount: buffered,
    send: () => calls.push('send'),
    terminate: () => calls.push('terminate')
  })
  let slow = 0
  assert.equal(
    safeSend(fake(0), { a: 1 }, 1000, () => slow++),
    true
  )
  assert.equal(
    safeSend(fake(1000), { a: 1 }, 1000, () => slow++),
    true,
    'at the limit is still fine'
  )
  assert.equal(
    safeSend(fake(1001), { a: 1 }, 1000, () => slow++),
    false
  )
  assert.equal(
    safeSend(fake(0, 3), { a: 1 }, 1000, () => slow++),
    false,
    'a closed socket is not written to'
  )
  assert.deepEqual(calls, ['send', 'send', 'terminate'])
  assert.equal(slow, 1)
})

function http(
  port: number,
  o: { method: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: o.method, path: o.path, headers: o.headers }, (res) => {
      res.resume()
      resolve({ status: res.statusCode ?? 0 })
    })
    req.on('error', (e: NodeJS.ErrnoException) => (e.code === 'ECONNRESET' ? resolve({ status: 0 }) : reject(e)))
    if (o.body) req.write(o.body)
    req.end()
  })
}

test('HTTP: a body is refused with 413, a huge header with 431, and health still answers', async () => {
  const s = await testServer()
  try {
    assert.equal((await http(s.port, { method: 'GET', path: '/health' })).status, 200)
    assert.equal(
      (
        await http(s.port, {
          method: 'POST',
          path: '/admin/codes',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ x: 'y'.repeat(50_000) })
        })
      ).status,
      413
    )
    assert.equal(
      (await http(s.port, { method: 'GET', path: '/health', headers: { 'content-length': '5' }, body: 'hello' }))
        .status,
      413
    )
    const big = await http(s.port, { method: 'GET', path: '/health', headers: { 'x-big': 'z'.repeat(20_000) } })
    assert.ok(big.status === 431 || big.status === 0, `status ${big.status}`)
    assert.equal((await http(s.port, { method: 'GET', path: '/admin/codes' })).status, 401)
    assert.equal((await http(s.port, { method: 'GET', path: '/nope' })).status, 404)
  } finally {
    await s.stop()
  }
})

test('idle timeout: a silent connection is closed, one that keeps sending frames is not', async () => {
  const s = await testServer({ idleTimeoutMs: 400, sweepMs: 100 })
  try {
    const quiet = new RelayClient({ url: s.url })
    await quiet.connect()
    let quietClosed: number | null = null
    quiet.onClose(() => {
      quietClosed = quiet.lastCloseCode
    })
    const busy = new RelayClient({ url: s.url })
    await busy.connect()
    for (let i = 0; i < 12; i++) {
      await busy.call('ping')
      await sleep(100)
    }
    assert.equal(quietClosed, 1001, 'the silent connection was closed as idle')
    assert.ok(busy.isOpen, 'the one that pinged is still open')
    assert.ok(s.relay.counters.idleClosed >= 1)
    busy.close()
  } finally {
    await s.stop()
  }
})

test('state is written at once for a new identity, even if the process is killed straight away', async () => {
  const t = tmpDir()
  const free: number = await new Promise((res) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const p = (srv.address() as { port: number }).port
      srv.close(() => res(p))
    })
  })
  const main = fileURLToPath(new URL('../server/main.js', import.meta.url))
  const child = spawn(process.execPath, [main, '--port', String(free), '--data', t.dir], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  try {
    await new Promise<void>((res, rej) => {
      child.stdout.on('data', (d) => {
        if (String(d).includes('listening')) res()
      })
      child.once('exit', () => rej(new Error('relay exited early')))
      setTimeout(() => rej(new Error('relay did not start')), 10_000)
    })
    const c = new RelayClient({ url: `ws://127.0.0.1:${free}` })
    const id = await c.connect()
    const code = await c.upsertPet('Killed', LOOK, 1)
    child.kill('SIGKILL') // no handler can run; only what was written already survives
    await new Promise((r) => child.once('exit', r))
    const state = JSON.parse(readFileSync(join(t.dir, 'state.json'), 'utf8')) as {
      identities: Record<string, unknown>
      pets: Record<string, { code: string }>
    }
    assert.ok(state.identities[id.uid], 'the identity survived the kill')
    assert.equal(state.pets[id.uid]?.code, code, 'the friend code survived the kill')
  } finally {
    child.kill()
    t.done()
  }
})

test('stop() writes friendships that are still inside the debounce window', async () => {
  const t = tmpDir()
  const s = await startRelay({ port: 0, dataDir: t.dir, newIdentitiesPerHour: 1000, lookupsPerMin: 1000 })
  try {
    const a = await newCat(s.url, 'Aa'),
      b = await newCat(s.url, 'Bb')
    await befriend(a, b)
  } finally {
    await s.stop()
  }
  const state = JSON.parse(readFileSync(join(t.dir, 'state.json'), 'utf8')) as {
    friendships: Array<{ status: string }>
  }
  assert.equal(state.friendships[0]?.status, 'accepted')
  t.done()
})

test('log hygiene: no token, no friend code and no full user id appears in the log of a busy run', async () => {
  const t = tmpDir()
  const s = await startRelay({
    port: 0,
    dataDir: t.dir,
    newIdentitiesPerHour: 1000,
    lookupsPerMin: 1000,
    maxConnsPerIp: 100
  })
  const secrets: string[] = []
  try {
    const a = await newCat(s.url, 'Alpha'),
      b = await newCat(s.url, 'Beta')
    secrets.push(a.c.identity!.token, b.c.identity!.token, a.code, b.code, a.uid, b.uid, s.adminToken)
    await befriend(a, b)
    // visit traffic, a steal, a bad payload, wrong tokens, unknown code lookups, a blocked friend
    await a.c.sendVisit(b.uid, { visitId: 'v1', name: 'Alpha', appearance: LOOK, level: 1 })
    await b.c.send(a.uid, { type: 'visit_ok', visitId: 'v1' })
    await a.c.send(b.uid, { type: 'steal', visitId: 'v1', item: 'coin' })
    await a.c.call('send', { channel: `pet:${b.uid}`, event: 'steal', payload: { visitId: 'v1', item: 'not-an-item' } })
    const wrong = 'WRONGTOKEN0123456789abcdef'
    secrets.push(wrong)
    const bad = new RelayClient({ url: s.url, identity: { uid: a.uid, token: wrong } })
    await bad.connect().catch(() => undefined)
    await a.c.call('friend.request', { code: 'otter-comet-01' })
    const row = (await a.c.listFriends())[0]!
    await a.c.respondFriend(row.id, 'block')
    await fetch(`http://127.0.0.1:${s.port}/admin/codes`, { headers: { 'x-admin-token': s.adminToken } })
    await fetch(`http://127.0.0.1:${s.port}/admin/codes`, { headers: { 'x-admin-token': 'guessed-token' } })
    secrets.push('guessed-token')
  } finally {
    await s.stop()
  }
  const logDir = join(t.dir, 'logs')
  assert.ok(existsSync(logDir))
  const text = readdirSync(logDir)
    .map((f) => readFileSync(join(logDir, f), 'utf8'))
    .join('\n')
  assert.ok(text.length > 200, 'the run produced a log')
  for (const secret of secrets)
    assert.ok(!text.includes(secret), `the log contains a secret value (${secret.slice(0, 6)}...)`)
  // the other files of the data folder are not logs, but the admin token file must not be world-readable text in the log either
  t.done()
})
