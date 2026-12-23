// The electron-builder configuration promises things the docs repeat: names, a per-user install, the
// invite link scheme, and nothing but the bundles inside the asar. These tests pin the configuration.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const APP = resolve(__dirname, '..', '..')
const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as {
  version: string
  build: {
    appId: string
    productName: string
    files: string[]
    asarUnpack: string[]
    protocols: { schemes: string[] }[]
    win: { target: string[]; artifactName: string; icon: string }
    nsis: Record<string, unknown>
    publish: Record<string, string>
  }
}

test('names, installer kind and artifact names', () => {
  const b = pkg.build
  assert.equal(b.appId, 'io.github.niikkk8.stray')
  assert.equal(b.productName, 'Stray')
  assert.deepEqual(b.win.target, ['nsis', 'zip'])
  assert.equal(b.win.artifactName, 'Stray-${version}-portable.${ext}')
  assert.equal(b.nsis.artifactName, 'Stray-Setup-${version}.exe')
  assert.equal(b.nsis.perMachine, false)
  assert.equal(b.nsis.allowElevation, false)
  assert.equal(b.nsis.createDesktopShortcut, true)
  assert.equal(b.nsis.createStartMenuShortcut, true)
})

test('the stray:// scheme is registered by the installer', () => {
  assert.deepEqual(pkg.build.protocols[0]?.schemes, ['stray'])
})

test('only bundles go into the asar: no source maps, no node_modules', () => {
  const f = pkg.build.files
  assert.ok(f.includes('!**/*.map'))
  assert.ok(f.includes('!node_modules/**/*'))
  assert.ok(!f.some((p) => p.startsWith('src') || p.startsWith('test')))
})

test('the Win32 check script is unpacked, because PowerShell cannot read inside an asar', () => {
  assert.deepEqual(pkg.build.asarUnpack, ['static/win32-check.ps1'])
  assert.ok(existsSync(join(APP, 'static', 'win32-check.ps1')))
})

test('the uninstaller script offers to delete the data and keeps it on update and silent runs', () => {
  const nsh = readFileSync(join(APP, 'installer', 'uninstall.nsh'), 'utf8')
  assert.match(nsh, /customUnInstall/)
  assert.match(nsh, /isUpdated/)
  assert.match(nsh, /\/SD IDNO/)
  assert.match(nsh, /MB_DEFBUTTON2/, 'Enter keeps the friends')
})

test('updates come from the GitHub releases of this repository, and never ask for administrator rights', () => {
  assert.deepEqual(pkg.build.publish, { provider: 'github', owner: 'Niikkk8', repo: 'stray' })
  assert.equal(pkg.build.nsis.packElevateHelper, false)
})
