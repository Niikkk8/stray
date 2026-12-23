import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { isValidCode } from '@stray/protocol'
import { RelayClient, RelayError } from '../client/index.js'
import { befriend, LOOK, newCat, sleep, testServer, tmpDir, until } from './helpers.js'

test('identity: new uid and token, resume with the token, wrong uid refused', async () => {
  const s = await testServer()
  try {
    const a = new RelayClient({ url: s.url })
    const id = await a.connect()
    assert.match(id.uid, /^[0-9a-f-]{36}$/)
    assert.ok(id.token.length >= 20)
    a.close()
    const b = new RelayClient({ url: s.url, identity: id })
    assert.deepEqual(await b.connect(), id)
    b.close()
    const c = new RelayClient({
      url: s.url,
      identity: { uid: '11111111-2222-3333-4444-555555555555', token: id.token }
    })
    await assert.rejects(c.connect(), (e: unknown) => e instanceof RelayError && e.code === 'bad_token')
  } finally {
    await s.stop()
  }
})

test("a person's own name: friends and whoever they ask read it, it outlives a restart and a new code", async () => {
  const tmp = tmpDir()
  let s = await testServer({ dataDir: tmp.dir })
  try {
    const a = await newCat(s.url, 'Alpha'),
      b = await newCat(s.url, 'Beta')
    assert.equal(await a.c.setPerson(null), null)
    assert.equal(await a.c.setPerson('Ann'), 'Ann')
    await b.c.setPerson('Bea')
    await a.c.requestFriend(b.code)
    assert.equal((await b.c.listFriends())[0]!.person, 'Ann')
    assert.equal((await a.c.listFriends())[0]!.person, undefined)
    let pushed = 0
    await b.c.respondFriend((await b.c.listFriends())[0]!.id, 'accept')
    assert.equal((await a.c.listFriends())[0]!.person, 'Bea')
    b.c.onFriendsChanged(() => pushed++)
    await a.c.changeCode()
    await a.c.setPerson('Anna')
    assert.ok(await until(() => pushed > 0))
    assert.equal((await b.c.listFriends())[0]!.person, 'Anna')
    assert.equal(await a.c.setPerson(''), null)
    assert.equal((await b.c.listFriends())[0]!.person, undefined)
    await b.c.respondFriend((await b.c.listFriends())[0]!.id, 'block')
    await a.c.setPerson('Ann')
    assert.equal((await b.c.listFriends())[0]!.person, undefined)
    const id = a.c.identity!
    await s.stop()
    s = await testServer({ dataDir: tmp.dir })
    const again = new RelayClient({ url: s.url, identity: id })
    await again.connect()
    assert.equal(await again.setPerson(null), 'Ann')
    again.close()
  } finally {
    await s.stop()
    tmp.done()
  }
})

test('friend flow: request, list, accept, online dot, remove, block', async () => {
  const s = await testServer()
  try {
    const a = await newCat(s.url, 'Alpha'),
      b = await newCat(s.url, 'Beta')
    assert.ok(isValidCode(a.code), a.code)
    assert.equal(await a.c.requestFriend('otter-comet-00'), 'not_found')
    assert.equal(await a.c.requestFriend(a.code), 'self')
    assert.equal(await a.c.requestFriend(b.code.toUpperCase().replace(/-/g, ' ')), 'sent')
    assert.equal(await a.c.requestFriend(b.code), 'already')
    const incoming = (await b.c.listFriends())[0]!
    assert.equal(incoming.kind, 'incoming')
    assert.equal(incoming.online, false, 'online is for accepted friends only')
    assert.equal((await a.c.listFriends())[0]!.kind, 'outgoing')
    // the one who is asked cannot accept their own request
    await assert.rejects(
      a.c.respondFriend(incoming.id, 'accept'),
      (e: unknown) => e instanceof RelayError && e.code === 'not_allowed'
    )
    let pushed = 0
    a.c.onFriendsChanged(() => pushed++)
    await b.c.respondFriend(incoming.id, 'accept')
    assert.ok(await until(() => pushed > 0))
    const row = (await a.c.listFriends())[0]!
    assert.equal(row.kind, 'friend')
    assert.equal(row.online, true)
    assert.equal(row.name, 'Beta')
    await b.c.respondFriend(incoming.id, 'remove')
    assert.deepEqual(await a.c.listFriends(), [])
    // block hides the blocked side
    assert.equal(await a.c.requestFriend(b.code), 'sent')
    const again = (await b.c.listFriends())[0]!
    await b.c.respondFriend(again.id, 'block')
    assert.equal((await a.c.listFriends()).length, 0)
    assert.equal((await b.c.listFriends())[0]!.kind, 'blocked')
    assert.equal(await a.c.requestFriend(b.code), 'not_found')
    await assert.rejects(a.c.respondFriend(again.id, 'unblock'), (e: unknown) => e instanceof RelayError)
    await b.c.respondFriend(again.id, 'unblock')
    assert.equal((await b.c.listFriends()).length, 0)
  } finally {
    await s.stop()
  }
})

