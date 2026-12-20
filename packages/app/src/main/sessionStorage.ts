// Keeps the anonymous sign-in between runs, encrypted with the Windows user's key when available.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'

export function sessionStorage(dir: string): {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
} {
  const file = join(dir, 'online-session.bin')
  const read = (): Record<string, string> => {
    try {
      if (!existsSync(file)) return {}
      const raw = readFileSync(file)
      const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8')
      return JSON.parse(text) as Record<string, string>
    } catch {
      return {}
    }
  }
  const write = (v: Record<string, string>): void => {
    const text = JSON.stringify(v)
    writeFileSync(file, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text)
  }
  return {
    getItem: (k) => read()[k] ?? null,
    setItem: (k, v) => write({ ...read(), [k]: v }),
    removeItem: (k) => {
      const all = read()
      delete all[k]
      write(all)
    }
  }
}
