// Fails if a tracked file looks like it holds a secret, a personal path or a personal email.
// Run: npm run check:secrets. It reads `git ls-files`, so it checks what would be published.
// A line holding a deliberately fake value can carry the marker `check-secrets:allow`.
// The author email in git commit metadata is not in a file and is out of scope.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const self = 'scripts/check-secrets.mjs'

const CONTENT = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe or OpenAI style secret key', /\b(?:sk_live_|sk-[A-Za-z0-9]{32,}|sk-ant-)[A-Za-z0-9_-]{8,}/],
  ['JWT (Supabase keys are JWTs)', /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/],
  ['key assignment', /\b(?:api[_-]?key|secret|token|password|passwd)\b["']?\s*[:=]\s*["'][A-Za-z0-9+/_-]{24,}["']/i],
  [
    'absolute Windows user path',
    /\b[A-Za-z]:[\\/]+Users[\\/]+(?!<|%|\$|\{|Public\b|Default\b|name\b|you\b|user\b|username\b)[^\\/\s"'`)]+/i
  ],
  [
    'absolute macOS or Linux home path',
    /(?:^|[\s"'`(=])\/(?:Users|home)\/(?!<|name\b|you\b|user\b|username\b|runner\b)[A-Za-z0-9._-]+\//
  ]
]
// a domain starts with a letter and ends in a letter-only label that is not a file extension
const EMAIL =
  /[A-Za-z0-9._%+-]+@[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.(?!(?:png|jpe?g|gif|webp|svg|json|js|mjs|cjs|ts|css|html|md|ico|ttf|woff2?)\b)[A-Za-z]{2,}\b/g
const EMAIL_OK = /(?:@example\.(?:com|org|net)$|@users\.noreply\.github\.com$|^noreply@|@localhost$)/i
// npm scoped package names and version specifiers look like emails: "@scope/name@1.2.3".
const NAME_FILE = [
  ['.env file', (f) => /(^|\/)\.env(\..*)?$/.test(f) && basename(f) !== '.env.example'],
  ['key or certificate file', (f) => /\.(pem|key|p12|pfx|jks|keystore)$/i.test(f)],
  ['ssh key', (f) => /(^|\/)id_(rsa|dsa|ecdsa|ed25519)/.test(f)],
  ['credentials file', (f) => /(^|\/)credentials([._-]|$)/i.test(basename(f))],
  ['token file', (f) => /(^|\/)(admin-token|\.npmrc|\.netrc)$/.test(f)],
  ['browser profile or settings dump', (f) => /(^|\/)(settings\.bad\.json|Cookies|Login Data)$/.test(f)]
]

const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
const hits = []
for (const f of files) {
  for (const [what, test] of NAME_FILE) if (test(f)) hits.push(`${f}: ${what}`)
  if (f === self || f === 'package-lock.json') continue
  let text
  try {
    text = readFileSync(join(root, f))
  } catch {
    continue
  }
  if (text.includes(0)) continue // binary
  const lines = text.toString('utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    if (line.includes('check-secrets:allow')) return // a fake value in a test, marked on its own line
    for (const [what, re] of CONTENT) if (re.test(line)) hits.push(`${f}:${i + 1}: ${what}`)
    for (const m of line.match(EMAIL) ?? []) if (!EMAIL_OK.test(m)) hits.push(`${f}:${i + 1}: email address ${m}`)
  })
}
if (hits.length) {
  console.error(`check:secrets found ${hits.length} problem(s):`)
  for (const h of hits) console.error(`  ${h}`)
  process.exit(1)
}
console.log(`check:secrets: ${files.length} tracked files, nothing found`)
