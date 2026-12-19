// Copies the built sprites from packages/art/dist into assets/ (git-ignored), building them first
// when they are missing. Runs before `npm run build` and `npm test`.
//   npm run sync-art
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const art = resolve(root, '..', 'art')

if (!existsSync(join(art, 'dist', 'cat', 'manifest.json')) || !existsSync(join(art, 'dist', 'fx', 'manifest.json'))) {
  execFileSync(process.execPath, [join(art, 'src', 'build.mjs')], { stdio: 'inherit' })
}

for (const kind of ['cat', 'fx']) {
  const dst = join(root, 'assets', kind)
  rmSync(dst, { recursive: true, force: true })
  mkdirSync(dst, { recursive: true })
  cpSync(join(art, 'dist', kind), dst, { recursive: true })
}
console.log('synced sprites from packages/art/dist into assets/')
