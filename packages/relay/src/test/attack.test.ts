import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runAttacks } from '../attack/attacks.js'

test('every attack in the threat list is stopped', async () => {
  const rs = await runAttacks()
  assert.ok(rs.length >= 30)
  const failed = rs.filter((r) => !r.pass)
  assert.deepEqual(failed, [], failed.map((f) => `${f.attack}: ${f.actual}`).join('\n'))
})
