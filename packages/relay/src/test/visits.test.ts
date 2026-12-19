import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultConfig } from '../server/config.js'
import { VisitTracker } from '../server/visits.js'
import type { VisitMessage } from '@stray/protocol'
import { LOOK } from './helpers.js'

const G = 'g',
  H = 'h'
const visit = (id: string, from = G): VisitMessage => ({
  type: 'visit',
  visitId: id,
  from,
  name: 'G',
  appearance: LOOK,
  level: 1
})

function setup() {
  const clock = { now: 1000 }
  const v = new VisitTracker(
    defaultConfig({ clock: () => clock.now, visitMs: 150_000, answerMs: 10_000, answerGraceMs: 2000 })
  )
  return { v, clock }
}
const code = (r: { ok: boolean; error?: string }) => (r.ok ? 'ok' : r.error)

test('happy path: visit, ok, mess, steal, drop, end', () => {
  const { v } = setup()
  assert.equal(code(v.apply(G, H, visit('a'))), 'ok')
  assert.equal(code(v.apply(H, G, { type: 'visit_ok', visitId: 'a' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'mess', visitId: 'a', print: 'paw' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'steal', visitId: 'a', item: 'fish' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'drop', visitId: 'a', item: 'fish' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'visit_end', visitId: 'a', by: 'guest' })), 'ok')
  assert.equal(v.size(), 0)
})

test('rules: one item at a time, drop only after steal, no steal when pending or shooed', () => {
  const { v } = setup()
  v.apply(G, H, visit('a'))
  assert.equal(code(v.apply(G, H, { type: 'steal', visitId: 'a', item: 'fish' })), 'wrong_state')
  v.apply(H, G, { type: 'visit_ok', visitId: 'a' })
  assert.equal(code(v.apply(G, H, { type: 'drop', visitId: 'a', item: 'fish' })), 'wrong_state')
  assert.equal(code(v.apply(G, H, { type: 'steal', visitId: 'a', item: 'fish' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'steal', visitId: 'a', item: 'key' })), 'wrong_state')
  assert.equal(code(v.apply(G, H, { type: 'drop', visitId: 'a', item: 'key' })), 'wrong_state')
  assert.equal(code(v.apply(H, G, { type: 'shoo', visitId: 'a' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'drop', visitId: 'a', item: 'fish' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'mess', visitId: 'a', print: 'paw' })), 'wrong_state')
})

test('roles: only the host answers and shoos, only the guest steals', () => {
  const { v } = setup()
  v.apply(G, H, visit('a'))
  assert.equal(code(v.apply(G, H, { type: 'visit_ok', visitId: 'a' })), 'wrong_role')
  v.apply(H, G, { type: 'visit_ok', visitId: 'a' })
  assert.equal(code(v.apply(H, G, { type: 'steal', visitId: 'a', item: 'fish' })), 'wrong_role')
  assert.equal(code(v.apply(G, H, { type: 'shoo', visitId: 'a' })), 'wrong_role')
  assert.equal(code(v.apply(G, H, { type: 'visit_end', visitId: 'a', by: 'host' })), 'wrong_role')
  assert.equal(code(v.apply('x', H, { type: 'mess', visitId: 'a', print: 'paw' })), 'wrong_role')
})

test('a guest has one open visit; self visits and forged from are refused', () => {
  const { v } = setup()
  assert.equal(code(v.apply(G, G, visit('s'))), 'self_channel')
  assert.equal(code(v.apply(G, H, visit('a', 'someone-else'))), 'bad_from')
  assert.equal(code(v.apply(G, H, visit('a'))), 'ok')
  assert.equal(code(v.apply(G, H, visit('b'))), 'visit_busy')
  assert.equal(code(v.apply('g2', H, visit('a', 'g2'))), 'visit_busy')
})

test('unanswered visits expire after 12 s, active ones after 150 s', () => {
  const { v, clock } = setup()
  v.apply(G, H, visit('a'))
  clock.now += 13_000
  assert.equal(code(v.apply(H, G, { type: 'visit_ok', visitId: 'a' })), 'unknown_visit')
  v.apply(G, H, visit('b'))
  v.apply(H, G, { type: 'visit_ok', visitId: 'b' })
  clock.now += 149_000
  assert.equal(code(v.apply(G, H, { type: 'mess', visitId: 'b', print: 'paw' })), 'ok')
  clock.now += 2000
  assert.equal(code(v.apply(G, H, { type: 'mess', visitId: 'b', print: 'paw' })), 'unknown_visit')
})

test('mess is capped per visit and endBetween stops a visit', () => {
  const { v } = setup()
  v.apply(G, H, visit('a'))
  v.apply(H, G, { type: 'visit_ok', visitId: 'a' })
  for (let i = 0; i < 30; i++) assert.equal(code(v.apply(G, H, { type: 'mess', visitId: 'a', print: 'paw' })), 'ok')
  assert.equal(code(v.apply(G, H, { type: 'mess', visitId: 'a', print: 'paw' })), 'wrong_state')
  v.endBetween(H, G)
  assert.equal(code(v.apply(G, H, { type: 'visit_end', visitId: 'a', by: 'guest' })), 'unknown_visit')
})
