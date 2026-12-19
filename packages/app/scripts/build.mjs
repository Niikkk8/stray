// esbuild bundles: main and preload for Electron (CommonJS, node), the two renderers (browser).
// --tests compiles src and test to build-test/ for node --test.
import { build } from 'esbuild'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const tests = process.argv.includes('--tests')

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
    sourcemap: 'inline',
    external: ['electron', '@electron/fuses'],
    logLevel: 'warning'
  })
} else {
  rmSync('dist', { recursive: true, force: true })
  const common = { bundle: true, sourcemap: true, logLevel: 'warning', target: 'es2022' }
  await build({
    ...common,
    entryPoints: ['src/main/main.ts'],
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
