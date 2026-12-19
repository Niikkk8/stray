import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Logger } from '../server/log.js'
import { Store } from '../server/store.js'
import { tmpDir } from './helpers.js'

test('store writes atomically, reloads, and moves a corrupt file aside', async () => {
  const t = tmpDir()
  try {
    const f = join(t.dir, 'state.json')
    const s = new Store(f, 1)
    s.state.identities['u1'] = { tokenHash: 'h', createdAt: 1 }
    s.touch()
    s.flush()
    assert.ok(existsSync(f))
    assert.ok(!existsSync(`${f}.tmp`), 'no temp file left behind')
    assert.equal(new Store(f).state.identities['u1']?.tokenHash, 'h')
    writeFileSync(f, '{broken')
    const s2 = new Store(f)
    assert.deepEqual(s2.state.identities, {})
    assert.ok(readdirSync(t.dir).some((n) => n.startsWith('state.json.corrupt-')))
  } finally {
    t.done()
  }
})

test('logger rotates by size and keeps a fixed number of files', () => {
  const t = tmpDir()
  try {
    const f = join(t.dir, 'relay.log')
    const l = new Logger({ file: f, maxBytes: 500, keep: 2, console: false })
    for (let i = 0; i < 100; i++) l.log('msg', { type: 'mess', size: i })
    const names = readdirSync(t.dir).sort()
    assert.deepEqual(names, ['relay.log', 'relay.log.1', 'relay.log.2'])
    assert.ok(readFileSync(f, 'utf8').length <= 500)
  } finally {
    t.done()
  }
})
