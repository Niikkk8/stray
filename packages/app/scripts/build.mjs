// esbuild bundles: main and preload for Electron (CommonJS, node), the two renderers (browser).
// --tests compiles src and test to build-test/ for node --test.
import { build } from 'esbuild'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const tests = process.argv.includes('--tests')
// --live: the checks in test/live, which talk to the real project as throwaway anonymous users
const live = process.argv.includes('--live')

// Friends over the internet need the project URL and the publishable key (both are public by design).
// They come from the environment or packages/app/.env.local; without them that option says it is not set up.
function online(name) {
  if (process.env[name]) return process.env[name]
  if (!existsSync('.env.local')) return ''
  const line = readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(name + '='))
  return line ? line.slice(name.length + 1).trim() : ''
}
const define = {
  __STRAY_SUPABASE_URL__: JSON.stringify(tests ? '' : online('STRAY_SUPABASE_URL')),
  __STRAY_SUPABASE_KEY__: JSON.stringify(
    tests ? '' : online('STRAY_SUPABASE_PUBLISHABLE_KEY') || online('STRAY_SUPABASE_ANON_KEY')
  )
}

if (tests) {
  rmSync('build-test', { recursive: true, force: true })
  const files = readdirSync('test')
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => join('test', f))
  await build({
    entryPoints: files,
    outdir: 'build-test/test',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    define,
    sourcemap: 'inline',
    external: ['electron', '@electron/fuses', '@electric-sql/pglite'],
    logLevel: 'warning'
  })
} else if (live) {
  rmSync('build-live', { recursive: true, force: true })
  await build({
    entryPoints: readdirSync('test/live')
      .filter((f) => f.endsWith('.ts'))
      .map((f) => join('test/live', f)),
    outdir: 'build-live',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    define,
    external: ['electron', '@electric-sql/pglite'],
    logLevel: 'warning'
  })
} else {
  rmSync('dist', { recursive: true, force: true })
  const common = { bundle: true, sourcemap: true, logLevel: 'warning', target: 'es2022' }
  await build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    define,
    outfile: 'dist/main.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
  await build({
    ...common,
    entryPoints: ['src/preloadOverlay.ts'],
    outfile: 'dist/preloadOverlay.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
  await build({
    ...common,
    entryPoints: ['src/preloadSettings.ts'],
    outfile: 'dist/preloadSettings.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
  await build({
    ...common,
    entryPoints: ['src/preloadIntro.ts'],
    outfile: 'dist/preloadIntro.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
  await build({
    ...common,
    entryPoints: ['src/preloadChat.ts'],
    outfile: 'dist/preloadChat.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
  await build({
    ...common,
    entryPoints: ['src/preloadInvite.ts'],
    outfile: 'dist/preloadInvite.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
  await build({
    ...common,
    entryPoints: ['src/renderer/intro.ts'],
    outfile: 'dist/intro.js',
    platform: 'browser',
    format: 'iife'
  })
  await build({
    ...common,
    entryPoints: ['src/renderer/chat.ts'],
    outfile: 'dist/chat.js',
    platform: 'browser',
    format: 'iife'
  })
  await build({
    ...common,
    entryPoints: ['src/renderer/invite.ts'],
    outfile: 'dist/invite.js',
    platform: 'browser',
    format: 'iife'
  })
  await build({
    ...common,
    entryPoints: ['src/renderer/overlay.ts'],
    outfile: 'dist/overlay.js',
    platform: 'browser',
    format: 'iife'
  })
  await build({
    ...common,
    entryPoints: ['src/renderer/settings.ts'],
    outfile: 'dist/settings.js',
    platform: 'browser',
    format: 'iife'
  })
  console.log('built dist/')
}
