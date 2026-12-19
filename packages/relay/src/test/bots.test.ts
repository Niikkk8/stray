import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Bot, NORMAL_TIMING, scaleTiming } from '../bots/bot.js'
import { BOT_CATS } from '../bots/designs.js'
import { startBots } from '../bots/runner.js'
import { parseAppearance } from '@stray/protocol'
import { mulberry32 } from '../util.js'
import { join } from 'node:path'
import { LOOK, newCat, sleep, testServer, tmpDir, until } from './helpers.js'

const FAST = scaleTiming(NORMAL_TIMING, 40)

test('seeded randomness is repeatable', () => {
  const a = mulberry32(7),
    b = mulberry32(7),
    c = mulberry32(8)
  const xs = [a(), a(), a()],
    ys = [b(), b(), b()]
  assert.deepEqual(xs, ys)
  assert.notDeepEqual(xs, [c(), c(), c()])
})

test('bot designs are distinct and valid', () => {
  assert.equal(new Set(BOT_CATS.map((c) => c.name)).size, BOT_CATS.length)
  assert.equal(new Set(BOT_CATS.map((c) => JSON.stringify(c.appearance))).size, BOT_CATS.length)
  assert.ok(
    BOT_CATS.every((c) => c.name !== 'Biscuit' && c.appearance.coat !== 'ginger'),
    "Biscuit is the owner's ginger cat"
  )
  for (const c of BOT_CATS) assert.ok(parseAppearance(c.appearance), c.name)
  const first3 = BOT_CATS.slice(0, 3)
  assert.equal(new Set(first3.map((c) => c.appearance.coat)).size, 3, 'default bots wear three coats')
})

test('a bot befriends the owner by code, visits, wanders, steals, drops and leaves', async () => {
  const s = await testServer()
  const owner = await newCat(s.url, 'Owner')
  const bot = new Bot({
    url: s.url,
    name: BOT_CATS[0]!.name,
    appearance: BOT_CATS[0]!.appearance,
    rng: mulberry32(1),
    timing: FAST,
    friendCode: owner.code,
    keepChance: 0
  })
  try {
    let visitId = ''
    owner.c.onMessage(async (from, m) => {
      if (m.type === 'visit') {
        visitId = m.visitId
        await owner.c.send(from, { type: 'visit_ok', visitId })
      }
    })
    await bot.start()
    const friend = (await owner.c.listFriends()).find((f) => f.kind === 'incoming')!
    assert.ok(friend, 'owner sees the request')
    await owner.c.respondFriend(friend.id, 'accept')
    assert.ok(await until(() => owner.got.some((g) => g.type === 'visit_end'), 8000), 'full visit seen')
    const types = owner.got.map((g) => g.type)
    assert.deepEqual(types.slice(0, 1), ['visit'])
    for (const t of ['mess', 'steal', 'drop', 'visit_end']) assert.ok(types.includes(t), t)
    assert.ok(types.indexOf('steal') < types.indexOf('drop'))
    assert.equal(types[types.length - 1], 'visit_end')
    assert.ok(bot.stats.steals >= 1 && bot.stats.drops >= 1)
  } finally {
    bot.stop()
    await s.stop()
  }
})

test('a bot that is shooed drops the item and leaves', async () => {
  const s = await testServer()
  const owner = await newCat(s.url, 'Owner')
  const bot = new Bot({
    url: s.url,
    name: BOT_CATS[1]!.name,
    appearance: BOT_CATS[1]!.appearance,
    rng: mulberry32(2),
    timing: { ...FAST, carryMin: 2000, carryMax: 2500, messMin: 0, messMax: 0 },
    friendCode: owner.code,
    keepChance: 1
  })
  try {
    owner.c.onMessage(async (from, m) => {
      if (m.type === 'visit') await owner.c.send(from, { type: 'visit_ok', visitId: m.visitId })
      if (m.type === 'steal') await owner.c.send(from, { type: 'shoo', visitId: m.visitId })
    })
    await bot.start()
    await owner.c.respondFriend((await owner.c.listFriends()).find((f) => f.kind === 'incoming')!.id, 'accept')
    assert.ok(await until(() => owner.got.some((g) => g.type === 'visit_end'), 8000))
    const types = owner.got.map((g) => g.type)
    assert.deepEqual(
      types,
      ['visit', 'steal', 'drop', 'visit_end'],
      'keepChance 1 would keep it, but a shoo forces the drop'
    )
    assert.equal(bot.stats.shooed, 1)
  } finally {
    bot.stop()
    await s.stop()
  }
})

test("a bot answers the owner's visit with visit_ok or visit_no, never silence", async () => {
  const s = await testServer({ msgPerSec: 1000, visitsPerMin: 1000 })
  const owner = await newCat(s.url, 'Owner')
  const hosts: Bot[] = []
  try {
    for (let i = 0; i < 20; i++) {
      const b = new Bot({
        url: s.url,
        name: `Host${i}`,
        appearance: LOOK,
        rng: mulberry32(100 + i),
        timing: FAST,
        okChance: 0.5,
        visitsOut: false,
        friendCode: owner.code
      })
      await b.start()
      hosts.push(b)
    }
    for (const f of await owner.c.listFriends()) if (f.kind === 'incoming') await owner.c.respondFriend(f.id, 'accept')
    const friends = (await owner.c.listFriends()).filter((f) => f.kind === 'friend')
    assert.equal(friends.length, 20)
    for (const [i, h] of friends.entries()) {
      await owner.c.sendVisit(h.uid, { visitId: `ov${i}`, name: 'Owner', appearance: LOOK, level: 1 })
      assert.ok(await until(() => owner.got.some((g) => g.msg.visitId === `ov${i}`)), 'an answer for every visit')
      if (owner.got.some((g) => g.msg.visitId === `ov${i}` && g.type === 'visit_ok'))
        await owner.c.send(h.uid, { type: 'visit_end', visitId: `ov${i}`, by: 'guest' })
    }
    assert.equal(owner.got.filter((g) => g.type === 'visit_ok' || g.type === 'visit_no').length, 20)
    const oks = owner.got.filter((g) => g.type === 'visit_ok').length
    assert.ok(oks > 2 && oks < 18, `mix of answers, got ${oks} ok`)
    assert.equal(
      hosts.reduce((n, b) => n + b.stats.visitsReceived, 0),
      20
    )
  } finally {
    hosts.forEach((b) => b.stop())
    await s.stop()
  }
})

test('the runner starts N bots with distinct names, codes and designs, and keeps identities', async () => {
  const s = await testServer()
  const t = tmpDir()
  const file = join(t.dir, 'bots.json')
  const opts = { url: s.url, count: 3, seed: 1, speed: 1, identityFile: file, log: () => undefined }
  try {
    const bots = await startBots(opts)
    assert.equal(new Set(bots.map((b) => b.code)).size, 3)
    const uids = bots.map((b) => b.uid)
    bots.forEach((b) => b.stop())
    await sleep(100)
    const again = await startBots(opts)
    assert.deepEqual(
      again.map((b) => b.uid),
      uids,
      'same cats after a restart'
    )
    again.forEach((b) => b.stop())
  } finally {
    t.done()
    await s.stop()
  }
})
