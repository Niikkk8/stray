import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

interface LogOptions {
  file: string | null
  maxBytes: number
  keep: number
  console: boolean
}

/**
 * JSON-lines log with size rotation (relay.log, relay.log.1 ... relay.log.<keep>).
 * Callers pass types, sizes and short ids only; message contents are never given to it.
 */
export class Logger {
  private size = 0
  constructor(private o: LogOptions) {
    if (o.file) {
      mkdirSync(dirname(o.file), { recursive: true })
      this.size = existsSync(o.file) ? statSync(o.file).size : 0
    }
  }
  log(ev: string, fields: Record<string, unknown> = {}): void {
    const line = JSON.stringify({ t: new Date().toISOString(), ev, ...fields }) + '\n'
    if (this.o.console) process.stdout.write(line)
    if (!this.o.file) return
    if (this.size + line.length > this.o.maxBytes) this.rotate()
    appendFileSync(this.o.file, line)
    this.size += line.length
  }
  private rotate(): void {
    const f = this.o.file!
    rmSync(`${f}.${this.o.keep}`, { force: true })
    for (let i = this.o.keep - 1; i >= 1; i--) {
      if (existsSync(`${f}.${i}`)) renameSync(`${f}.${i}`, `${f}.${i + 1}`)
    }
    if (existsSync(f)) renameSync(f, `${f}.1`)
    this.size = 0
  }
}
