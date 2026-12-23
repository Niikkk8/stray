// What friends are called: one rule, and never their friend code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { labelOf, namesFrom, tagOf } from '../src/friends/names'
import { parseNickname, parseSettingsPatch } from '../src/ipc/validate'
import { DEFAULTS, NAME_MAX, moveCodes, redactSettings, setNickname, validateSettings } from '../src/settings/schema'

const X = 'hummus-tart-42'
const Y = 'otter-comet-42'

test('the person and the cat, the nickname first, the cat alone when nobody said more', () => {
  const both = namesFrom('Biscuit', 'Niket')
  assert.equal(labelOf(both), 'Niket (Biscuit)')
  assert.equal(tagOf(both), "Niket's Biscuit")
  const mine = namesFrom('Biscuit', 'Niket', 'Boss')
  assert.equal(labelOf(mine), 'Boss (Biscuit)')
  assert.equal(tagOf(mine), "Boss's Biscuit")
  assert.equal(labelOf(namesFrom('Biscuit', '')), 'Biscuit')
  assert.equal(tagOf(namesFrom('Biscuit', null)), 'Biscuit')
  assert.equal(labelOf(namesFrom('biscuit', 'Biscuit')), 'Biscuit')
})

test('names that show nothing get words, not a code; hostile ones are cleaned and cut', () => {
  assert.equal(labelOf(namesFrom('\u200B', undefined)), 'A cat')
  assert.equal(tagOf(namesFrom('\u200B', 'Niket')), "Niket's cat")
  assert.equal(labelOf(namesFrom('\u202Etiucsib\n', 'a\u2066b')), 'ab (tiucsib)')
  assert.equal(labelOf(namesFrom('Niket (Biscuit)', '')), 'Niket Biscuit', 'a cat cannot pass for a person and a cat')
  assert.ok([...tagOf(namesFrom('W'.repeat(500), 'M'.repeat(500)))].length <= 35)
  assert.ok([...labelOf(namesFrom('W'.repeat(500), 'M'.repeat(500)))].length <= 51)
})

test('settings: your own name and nicknames are cleaned, bounded, and follow a new code', () => {
  const s = validateSettings({
    personName: ' Ni\u202Eket ',
    nicknames: { [X]: 'Boss', bad: 'no', [Y]: 7, constructor: 'x' }
  })
  assert.equal(s.personName, 'Niket')
  assert.deepEqual(s.nicknames, { [X]: 'Boss' })
  assert.equal(validateSettings({ personName: 'x'.repeat(99) }).personName.length, NAME_MAX)
  assert.equal(DEFAULTS.personName, '')
  assert.deepEqual(moveCodes(s, new Map([[X, Y]])).nicknames, { [Y]: 'Boss' })
  assert.deepEqual(setNickname(s, X, '  ').nicknames, {})
  assert.deepEqual(setNickname(s, 'nope', 'a'), s)
  assert.deepEqual(redactSettings(s).nicknames, {}, 'the pages get names with the friends list')
})

test('ipc: a nickname needs a code and a bounded text', () => {
  assert.deepEqual(parseNickname({ code: X, name: '' }), { code: X, name: '' })
  for (const v of [
    { code: X },
    { code: 'x', name: 'a' },
    { code: X, name: 'a'.repeat(81) },
    { code: X, name: 'a', z: 1 }
  ])
    assert.equal(parseNickname(v), null)
  assert.deepEqual(parseSettingsPatch({ personName: '' }), { personName: '' })
  assert.equal(parseSettingsPatch({ personName: 7 }), null)
  assert.equal(parseSettingsPatch({ nicknames: { [X]: 'a' } }), null, 'only through its own channel')
})