test('a full visit crosses the relay between three real clients, and the third hears nothing', async () => {
  const s = await testServer()
  try {
    const guest = await newCat(s.url, 'Guest'),
      host = await newCat(s.url, 'Host'),
      other = await newCat(s.url, 'Other')
    await befriend(guest, host)
    await befriend(other, host)
    assert.equal(await guest.c.sendVisit(host.uid, { visitId: 'v1', name: 'Guest', appearance: LOOK, level: 2 }), 1)
    assert.ok(await until(() => host.got.length === 1))
    assert.equal(host.got[0]!.from, guest.uid, 'the envelope carries the verified sender')
    assert.equal(await host.c.send(guest.uid, { type: 'visit_ok', visitId: 'v1' }), 1)
    await guest.c.send(host.uid, { type: 'mess', visitId: 'v1', print: 'paw', x: 10, y: 20 })
    await guest.c.send(host.uid, { type: 'steal', visitId: 'v1', item: 'sock' })
    await host.c.send(guest.uid, { type: 'shoo', visitId: 'v1' })
    await guest.c.send(host.uid, { type: 'drop', visitId: 'v1', item: 'sock' })
    await guest.c.send(host.uid, { type: 'visit_end', visitId: 'v1', by: 'guest' })
    assert.ok(await until(() => host.got.length === 5))
    assert.deepEqual(
      host.got.map((g) => g.type),
      ['visit', 'mess', 'steal', 'drop', 'visit_end']
    )
    assert.deepEqual(
      guest.got.map((g) => g.type),
      ['visit_ok', 'shoo']
    )
    assert.equal(other.got.length, 0)
    // the host being offline: delivered is 0, nothing is queued
    host.c.close()
    await sleep(100)
    assert.equal(await guest.c.send(host.uid, { type: 'visit_end', visitId: 'v1', by: 'guest' }).catch(() => -1), -1)
  } finally {
    await s.stop()
  }
})

test('a new friend code survives a restart, and so do its limit and what a blocker sees', async () => {
  const t = tmpDir()
  try {
    let s = await testServer({ dataDir: t.dir })
    const [a, friend, blocker, asking] = [
      await newCat(s.url, 'A'),
      await newCat(s.url, 'Friend'),
      await newCat(s.url, 'Blocker'),
      await newCat(s.url, 'Asking')
    ]
    await befriend(a, friend)
    await befriend(a, blocker)
    await blocker.c.respondFriend((await blocker.c.listFriends())[0]!.id, 'block')
    await asking.c.requestFriend(a.code)
    let pushed = 0
    friend.c.onFriendsChanged(() => pushed++)
    const now = (await a.c.changeCode())!
    assert.ok(isValidCode(now) && now !== a.code)
    assert.ok(await until(() => pushed > 0), 'friends are told at once')
    assert.equal((await friend.c.listFriends())[0]!.code, now)
    assert.equal((await blocker.c.listFriends())[0]!.code, a.code)
    assert.deepEqual(await asking.c.listFriends(), [])
    assert.equal(await asking.c.requestFriend(a.code), 'not_found')
    for (const c of [a, friend, blocker, asking]) c.c.close()
    await s.stop()
    s = await testServer({ dataDir: t.dir, codeChangesPerDay: 1 })
    const again = new RelayClient({ url: s.url, identity: a.c.identity! })
    await again.connect()
    assert.equal(await again.upsertPet('A', LOOK, 1), now)
    assert.equal(await again.changeCode(), null)
    const c = await newCat(s.url, 'C')
    assert.equal(await c.c.requestFriend(a.code), 'not_found')
    assert.equal(await c.c.requestFriend(now), 'sent')
    again.close()
    c.c.close()
    await s.stop()
  } finally {
    t.done()
  }
})

