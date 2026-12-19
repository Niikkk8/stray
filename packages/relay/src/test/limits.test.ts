import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Lockout, TokenBucket, WindowCounter } from '../server/limits.js'

test('token bucket allows a burst, then refills', () => {
  let now = 0
  const b = new TokenBucket(20, 20, () => now)
  let ok = 0
  for (let i = 0; i < 30; i++) if (b.take()) ok++
  assert.equal(ok, 20)
  now += 500
  ok = 0
  for (let i = 0; i < 30; i++) if (b.take()) ok++
  assert.equal(ok, 10)
})

test('window counter forgets old hits', () => {
  let now = 0
  const w = new WindowCounter(60_000, () => now)
  for (let i = 0; i < 5; i++) w.hit('a')
  assert.equal(w.count('a'), 5)
  now += 61_000
  assert.equal(w.count('a'), 0)
  w.prune()
  assert.equal(w.size(), 0)
})

test('lockout locks after max attempts and releases after lockMs', () => {
  let now = 0
  const l = new Lockout(3, 60_000, 300_000, () => now)
  for (let i = 0; i < 3; i++) assert.equal(l.attempt('k'), 0)
  assert.equal(l.attempt('k'), 300_000)
  now += 1000
  assert.ok(l.attempt('k') > 0)
  assert.equal(l.attempt('other'), 0)
  now += 300_000
  assert.equal(l.attempt('k'), 0)
})
