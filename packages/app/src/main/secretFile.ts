// One small encrypted file in the data folder: the sign-in, the recovery key, the messages.
// A file that cannot be read is kept aside, never overwritten: it may be the only way back to a cat.
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export interface FileCodec {
  /** false = nothing on this computer can encrypt */
  available(): boolean
  encrypt(text: string): Buffer
  decrypt(raw: Buffer): string
}

export class SecretFile {
  /** the file could not be read, now or in an earlier run; it is at `<file>.unreadable` */
  lost: boolean
  private value: unknown = null
  /** the unreadable file is still in its place */
  private stuck = false

  constructor(
    private file: string,
    private codec: FileCodec,
    /** what to do when Windows cannot encrypt: keep it in memory only, or write it as it is */
    private plain: 'memory' | 'plain',
    log: (s: string) => void
  ) {
    this.lost = this.aside().length > 0
    if (!existsSync(file)) return
    try {
      const raw = this.read()
      this.value = JSON.parse(codec.available() ? codec.decrypt(raw) : raw.toString('utf8'))
    } catch (e) {
      this.lost = true
      log(`${file.replace(/^.*[\\/]/, '')} cannot be read (${(e as Error).message.slice(0, 60)}); kept as .unreadable`)
      this.stuck = true
      try {
        this.setAside()
      } catch {
        /* tried again before anything is written */
      }
    }
  }

  /** A virus scanner or a backup can hold a file for a moment. */
  private read(): Buffer {
    for (let i = 0; ; i++)
      try {
        return readFileSync(this.file)
      } catch (e) {
        if (i === 4) throw e
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
      }
  }

  private aside(): string[] {
    const dir = dirname(this.file)
    if (!existsSync(dir)) return []
    const name = `${basename(this.file)}.unreadable`
    return readdirSync(dir)
      .filter((f) => f.startsWith(name))
      .map((f) => join(dir, f))
  }

  private setAside(): void {
    const n = this.aside().length
    renameSync(this.file, `${this.file}.unreadable${n ? `-${n + 1}` : ''}`)
    this.stuck = false
  }

  get(): unknown {
    return this.value
  }

  /** Throws if it could not be written. */
  set(v: unknown): void {
    this.value = v
    if (this.stuck && existsSync(this.file)) this.setAside()
    if (v === null) return rmSync(this.file, { force: true })
    const encrypt = this.codec.available()
    if (!encrypt && this.plain === 'memory') return
    const text = JSON.stringify(v)
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, encrypt ? this.codec.encrypt(text) : text)
    renameSync(tmp, this.file)
  }

  /** The copy kept aside is of no use any more. */
  dropLost(): void {
    for (const f of this.aside()) rmSync(f, { force: true })
    this.lost = false
  }

  /** For "Delete all my data": the copy kept aside goes as well. */
  wipe(): void {
    this.set(null)
    this.dropLost()
  }
}
