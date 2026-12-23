// The three encrypted files in the data folder, with the Windows user's own key (DPAPI).
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { SupportedStorage } from '@supabase/supabase-js'
import type { KeyStore } from '../friends/supabase'
import { normalizeRecoveryKey } from '@stray/protocol'
import { SecretFile, type FileCodec } from './secretFile'

const codec: FileCodec = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: (t) => safeStorage.encryptString(t),
  decrypt: (b) => safeStorage.decryptString(b)
}

export class Secrets {
  private session: SecretFile
  private key: SecretFile
  /** messages with friends; without encryption they are not written at all */
  readonly chats: SecretFile

  constructor(dir: string, log: (s: string) => void) {
    this.session = new SecretFile(join(dir, 'online-session.bin'), codec, 'plain', log)
    this.key = new SecretFile(join(dir, 'recovery.bin'), codec, 'plain', log)
    this.chats = new SecretFile(join(dir, 'chats.bin'), codec, 'memory', log)
  }

  /** The sign-in was there but Windows could not open it, and no key brought the cat back since. */
  get signInLost(): boolean {
    return this.session.lost
  }
  /** The cat is back: nothing to say about the old sign-in any more. */
  catFound(): void {
    this.session.dropLost()
    this.key.dropLost()
  }

  /** a sign-in to the friends service is stored, whatever the app uses now */
  get signedIn(): boolean {
    return Object.keys(this.sessions()).length > 0
  }

  readonly storage: SupportedStorage = {
    getItem: (k) => this.sessions()[k] ?? null,
    setItem: (k, v) => this.session.set({ ...this.sessions(), [k]: v }),
    removeItem: (k) => {
      const all = { ...this.sessions() }
      delete all[k]
      this.session.set(all)
    }
  }
  private sessions(): Record<string, string> {
    return (this.session.get() as Record<string, string> | null) ?? {}
  }

  readonly keys: KeyStore = {
    get: () => {
      const v = this.key.get() as { key?: unknown; registered?: unknown; moved?: unknown } | null
      const key = normalizeRecoveryKey(v?.key)
      return key ? { key, registered: v?.registered === true, moved: v?.moved === true } : null
    },
    set: (v) => this.key.set(v)
  }

  /** A new cat: forget who this computer was. */
  wipeIdentity(): void {
    this.session.wipe()
    this.key.wipe()
  }
  wipeAll(): void {
    this.wipeIdentity()
    this.chats.wipe()
  }
}
