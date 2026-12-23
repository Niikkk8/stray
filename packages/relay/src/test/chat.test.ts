import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { CHAT_KEEP_DAYS, CHAT_PER_DAY, CHAT_WAITING_MAX } from '@stray/protocol'
import { ChatDesk } from '../server/chat.js'
import { Store } from '../server/store.js'
import { befriend, newCat, testServer, tmpDir, until } from './helpers.js'

test('a chat message is pushed as a nudge, read once and then gone', async () => {
  const s = await testServer()
  try {
    const a = await newCat(s.url, 'A')
    const b = await newCat(s.url, 'B')
    await befriend(a, b)
    let nudged = 0
    b.c.onChat(() => nudged++)
    const r = await a.c.sendChat(b.uid, 'in 20', 'lunch')
    assert.equal(r.status, 'sent')
    assert.ok(await until(() => nudged === 1))
    assert.deepEqual((await a.c.syncChat()).waiting, [r.id])
    const [m] = (await b.c.syncChat()).messages
    assert.deepEqual({ ...m, at: 0 }, { id: r.id, from: a.uid, text: 'in 20', about: 'lunch', at: 0 })
    await b.c.ackChat([m!.id])
    assert.deepEqual(await b.c.syncChat(), { messages: [], waiting: [] })
    assert.deepEqual((await a.c.syncChat()).waiting, [])
  } finally {
    await s.stop()
  }
})

test('limits: 10 a minute, 200 a day, 50 waiting, and a week is the longest anything is kept', () => {
  let now = 1_000_000
  const desk = new ChatDesk(
    new Store(null),
    () => now,
    () => true
  )
  const say = (to = 'b') => desk.send('a', to, 'x', null).status
  for (let i = 0; i < 10; i++) assert.equal(say(), 'sent')
  assert.equal(say(), 'limit')
  let sent = 10
  while (sent < CHAT_WAITING_MAX) {
    now += 6_100
    if (say() === 'sent') sent++
  }
  now += 61_000
  assert.equal(say(), 'full')
  while (sent < CHAT_PER_DAY) {
    now += 6_100
    desk.ack(
      'c',
      desk.sync('c').messages.map((m) => m.id)
    )
    if (say('c') === 'sent') sent++
  }
  now += 61_000
  assert.equal(say('c'), 'limit')
  now += CHAT_KEEP_DAYS * 86_400_000
  assert.equal(desk.sync('b').messages.length, 0)
  assert.equal(say(), 'sent')
})

test('the relay log never holds the text', async () => {
  const { dir, done } = tmpDir()
  const s = await testServer({ dataDir: dir })
  try {
    const a = await newCat(s.url, 'A')
    const b = await newCat(s.url, 'B')
    await befriend(a, b)
    await a.c.sendChat(b.uid, 'a very private sentence')
  } finally {
    await s.stop()
  }
  const log = readFileSync(join(dir, 'logs', 'relay.log'), 'utf8')
  assert.match(log, /"chat"/)
  assert.doesNotMatch(log, /private sentence/)
  done()
})