test('state survives a restart; tokens are stored hashed; the log holds no message contents', async () => {
  const t = tmpDir()
  try {
    let s = await testServer({ dataDir: t.dir })
    const a = await newCat(s.url, 'Persist')
    const token = a.c.identity!.token
    await a.c.upsertPet('SecretCatName', LOOK, 1)
    const b = await newCat(s.url, 'Other')
    await befriend(a, b)
    await a.c.sendVisit(b.uid, { visitId: 'v9', name: 'SecretCatName', appearance: LOOK, level: 1 })
    await sleep(100)
    a.c.close()
    b.c.close()
    await s.stop()
    const state = readFileSync(join(t.dir, 'state.json'), 'utf8')
    assert.ok(!state.includes(token), 'raw token is not on disk')
    const log = readFileSync(join(t.dir, 'logs', 'relay.log'), 'utf8')
    assert.ok(log.includes('"type":"visit"'))
    assert.ok(!log.includes('SecretCatName'), 'message contents are not logged')
    assert.ok(!log.includes(token))
    s = await testServer({ dataDir: t.dir })
    const a2 = new RelayClient({ url: s.url, identity: a.c.identity! })
    await a2.connect()
    const friends = await a2.listFriends()
    assert.equal(friends.length, 1)
    assert.equal(friends[0]!.kind, 'friend')
    assert.equal(await a2.upsertPet('Persist', LOOK, 1), a.code, 'friend code is kept')
    a2.close()
    await s.stop()
  } finally {
    t.done()
  }
})

test('/health shows counters and no user data; /admin/codes needs the token', async () => {
  const t = tmpDir()
  const s = await testServer({ dataDir: t.dir })
  try {
    const a = await newCat(s.url, 'Healthy')
    const base = s.url.replace('ws://', 'http://')
    const h = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>
    assert.equal(h.up, true)
    assert.equal(h.connections, 1)
    assert.ok(typeof h.uptimeS === 'number')
    const text = JSON.stringify(h)
    assert.ok(!text.includes(a.uid) && !text.includes(a.code) && !text.includes('Healthy'))
    assert.equal((await fetch(`${base}/admin/codes`)).status, 401)
    assert.equal((await fetch(`${base}/admin/codes`, { headers: { 'x-admin-token': 'wrong' } })).status, 401)
    const ok = (await (await fetch(`${base}/admin/codes`, { headers: { 'x-admin-token': s.adminToken } })).json()) as {
      codes: Array<{ code: string }>
    }
    assert.equal(ok.codes[0]!.code, a.code)
    assert.equal((await fetch(`${base}/nothing`)).status, 404)
  } finally {
    await s.stop()
    t.done()
  }
})

test('an unauthenticated socket is closed after the hello timeout', async () => {
  const s = await testServer({ helloTimeoutMs: 100 })
  try {
    const c = new RelayClient({ url: s.url })
    await c.open()
    // The close code is recorded on the socket's close event, which comes after it stops
    // being open, so wait for the code itself (checking isOpen alone raced on slow runners).
    assert.ok(await until(() => c.lastCloseCode !== null, 3000))
    assert.equal(c.lastCloseCode, 1008)
  } finally {
    await s.stop()
  }
})

test('a pending visit that nobody answers cannot be answered later (injected clock)', async () => {
  const clock = { now: 1_000_000 }
  const s = await testServer({ clock: () => clock.now })
  try {
    const g = await newCat(s.url, 'Guest'),
      h = await newCat(s.url, 'Host')
    await befriend(g, h)
    await g.c.sendVisit(h.uid, { visitId: 'late', name: 'G', appearance: LOOK, level: 1 })
    clock.now += 13_000
    await assert.rejects(
      h.c.send(g.uid, { type: 'visit_ok', visitId: 'late' }),
      (e: unknown) => e instanceof RelayError && e.code === 'unknown_visit'
    )
  } finally {
    await s.stop()
  }
})
