// Lists the licence of every installed package. With --production (the default) only packages
// that end up in a shipped build are checked; --all includes build and test tools.
// Exits 1 if a checked package has a licence outside the allowlist. No dependencies: it reads
// package-lock.json and node_modules/*/package.json.
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ALLOWED = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Python-2.0',
  'Unlicense'
])
const all = process.argv.includes('--all')

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const rows = []
for (const [path, meta] of Object.entries(lock.packages)) {
  if (path === '' || meta.link) continue
  if (!all && (meta.dev || meta.devOptional)) continue
  const file = join(root, path, 'package.json')
  if (!existsSync(file)) continue
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  let lic = pkg.license ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(' OR ') : undefined)
  if (typeof lic === 'object' && lic !== null) lic = lic.type
  rows.push({ name: pkg.name, version: pkg.version, license: String(lic ?? 'UNKNOWN') })
}
// "(MIT OR Apache-2.0)" is fine if any alternative is allowed; "AND" needs every part allowed.
const ok = (expr) => {
  const parts = expr.replace(/[()]/g, '').split(/\s+(OR|AND)\s+/)
  const ids = parts.filter((_, i) => i % 2 === 0)
  return expr.includes(' AND ') ? ids.every((i) => ALLOWED.has(i)) : ids.some((i) => ALLOWED.has(i))
}
const summary = {}
for (const r of rows) summary[r.license] = (summary[r.license] ?? 0) + 1
console.log(`${all ? 'all' : 'production'} packages: ${rows.length}`)
for (const [l, n] of Object.entries(summary).sort()) console.log(`  ${l}: ${n}`)
const bad = rows.filter((r) => !ok(r.license))
for (const r of bad) console.log(`NOT ALLOWED: ${r.name}@${r.version} ${r.license}`)
process.exit(bad.length ? 1 : 0)
