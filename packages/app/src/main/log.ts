// Plain text log in userData/log.txt, rotated to log.1.txt at 1 MB. Nothing is sent anywhere.
import { appendFileSync, existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const LOG_MAX_BYTES = 1024 * 1024

export class Logger {
  readonly file: string
  private bytes = 0
  constructor(
    dir: string,
    private echo = false
  ) {
    this.file = join(dir, 'log.txt')
    try {
      this.bytes = existsSync(this.file) ? statSync(this.file).size : 0
    } catch {
      this.bytes = 0
    }
  }
  log(msg: string): void {
    const line = `${new Date().toISOString()} ${msg}\n`
    if (this.echo) process.stdout.write(line)
    try {
      if (this.bytes + line.length > LOG_MAX_BYTES) this.rotate()
      appendFileSync(this.file, line)
      this.bytes += Buffer.byteLength(line)
    } catch {
      /* logging must never crash the app */
    }
  }
  /** For "Delete all my data": the log holds friend codes. */
  clear(): void {
    for (const f of [this.file, this.file.replace(/log\.txt$/, 'log.1.txt')])
      try {
        rmSync(f, { force: true })
      } catch {
        /* ignore */
      }
    this.bytes = 0
  }
  rotate(): void {
    const old = this.file.replace(/log\.txt$/, 'log.1.txt')
    try {
      rmSync(old, { force: true })
      renameSync(this.file, old)
    } catch {
      /* ignore */
    }
    this.bytes = 0
  }
}
