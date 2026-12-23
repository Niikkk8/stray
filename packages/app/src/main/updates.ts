// Updates: looks at GitHub for a newer release, downloads it in the background and installs it when
// the person quits or asks for a restart. electron-updater does the work; this file holds the rules.
// No electron import here, so the tests run it as it is. What protects an update: docs/security.md.

import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import type { UpdateView } from '../shared'

const HOUR = 3_600_000
/** A successful look counts for this long. A failed one (no network yet) is repeated on the next tick. */
export const CHECK_EVERY = 24 * HOUR
export const TICK_EVERY = HOUR
/** After the start, so the cat is on screen and the friends are connected first. */
export const FIRST_CHECK = 15_000

/** installed = can replace itself, portable = can only say so, off = a dev or test run: no updates at all */
export type UpdateKind = 'installed' | 'portable' | 'off'

/** The installer leaves its uninstaller next to the app; the zip has none. */
export function updateKind(packaged: boolean, checkRun: boolean, exe: string): UpdateKind {
  if (!packaged || checkRun) return 'off'
  return existsSync(join(dirname(exe), `Uninstall ${basename(exe)}`)) ? 'installed' : 'portable'
}

/** The parts of electron-updater used here. */
export type Updater = Pick<
  AppUpdater,
  | 'autoDownload'
  | 'autoInstallOnAppQuit'
  | 'allowDowngrade'
  | 'allowPrerelease'
  | 'disableWebInstaller'
  | 'isUserWithinRollout'
  | 'logger'
  | 'checkForUpdates'
  | 'quitAndInstall'
> & { on(event: 'update-downloaded', fn: (info: { version: string }) => void): unknown }

/**
 * electron-updater makes a random id per install, keeps it in the data folder and sends it with every
 * request, for staged rollouts. Stray has none, so every copy sends the same zeros and no file is made.
 */
export function withoutInstallId(updater: Updater): void {
  updater.isUserWithinRollout = () => true
  Object.assign(updater, {
    stagingUserIdPromise: { value: Promise.resolve('00000000-0000-0000-0000-000000000000') }
  })
}

/** Errors of the updater carry stack traces and whole web pages; the log gets the first line. */
const short = (m: unknown): string => String(m instanceof Error ? m.message : m).split('\n', 1)[0]!.slice(0, 300) // prettier-ignore

interface Deps {
  updater: Updater
  kind: 'installed' | 'portable'
  /** the switch in Settings */
  on: () => boolean
  /** a visit is going on */
  busy: () => boolean
  now: () => number
  log: (text: string) => void
  /** there is something new to show */
  changed: () => void
}

export class Updates {
  /** a newer version: on disk and ready (installed), or only known about (portable) */
  private found: string | null = null
  private checkedAt: number | null = null
  private checking = false
  private download: { cancel(): void } | null = null

  constructor(private d: Deps) {
    const u = d.updater
    withoutInstallId(u)
    u.autoDownload = d.kind === 'installed'
    u.autoInstallOnAppQuit = d.kind === 'installed' && d.on()
    u.allowDowngrade = false
    u.allowPrerelease = false
    u.disableWebInstaller = true
    u.logger = {
      info: (m) => d.log(`update: ${short(m)}`),
      warn: (m) => d.log(`update: ${short(m)}`),
      error: (m) => d.log(`update failed: ${short(m)}`)
    }
    u.on('update-downloaded', ({ version }) => {
      this.download = null
      if (d.on()) this.show(version)
    })
  }

  get version(): string | null {
    return this.d.on() ? this.found : null
  }

  private show(version: string): void {
    this.found = version
    this.d.changed()
  }

  /** Called after the start and every hour: looks when the last good look is a day old. */
  async tick(): Promise<void> {
    if (!this.d.on() || this.checking) return
    if (this.checkedAt !== null && this.d.now() - this.checkedAt < CHECK_EVERY) return
    this.checking = true
    try {
      const r = await this.d.updater.checkForUpdates()
      this.checkedAt = this.d.now()
      if (!r?.isUpdateAvailable) return
      if (this.d.kind === 'portable') {
        this.show(r.updateInfo.version)
        return
      }
      // an even newer one replaces the one on disk, which is gone while this one comes in
      if (this.found !== null && this.found !== r.updateInfo.version) {
        this.found = null
        this.d.changed()
      }
      this.download = r.cancellationToken ?? null
      // switched off while it was looking
      if (!this.d.on()) this.download?.cancel()
      await r.downloadPromise
    } catch {
      // the updater has logged it and nobody is told. A failed look is repeated on the next tick; a failed
      // download waits a day, so a broken release is not fetched every hour
    } finally {
      this.download = null
      this.checking = false
    }
  }

  /** The switch was flipped. Off means off: no look, no download, and what is on disk is not installed. */
  switched(): void {
    const on = this.d.on()
    this.d.updater.autoInstallOnAppQuit = this.d.kind === 'installed' && on
    if (on) {
      this.checkedAt = null
      void this.tick()
    } else {
      this.found = null
      this.download?.cancel()
    }
    this.d.changed()
  }

  /** "Restart to update". Never while a cat is visiting or away. */
  restart(): 'ok' | 'busy' | 'none' {
    if (this.d.kind !== 'installed' || !this.version) return 'none'
    if (this.d.busy()) return 'busy'
    // silent, and start the app again afterwards
    this.d.updater.quitAndInstall(true, true)
    return 'ok'
  }

  view(): UpdateView {
    return { kind: this.d.kind, version: this.version }
  }
}
