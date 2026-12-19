import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RelayClient } from '../client/index.js'
import type { Appearance } from '@stray/protocol'
import type { RelayConfig } from '../server/config.js'
import { startRelay, type RunningRelay } from '../server/server.js'

export const LOOK: Appearance = { coat: 'ginger', pattern: 'tabby', eyes: 'green', accessory: 'none' }
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function testServer(over: Partial<RelayConfig> = {}): Promise<RunningRelay> {
  return startRelay({
    port: 0,
    dataDir: null,
    newIdentitiesPerHour: 10_000,
    maxConnsPerIp: 500,
    lookupsPerMin: 10_000,
    ...over
  })
}

export function tmpDir(): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'stray-relay-'))
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) }
}

export interface TestCat {
  c: RelayClient
  uid: string
  code: string
  got: Array<{ from: string; type: string; msg: Record<string, unknown> }>
}

export async function newCat(url: string, name: string): Promise<TestCat> {
  const c = new RelayClient({ url })
  const id = await c.connect()
  const code = await c.upsertPet(name, LOOK, 1)
  const got: TestCat['got'] = []
  c.onMessage((from, msg) => got.push({ from, type: msg.type, msg: msg as unknown as Record<string, unknown> }))
  return { c, uid: id.uid, code, got }
}

export async function befriend(a: TestCat, b: TestCat): Promise<void> {
  await a.c.requestFriend(b.code)
  const row = (await b.c.listFriends()).find((r) => r.uid === a.uid)!
  await b.c.respondFriend(row.id, 'accept')
}

/** Poll until `fn` is true (max `ms`). */
export async function until(fn: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (fn()) return true
    await sleep(10)
  }
  return fn()
}
