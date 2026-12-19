import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsStore } from '../src/main/store'
import type { SecretCodec } from '../src/settings/secrets'

const UID = '0b6c3f9e-1d2a-4c5b-8e7f-9a0b1c2d3e4f'
const TOKEN = 'abcdefghijklmnopqrstuvwx0123456789' // check-secrets:allow fake value

// A stand-in for Electron safeStorage: reversible, but the text on disk is not the token.
const fake = (ok = true): SecretCodec => ({
  available: () => ok,
  encrypt: (p) => 'X' + Buffer.from(p).toString('base64').split('').reverse().join(''),
  decrypt: (e) => (e.startsWith('X') ? Buffer.from(e.slice(1).split('').reverse().join(''), 'base64').toString() : null)
})

function withDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'stray-secrets-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const read = (dir: string): string => readFileSync(join(dir, 'settings.json'), 'utf8')

test('a plaintext token from an older version is migrated to an encrypted one on first load', () => {
  withDir((dir) => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ relayIdentity: { uid: UID, token: TOKEN } }))
    const s = new SettingsStore(dir, () => {}, fake())
    assert.deepEqual(s.get().relayIdentity, { uid: UID, token: TOKEN })
    const disk = read(dir)
    assert.ok(!disk.includes(TOKEN), 'the token is not on disk in plain text')
    assert.ok(disk.includes('tokenEnc'))
    const again = new SettingsStore(dir, () => {}, fake())
    assert.deepEqual(again.get().relayIdentity, { uid: UID, token: TOKEN })
  })
})

test('a token that cannot be decrypted drops the identity and says so', () => {
  withDir((dir) => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ relayIdentity: { uid: UID, tokenEnc: 'v1:garbage' } }))
    const logs: string[] = []
    const s = new SettingsStore(dir, (t) => logs.push(t), fake())
    assert.equal(s.get().relayIdentity, null)
    assert.ok(logs.some((l) => l.includes('could not be decrypted')))
  })
})

test('without OS encryption the token stays plaintext and a warning is logged', () => {
  withDir((dir) => {
    const logs: string[] = []
    const s = new SettingsStore(dir, (t) => logs.push(t), fake(false))
    s.save({ ...s.get(), relayIdentity: { uid: UID, token: TOKEN } })
    assert.ok(read(dir).includes(TOKEN))
    assert.ok(logs.some((l) => l.includes('plaintext')))
  })
})
