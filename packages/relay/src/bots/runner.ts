import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { mulberry32 } from '../util.js'
import type { Identity } from '../client/index.js'
import { Bot, NORMAL_TIMING, scaleTiming } from './bot.js'
import { BOT_CATS } from './designs.js'

interface RunnerOptions {
  url: string
  count: number
  seed: number
  speed: number
  friendCode?: string
  identityFile: string | null
  log: (ev: string, f: Record<string, unknown>) => void
}

/** Starts N bots with distinct names and designs. Identities are kept so a restart keeps the same cats. */
export async function startBots(o: RunnerOptions): Promise<Bot[]> {
  const ids: Record<string, Identity> =
    o.identityFile && existsSync(o.identityFile)
      ? (JSON.parse(readFileSync(o.identityFile, 'utf8')) as Record<string, Identity>)
      : {}
  const save = () => {
    if (!o.identityFile) return
    mkdirSync(dirname(o.identityFile), { recursive: true })
    writeFileSync(`${o.identityFile}.tmp`, JSON.stringify(ids), { mode: 0o600 })
    renameSync(`${o.identityFile}.tmp`, o.identityFile)
  }
  const bots: Bot[] = []
  for (let i = 0; i < o.count; i++) {
    const cat = BOT_CATS[i % BOT_CATS.length]!
    const name = i < BOT_CATS.length ? cat.name : `${cat.name}${i}`
    const bot = new Bot({
      url: o.url,
      name,
      appearance: cat.appearance,
      level: 1 + i * 3,
      rng: mulberry32(o.seed + i),
      timing: scaleTiming(NORMAL_TIMING, o.speed),
      ...(ids[name] ? { identity: ids[name] } : {}),
      onIdentity: (id) => {
        ids[name] = id
        save()
      },
      ...(o.friendCode ? { friendCode: o.friendCode } : {}),
      log: o.log
    })
    await bot.start()
    bots.push(bot)
  }
  return bots
}
