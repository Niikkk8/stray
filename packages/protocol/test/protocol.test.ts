import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomInt } from 'node:crypto'
import {
  ACCESSORIES,
  COATS,
  EYES,
  ITEMS,
  PATTERNS,
  DEFAULT_APPEARANCE,
  parseAppearance,
  parseCatName,
  PRINTS,
  REFUSALS,
  EVENTS,
  WORDS,
  CODE_COUNT,
  codeLabel,
  generateCode,
  itemsForVisit,
  encodeVisitMessage,
  normalizeCode,
  isValidCode,
  parseVisitMessage,
  parseMessage,
  refusal,
  acceptsInVisit,
  type HostState,
  type VisitMessage
} from '../src/index.js'

const SQL_FILE = new URL('../../supabase/migrations/001_friends.sql', import.meta.url)
const readSql = (): string => readFileSync(SQL_FILE, 'utf8')
const UID = '123e4567-e89b-12d3-a456-426614174000'

test('appearance: valid and default', () => {
  assert.deepEqual(parseAppearance({ ...DEFAULT_APPEARANCE }), DEFAULT_APPEARANCE)
})
test('appearance: malformed input', () => {
  for (const bad of [
    null,
    undefined,
    5,
    'x',
    [],
    {},
    { ...DEFAULT_APPEARANCE, extra: 'x' },
    { ...DEFAULT_APPEARANCE, coat: 'purple' },
    { ...DEFAULT_APPEARANCE, eyes: 3 },
    { coat: 'ginger', pattern: 'tabby', eyes: 'green' },
    { ...DEFAULT_APPEARANCE, accessory: '<script>' }
  ]) {
    assert.equal(parseAppearance(bad), null)
  }
})
test('cat name', () => {
  assert.equal(parseCatName('  Biscuit '), 'Biscuit')
  for (const bad of ['', '   ', 'a'.repeat(25), 'a\nb', 5, null]) assert.equal(parseCatName(bad), null)
})

test('friend code: generate makes valid codes from the list', () => {
  for (let i = 0; i < 300; i++) {
    const c = generateCode((n) => randomInt(n))
    assert.ok(isValidCode(c), c)
    assert.match(c, /^[a-z]{3,7}-[a-z]{3,7}-\d{2}$/)
  }
  assert.equal(
    generateCode(() => 0),
    `${WORDS[0]}-${WORDS[0]}-00`
  )
  assert.equal(
    generateCode((n) => n - 1),
    `${WORDS[1023]}-${WORDS[1023]}-99`
  )
})
test('friend code: generate asks for uniform indexes and takes no remainder itself', () => {
  const asked: number[] = []
  generateCode((n) => {
    asked.push(n)
    return 0
  })
  assert.deepEqual(asked, [1024, 1024, 100])
  // a source that is uniform makes every word about equally likely
  const seen = new Map<string, number>()
  for (let i = 0; i < 20_000; i++) {
    const w = generateCode((n) => randomInt(n)).split('-')[0]!
    seen.set(w, (seen.get(w) ?? 0) + 1)
  }
  assert.ok(seen.size > 1000, `only ${seen.size} different first words in 20000 codes`)
  assert.ok(Math.max(...seen.values()) < 50)
})
test('friend code: entropy', () => {
  assert.equal(CODE_COUNT, 1024 * 1024 * 100)
})
test('friend code: normalise', () => {
  assert.equal(normalizeCode('otter comet 42'), 'otter-comet-42')
  assert.equal(normalizeCode(' Otter_Comet_42 '), 'otter-comet-42')
  assert.equal(normalizeCode('OTTER-COMET-42'), 'otter-comet-42')
  assert.equal(normalizeCode('otter - comet  _ 42'), 'otter-comet-42')
  assert.equal(normalizeCode('otter comet42'), 'otter-comet-42')
  assert.equal(normalizeCode('\totter-comet-07\n'), 'otter-comet-07')
  for (const bad of [
    '',
    'otter',
    'otter-comet',
    'otter-comet-4',
    'otter-comet-420',
    'otter-comet-xx',
    'otter-zzzzzz-42',
    'zzzzzz-comet-42',
    'otter-comet-42-extra',
    '!!!',
    'otter.comet.42',
    'otter-comet-42'.repeat(5),
    'NOODLE-48K2'
  ]) {
    assert.equal(normalizeCode(bad), null, bad)
  }
  assert.equal(normalizeCode(5 as unknown as string), null)
})
test('friend code: validity needs both words on the list', () => {
  assert.ok(isValidCode('otter-comet-42'))
  for (const bad of ['otter-comet-4', 'Otter-comet-42', 'otter-zzzzz-42', 'otter comet 42', 'zzzzz-comet-42']) {
    assert.ok(!isValidCode(bad), bad)
  }
})
test('friend code: label', () => {
  assert.equal(codeLabel('otter-comet-42'), 'Otter')
})

