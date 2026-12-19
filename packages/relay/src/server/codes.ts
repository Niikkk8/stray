// Prints the friend codes the relay knows. Reads the admin token from data/admin-token.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const base = process.env.STRAY_RELAY_HTTP ?? `http://127.0.0.1:${process.env.STRAY_RELAY_PORT ?? 8787}`
const dataDir = process.env.STRAY_RELAY_DATA ?? 'data'
const token = readFileSync(join(dataDir, 'admin-token'), 'utf8').trim()
const res = await fetch(`${base}/admin/codes`, { headers: { 'x-admin-token': token } })
if (!res.ok) {
  console.error(`relay answered ${res.status}`)
  process.exit(1)
}
const { codes } = (await res.json()) as { codes: Array<{ name: string; code: string }> }
for (const c of codes) console.log(`${c.code}  ${c.name}`)
