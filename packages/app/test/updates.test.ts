// The rules around electron-updater: when it looks, what it may do, and that nothing personal goes along.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NsisUpdater } from 'electron-updater'
import { CHECK_EVERY, TICK_EVERY, Updates, updateKind, withoutInstallId, type Updater } from '../src/main/updates'

interface World {
  on: boolean
  busy: boolean
  now: number
  latest: string | null
  fail: boolean
  broken: boolean
  looks: number
  installs: unknown[][]
  cancelled: number
  changes: number
  log: string[]
}

function setup(kind: 'installed' | 'portable', over: Partial<World> = {}) {
  const w: World = {
    on: true,
    busy: false,
    now: 0,
    latest: '0.2.1',
    fail: false,
    broken: false,
    looks: 0,
    installs: [],
    cancelled: 0,
    changes: 0,
    log: [],
    ...over
  }
  let downloaded: (i: { version: string }) => void = () => {}
  const updater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    on: (_e: string, fn: typeof downloaded) => (downloaded = fn),
    checkForUpdates: async () => {
      w.looks++
      if (w.fail) {
        updater.logger.error(new Error('net::ERR_INTERNET_DISCONNECTED\n at a stack\n at another'))
        throw new Error('no network')
      }
      const version = w.latest
      if (!version) return { isUpdateAvailable: false, updateInfo: { version: '0.2.0' } }
      let stop: (e: Error) => void = () => {}
      const stopped = new Promise<never>((_, reject) => (stop = reject))
      return {
        isUpdateAvailable: true,
        updateInfo: { version },
        cancellationToken: {
          cancel: () => {
            w.cancelled++
            stop(new Error('cancelled'))
          }
        },
        downloadPromise: updater.autoDownload
          ? w.broken
            ? Promise.reject(new Error('sha512 checksum mismatch'))
            : Promise.race([stopped, new Promise((r) => setImmediate(r)).then(() => downloaded({ version }))])
          : null
      }
    },
    quitAndInstall: (...a: unknown[]) => w.installs.push(a)
  } as unknown as Updater & { logger: { error(e: unknown): void } }
  const updates = new Updates({
    updater,
    kind,
    on: () => w.on,
    busy: () => w.busy,
    now: () => w.now,
    log: (t) => w.log.push(t),
    changed: () => w.changes++
  })
  return { w, updater, updates }
}

test('installed: looks, downloads, is ready, and looks again a day later', async () => {
  const { w, updates } = setup('installed')
  await updates.tick()
  assert.deepEqual(updates.view(), { kind: 'installed', version: '0.2.1' })
  assert.equal(w.changes, 1)
  for (w.now = TICK_EVERY; w.now < CHECK_EVERY; w.now += TICK_EVERY) await updates.tick()
  assert.equal(w.looks, 1)
  await updates.tick()
  assert.equal(w.looks, 2)
})

test('a failed look is silent, logged in one line, and repeated on the next tick', async () => {
  const { w, updates } = setup('installed', { fail: true })
  await updates.tick()
  assert.equal(updates.version, null)
  assert.equal(w.changes, 0)
  assert.deepEqual(w.log, ['update failed: net::ERR_INTERNET_DISCONNECTED'])
  w.fail = false
  await updates.tick()
  assert.equal(updates.version, '0.2.1')
})

test('a download that fails is not ready, and is not fetched again every hour', async () => {
  const { w, updates } = setup('installed', { broken: true })
  await updates.tick()
  assert.equal(updates.version, null)
  w.now = TICK_EVERY
  await updates.tick()
  assert.equal(w.looks, 1)
  w.now = CHECK_EVERY
  w.broken = false
  await updates.tick()
  assert.equal(updates.version, '0.2.1')
})

test('restart: only with something ready, never during a visit', async () => {
  const { w, updates } = setup('installed')
  assert.equal(updates.restart(), 'none')
  await updates.tick()
  w.busy = true
  assert.equal(updates.restart(), 'busy')
  assert.deepEqual(w.installs, [])
  w.busy = false
  assert.equal(updates.restart(), 'ok')
  assert.deepEqual(w.installs, [[true, true]], 'silent, and the app starts again')
})

test('switched off: no look, and a downloaded update is not installed on quit', async () => {
  const off = setup('installed', { on: false })
  assert.equal(off.updater.autoInstallOnAppQuit, false)
  await off.updates.tick()
  assert.equal(off.w.looks, 0)

  const { w, updater, updates } = setup('installed')
  await updates.tick()
  assert.equal(updater.autoInstallOnAppQuit, true)
  w.on = false
  updates.switched()
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(updates.version, null)
  assert.equal(updates.restart(), 'none')
})

test('switched off during a download: it stops', async () => {
  const { w, updates } = setup('installed')
  const looking = updates.tick()
  await Promise.resolve()
  await Promise.resolve()
  w.on = false
  updates.switched()
  await looking
  assert.equal(w.cancelled, 1)
  assert.equal(updates.version, null)
})

test('portable: says so, downloads nothing, installs nothing', async () => {
  const { w, updater, updates } = setup('portable')
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  await updates.tick()
  assert.deepEqual(updates.view(), { kind: 'portable', version: '0.2.1' })
  assert.equal(updates.restart(), 'none')
  assert.deepEqual(w.installs, [])
})

test('which copy this is: a dev or check run never updates, the uninstaller tells an install from the zip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stray-kind-'))
  const exe = join(dir, 'Stray.exe')
  assert.equal(updateKind(false, false, exe), 'off')
  assert.equal(updateKind(true, true, exe), 'off')
  assert.equal(updateKind(true, false, exe), 'portable')
  writeFileSync(join(dir, 'Uninstall Stray.exe'), '')
  assert.equal(updateKind(true, false, exe), 'installed')
})

test('the real electron-updater: no id for this install is made, kept or sent', async () => {
  const data = mkdtempSync(join(tmpdir(), 'stray-updater-'))
  mkdirSync(join(data, 'user'))
  const config = join(data, 'app-update.yml')
  writeFileSync(config, 'provider: generic\nurl: http://127.0.0.1:1/\nupdaterCacheDirName: none\n')
  const app = {
    version: '0.2.0',
    name: 'Stray',
    isPackaged: true,
    appUpdateConfigPath: config,
    userDataPath: join(data, 'user'),
    baseCachePath: data,
    whenReady: () => Promise.resolve(),
    onQuit: () => {}
  }
  const sent: unknown[] = []
  const updater = new NsisUpdater(null, app as never)
  Object.assign(updater, {
    logger: null,
    httpExecutor: {
      request: async (o: { headers: unknown }) => {
        sent.push(o.headers)
        return 'version: 0.2.0\nfiles: []\n'
      }
    }
  })
  withoutInstallId(updater)
  const r = await updater.checkForUpdates()
  assert.equal(r?.isUpdateAvailable, false)
  assert.equal(sent.length, 1)
  assert.match(JSON.stringify(sent[0]), /"x-user-staging-id":"00000000-0000-0000-0000-000000000000"/)
  assert.deepEqual(readdirSync(join(data, 'user')), [])
})