const base = { visitId: 'v-1' }
test('parse visit', () => {
  const ok = parseVisitMessage('visit', {
    ...base,
    from: UID.toUpperCase(),
    name: 'Biscuit',
    appearance: DEFAULT_APPEARANCE,
    level: 3
  })
  assert.deepEqual(ok, {
    type: 'visit',
    visitId: 'v-1',
    from: UID,
    name: 'Biscuit',
    appearance: DEFAULT_APPEARANCE,
    level: 3
  })
})
test('parse visit: malformed', () => {
  const good = { ...base, from: UID, name: 'B', appearance: DEFAULT_APPEARANCE, level: 1 }
  for (const patch of [
    { from: 'x' },
    { name: '' },
    { appearance: { coat: 'x' } },
    { level: 0 },
    { level: 1.5 },
    { level: 100001 },
    { level: '3' },
    { visitId: 'bad id!' },
    { visitId: '' }
  ]) {
    assert.equal(parseVisitMessage('visit', { ...good, ...patch }), null, JSON.stringify(patch))
  }
})
test('parse visit_ok, visit_no, visit_end', () => {
  assert.deepEqual(parseVisitMessage('visit_ok', base), { type: 'visit_ok', visitId: 'v-1' })
  for (const reason of ['nobody', 'busy', 'focus', 'asleep']) {
    assert.deepEqual(parseVisitMessage('visit_no', { ...base, reason }), { type: 'visit_no', visitId: 'v-1', reason })
  }
  assert.equal(parseVisitMessage('visit_no', { ...base, reason: 'rude' }), null)
  assert.equal(parseVisitMessage('visit_no', base), null)
  assert.deepEqual(parseVisitMessage('visit_end', { ...base, by: 'host' }), {
    type: 'visit_end',
    visitId: 'v-1',
    by: 'host'
  })
  assert.equal(parseVisitMessage('visit_end', { ...base, by: 'both' }), null)
})
test('parse steal, drop, shoo, mess', () => {
  for (const item of ITEMS) {
    assert.deepEqual(parseVisitMessage('steal', { ...base, item }), { type: 'steal', visitId: 'v-1', item })
    assert.deepEqual(parseVisitMessage('drop', { ...base, item }), { type: 'drop', visitId: 'v-1', item })
  }
  for (const ev of ['steal', 'drop']) {
    for (const item of ['wallet', '', 7, null, undefined]) {
      assert.equal(parseVisitMessage(ev, { ...base, item }), null)
    }
  }
  assert.deepEqual(parseVisitMessage('shoo', base), { type: 'shoo', visitId: 'v-1' })
  assert.deepEqual(parseVisitMessage('mess', { ...base, print: 'paw' }), { type: 'mess', visitId: 'v-1', print: 'paw' })
  assert.equal(parseVisitMessage('mess', { ...base, print: 'blood' }), null)
  assert.equal(parseVisitMessage('mess', base), null)
})
test('parse: junk payloads and events', () => {
  for (const p of [null, undefined, 1, 'x', [], {}]) {
    for (const ev of ['visit', 'visit_ok', 'shoo', 'nope']) assert.equal(parseVisitMessage(ev, p), null)
  }
  assert.equal(parseVisitMessage('nope', base), null)
  assert.equal(parseVisitMessage('__proto__', base), null)
})

