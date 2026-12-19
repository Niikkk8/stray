// The Electron fuses are flipped by the electron-builder afterPack hook. These tests read the
// hook's configuration, and flip the fuses on a real copy of the Electron binary and read them back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const APP = resolve(__dirname, '..', '..')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the fuses config is a CommonJS module shared with the electron-builder hook
const { FUSES, makeFuseConfig } = require(join(APP, 'scripts', 'fuses.cjs')) as {
  FUSES: Record<string, boolean>
  makeFuseConfig: (v: unknown, o: unknown, extra?: object) => Record<string, unknown>
}
const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as {
  build: { afterPack?: string; asar?: boolean }
  devDependencies: Record<string, string>
}

test('the fuse list is exactly the hardened set', () => {
  assert.deepEqual(FUSES, {
    RunAsNode: false,
    EnableNodeCliInspectArguments: false,
    EnableNodeOptionsEnvironmentVariable: false,
    OnlyLoadAppFromAsar: true,
    EnableCookieEncryption: true,
    GrantFileProtocolExtraPrivileges: false
  })
})

test('electron-builder runs the hook, the hook file exists and exports a function, the app is packed in an asar', () => {
  assert.equal(pkg.build.afterPack, 'scripts/afterPack.cjs')
  assert.ok(existsSync(join(APP, pkg.build.afterPack)))
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the fuses config is a CommonJS module shared with the electron-builder hook
  const hook = require(join(APP, pkg.build.afterPack)) as { default: unknown; executablePath: (c: object) => string }
  assert.equal(typeof hook.default, 'function')
  const ctx = (platform: string) => ({
    appOutDir: 'out',
    electronPlatformName: platform,
    packager: { appInfo: { productFilename: 'Stray' }, executableName: 'stray' }
  })
  assert.equal(hook.executablePath(ctx('win32')), join('out', 'Stray.exe'))
  assert.equal(hook.executablePath(ctx('linux')), join('out', 'stray'))
  assert.notEqual(pkg.build.asar, false, 'OnlyLoadAppFromAsar needs an asar')
  assert.ok(pkg.devDependencies['@electron/fuses'] && !/^[\^~]/.test(pkg.devDependencies['@electron/fuses']))
})

test('flipping the fuses on a copy of the real Electron binary sets exactly these values', async () => {
  const exe = resolve(APP, '..', '..', 'node_modules', 'electron', 'dist', 'electron.exe')
  if (!existsSync(exe)) return // not a Windows checkout: the config tests above still ran
  const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options, FuseState } = await import('@electron/fuses')
  const dir = mkdtempSync(join(tmpdir(), 'stray-fuses-'))
  try {
    const copy = join(dir, 'Stray.exe')
    copyFileSync(exe, copy)
    const before = await getCurrentFuseWire(copy)
    assert.equal(before[FuseV1Options.RunAsNode], FuseState.ENABLE, 'a stock Electron has RunAsNode on')
    await flipFuses(copy, makeFuseConfig(FuseVersion, FuseV1Options) as Parameters<typeof flipFuses>[1])
    const after = await getCurrentFuseWire(copy)
    assert.equal(after[FuseV1Options.RunAsNode], FuseState.DISABLE)
    assert.equal(after[FuseV1Options.EnableNodeCliInspectArguments], FuseState.DISABLE)
    assert.equal(after[FuseV1Options.EnableNodeOptionsEnvironmentVariable], FuseState.DISABLE)
    assert.equal(after[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE)
    assert.equal(after[FuseV1Options.EnableCookieEncryption], FuseState.ENABLE)
    assert.equal(after[FuseV1Options.GrantFileProtocolExtraPrivileges], FuseState.DISABLE)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
