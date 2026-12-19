// Settings file: userData/settings.json. Read once, validated field by field, written atomically.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomInt, randomUUID } from 'node:crypto'
import { generateCode } from '@stray/protocol'
import { migrateSettings, validateSettings, type Settings } from '../settings/schema'
import { hideSecrets, revealSecrets, type SecretCodec } from '../settings/secrets'

export class SettingsStore {
  readonly file: string
  private current: Settings
  /** codec: encrypts the relay token on disk (Electron safeStorage in the app); null = plaintext. */
  constructor(
    dir: string,
    private log: (s: string) => void,
    private codec: SecretCodec | null = null
  ) {
    this.file = join(dir, 'settings.json')
    let raw: unknown = {}
    if (existsSync(this.file)) {
      try {
        raw = JSON.parse(readFileSync(this.file, 'utf8'))
      } catch (e) {
        this.log(`settings.json unreadable (${(e as Error).message}); kept a copy as settings.bad.json, using defaults`)
        try {
          copyFileSync(this.file, join(dir, 'settings.bad.json'))
        } catch {
          /* ignore */
        }
      }
    }
    let s = validateSettings(migrateSettings(revealSecrets(raw, this.codec, this.log)))
    if (!s.friendCode) s = { ...s, friendCode: generateCode((n) => randomInt(n)) }
    if (!s.localId) s = { ...s, localId: randomUUID() }
    this.current = s
    this.save(s)
  }
  get(): Settings {
    return this.current
  }
  /** Delete everything stored about this install: a new friend code, a new local id, no relay identity, intro not shown. */
  reset(): Settings {
    try {
      rmSync(join(this.file, '..', 'settings.bad.json'), { force: true })
    } catch {
      /* ignore */
    }
    return this.save({ ...validateSettings({}), friendCode: generateCode((n) => randomInt(n)), localId: randomUUID() })
  }
  save(s: Settings): Settings {
    this.current = validateSettings(s)
    const tmp = this.file + '.tmp'
    try {
      writeFileSync(tmp, JSON.stringify(hideSecrets(this.current, this.codec, this.log), null, 2))
      renameSync(tmp, this.file)
    } catch (e) {
      this.log(`could not save settings: ${(e as Error).message}`)
    }
    return this.current
  }
}