const free: HostState = {
  accepts: 'friends',
  hosting: false,
  away: false,
  focusRound: false,
  bedtime: false,
  hidden: false,
  isFriend: true
}
test('host rules', () => {
  assert.equal(refusal(free), null)
  assert.equal(refusal({ ...free, isFriend: false }), 'nobody')
  assert.equal(refusal({ ...free, accepts: 'nobody' }), 'nobody')
  assert.equal(refusal({ ...free, focusRound: true }), 'focus')
  assert.equal(refusal({ ...free, bedtime: true }), 'asleep')
  assert.equal(refusal({ ...free, hosting: true }), 'busy')
  assert.equal(refusal({ ...free, away: true }), 'busy')
  assert.equal(refusal({ ...free, hidden: true }), 'busy')
  // order: nobody > focus > asleep > busy
  assert.equal(refusal({ ...free, isFriend: false, focusRound: true }), 'nobody')
  assert.equal(refusal({ ...free, focusRound: true, bedtime: true, hosting: true }), 'focus')
  assert.equal(refusal({ ...free, bedtime: true, hosting: true }), 'asleep')
})
test('in-visit messages', () => {
  const active = { visitId: 'v-1', guest: UID, startedAt: 1000 }
  const steal: VisitMessage = { type: 'steal', visitId: 'v-1', item: 'fish' }
  const shoo: VisitMessage = { type: 'shoo', visitId: 'v-1' }
  assert.equal(acceptsInVisit(steal, active, true, 2000, 150_000), true)
  assert.equal(acceptsInVisit(steal, active, false, 2000, 150_000), false)
  assert.equal(acceptsInVisit(shoo, active, false, 2000, 150_000), true)
  assert.equal(acceptsInVisit(shoo, active, true, 2000, 150_000), false)
  assert.equal(acceptsInVisit(steal, null, true, 2000, 150_000), false)
  assert.equal(acceptsInVisit({ ...steal, visitId: 'other' }, active, true, 2000, 150_000), false)
  assert.equal(acceptsInVisit(steal, active, true, 1000 + 150_001, 150_000), false)
  assert.equal(acceptsInVisit({ type: 'visit_ok', visitId: 'v-1' }, active, true, 2000, 150_000), false)
})

