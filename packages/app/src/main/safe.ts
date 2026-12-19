// Electron safeStorage as a SecretCodec. On Windows it uses DPAPI: the data can only be
// decrypted by the same Windows user on the same machine.
import { safeStorage } from 'electron'
import type { SecretCodec } from '../settings/secrets'

export function safeStorageCodec(): SecretCodec {
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => {
      try {
        return safeStorage.encryptString(plain).toString('base64')
      } catch {
        return null
      }
    },
    decrypt: (enc) => {
      try {
        return safeStorage.decryptString(Buffer.from(enc, 'base64'))
      } catch {
        return null
      }
    }
  }
}