test('SQL whitelists match TypeScript', () => {
  const sql = readSql()
  assert.ok(sql.startsWith('-- DRAFT, NOT APPLIED'))
  const ids = (key: string): string[] => {
    const m = new RegExp(`a->>'${key}'\\)\\s*=\\s*any \\(array\\[([^\\]]*)\\]`).exec(sql)
    assert.ok(m, key)
    return (m[1] ?? '').split(',').map((s) => s.trim().replace(/'/g, ''))
  }
  assert.deepEqual(ids('coat'), [...COATS])
  assert.deepEqual(ids('pattern'), [...PATTERNS])
  assert.deepEqual(ids('eyes'), [...EYES])
  assert.deepEqual(ids('accessory'), [...ACCESSORIES])
  assert.ok(!sql.includes('—'))
})

test('SQL stays inside the stray schema', () => {
  const sql = readSql()
  const live = sql
    .split('\n')
    .filter((l) => !l.startsWith('--'))
    .join('\n')
  assert.ok(!/\bpublic\.[a-z_]/i.test(live), 'no public.* objects')
  assert.ok(
    !/\b(create|alter|drop)\s+(or replace\s+)?(table|function|policy|trigger|index|schema)\s+(if (not )?exists\s+)?(\S+\s+on\s+)?auth\./i.test(
      live
    ),
    'no auth changes'
  )
  for (const m of live.matchAll(/create\s+policy\s+"([^"]+)"\s+on\s+(\S+)/gi)) {
    assert.ok(m[2]!.startsWith('stray.') || (m[2] === 'realtime.messages' && m[1]!.startsWith('stray_')), m[1])
  }
  assert.ok(/-- ROLLBACK/.test(sql) && /drop schema if exists stray cascade/.test(sql))
})

test('the lists are the drawn art (the app test checks them against the sprites)', () => {
  assert.deepEqual(
    [...ITEMS],
    ['sock', 'fish', 'key', 'coin', 'mug', 'pen', 'sticky', 'cookie', 'usb', 'duck', 'plant']
  )
  assert.deepEqual([...COATS], ['ginger', 'black', 'cream', 'grey', 'cocoa', 'lilac'])
  assert.deepEqual([...ACCESSORIES], ['none', 'bandana', 'scarf', 'bell', 'bow', 'crown', 'glasses'])
})

test('mess spill, optional positions, extra keys rejected', () => {
  const m = { type: 'mess', visitId: 'v-1', print: 'spill', x: 40, y: 50 } as const
  const { event, payload } = encodeVisitMessage(m)
  assert.deepEqual(parseVisitMessage(event, payload), m)
  assert.deepEqual(parseVisitMessage('mess', { visitId: 'v-1', print: 'spill', x: 150 }), {
    type: 'mess',
    visitId: 'v-1',
    print: 'spill',
    x: 100
  })
  assert.equal(parseVisitMessage('mess', { visitId: 'v-1', print: 'spill', x: 'a' }), null)
  assert.equal(parseVisitMessage('mess', { visitId: 'v-1', print: 'spill', z: 1 }), null)
  assert.deepEqual(parseVisitMessage('steal', { visitId: 'v-1', item: 'duck' }), {
    type: 'steal',
    visitId: 'v-1',
    item: 'duck'
  })
})

test('every appearance id parses, bow and scarf included', () => {
  for (const coat of COATS)
    for (const accessory of ACCESSORIES) {
      assert.ok(parseAppearance({ coat, pattern: 'tabby', eyes: 'green', accessory }))
    }
  for (const old of ['white', 'brown', 'blue']) {
    assert.equal(parseAppearance({ coat: old, pattern: 'tabby', eyes: 'green', accessory: 'none' }), null)
  }
  for (const old of ['collar', 'hat']) {
    assert.equal(parseAppearance({ coat: 'ginger', pattern: 'tabby', eyes: 'green', accessory: old }), null)
  }
})

test('itemsForVisit: 1 to 3 distinct whitelisted items, same on both ends', () => {
  for (let i = 0; i < 300; i++) {
    const items = itemsForVisit('visit' + i)
    assert.ok(items.length >= 1 && items.length <= 3)
    assert.equal(new Set(items).size, items.length)
    for (const it of items) assert.ok((ITEMS as readonly string[]).includes(it))
    assert.deepEqual(itemsForVisit('visit' + i), items)
  }
})

test('the other lists and the event names', () => {
  assert.deepEqual([...PRINTS], ['paw', 'fur', 'scratch', 'spill'])
  assert.deepEqual([...REFUSALS], ['nobody', 'busy', 'focus', 'asleep'])
  assert.deepEqual(
    [...EVENTS],
    ['visit', 'visit_ok', 'visit_no', 'visit_end', 'steal', 'drop', 'shoo', 'mess', 'sign', 'reply']
  )
})

// The relay's error codes are the public API of validation.
const LOOK = { coat: 'ginger', pattern: 'tabby', eyes: 'green', accessory: 'none' }
test('parseMessage: every message type parses with valid fields', () => {
  const good: Array<[string, unknown]> = [
    ['visit', { visitId: 'a1', from: UID, name: 'Noodle', appearance: LOOK, level: 3 }],
    ['visit_ok', { visitId: 'a1' }],
    ['visit_no', { visitId: 'a1', reason: 'busy' }],
    ['visit_end', { visitId: 'a1', by: 'guest' }],
    ['steal', { visitId: 'a1', item: 'fish', x: 10, y: 99.5 }],
    ['drop', { visitId: 'a1', item: 'sock' }],
    ['shoo', { visitId: 'a1' }],
    ['mess', { visitId: 'a1', print: 'paw', x: 0, y: 100 }]
  ]
  for (const [e, p] of good) assert.equal(parseMessage(e, p).ok, true, e)
})

test('parseMessage: bad values are rejected with a reason', () => {
  const cases: Array<[unknown, unknown, string]> = [
    ['nope', { visitId: 'a' }, 'unknown_event'],
    ['toString', { visitId: 'a' }, 'unknown_event'],
    [5, { visitId: 'a' }, 'unknown_event'],
    ['shoo', null, 'bad_payload'],
    ['shoo', [], 'bad_payload'],
    ['shoo', { visitId: 'a', extra: 1 }, 'extra_field'],
    ['shoo', { visitId: 'a b' }, 'bad_visit_id'],
    ['shoo', { visitId: 'x'.repeat(65) }, 'bad_visit_id'],
    ['steal', { visitId: 'a', item: 'gold' }, 'bad_item'],
    ['mess', { visitId: 'a', print: 'blood' }, 'bad_print'],
    ['mess', { visitId: 'a', print: 'paw', x: Infinity }, 'bad_position'],
    ['mess', { visitId: 'a', print: 'paw', x: '5' }, 'bad_position'],
    ['visit_no', { visitId: 'a', reason: 'rude' }, 'bad_reason'],
    ['visit_end', { visitId: 'a', by: 'cat' }, 'bad_by'],
    ['visit', { visitId: 'a', from: 'me', name: 'N', appearance: LOOK, level: 1 }, 'bad_from'],
    ['visit', { visitId: 'a', from: UID, name: '', appearance: LOOK, level: 1 }, 'bad_name'],
    [
      'visit',
      { visitId: 'a', from: UID, name: 'N', appearance: { ...LOOK, coat: 'neon' }, level: 1 },
      'bad_appearance'
    ],
    ['visit', { visitId: 'a', from: UID, name: 'N', appearance: { ...LOOK, hat: 'x' }, level: 1 }, 'bad_appearance'],
    ['visit', { visitId: 'a', from: UID, name: 'N', appearance: LOOK, level: 1.5 }, 'bad_level']
  ]
  for (const [e, p, why] of cases) {
    const r = parseMessage(e, p)
    assert.equal(r.ok, false, `${String(e)} ${JSON.stringify(p)}`)
    if (!r.ok) assert.equal(r.error, why, `${String(e)} ${JSON.stringify(p)}`)
    if (typeof e === 'string') assert.equal(parseVisitMessage(e, p), null)
  }
})

test('parseMessage: positions are clamped, the result is rebuilt, wire round-trips', () => {
  const r = parseMessage('mess', { visitId: 'a', print: 'paw', x: 5000, y: -3 })
  assert.ok(r.ok)
  if (r.ok) assert.deepEqual(r.msg, { type: 'mess', visitId: 'a', print: 'paw', x: 100, y: 0 })
  const m = { type: 'steal', visitId: 'a', item: 'key', x: 1, y: 2 } as const
  const w = encodeVisitMessage(m)
  assert.deepEqual(parseVisitMessage(w.event, w.payload), m)
})

test('all 11 items parse and spill is a valid mess', () => {
  for (const item of ITEMS) assert.equal(parseMessage('steal', { visitId: 'a', item }).ok, true, item)
  assert.equal(parseMessage('mess', { visitId: 'a', print: 'spill', x: 3, y: 4 }).ok, true)
})

test('every message type survives encode then parse, and junk is dropped', () => {
  const msgs: VisitMessage[] = [
    { type: 'visit', visitId: 'a1', from: UID, name: 'Noodle', appearance: LOOK as never, level: 1 },
    { type: 'visit_ok', visitId: 'a1' },
    { type: 'visit_no', visitId: 'a1', reason: 'asleep' },
    { type: 'visit_end', visitId: 'a1', by: 'guest' },
    { type: 'steal', visitId: 'a1', item: 'duck' },
    { type: 'drop', visitId: 'a1', item: 'usb' },
    { type: 'shoo', visitId: 'a1' },
    { type: 'mess', visitId: 'a1', print: 'spill' }
  ]
  for (const m of msgs) {
    const { event, payload } = encodeVisitMessage(m)
    assert.deepEqual(parseVisitMessage(event, payload), m)
  }
  const v = { visitId: 'a', from: UID, name: 'N', appearance: LOOK, level: 1 }
  assert.equal(parseVisitMessage('visit', { ...v, name: 'a\u0007b' }), null)
  assert.equal(parseVisitMessage('visit', { ...v, name: 'x'.repeat(25) }), null)
  assert.equal(parseVisitMessage('steal', { visitId: 'a', item: 'sock', x: 'left' }), null)
  assert.equal(parseVisitMessage('mess', { visitId: 'a', print: 'screenshot' }), null)
})
