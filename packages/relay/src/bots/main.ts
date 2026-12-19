import { makeArgs } from './args.js'
import { startBots } from './runner.js'

const a = makeArgs(process.argv.slice(2))
const bots = await startBots({
  url: a.get('url') ?? process.env.STRAY_RELAY_URL ?? 'ws://127.0.0.1:8787',
  count: a.num('count', 3),
  seed: a.num('seed', Date.now() % 100000),
  speed: a.num('speed', 1),
  ...(a.get('friend-code') ? { friendCode: a.get('friend-code')! } : {}),
  identityFile: a.get('identities') ?? 'data/bots.json',
  log: (ev, f) => console.log(JSON.stringify({ t: new Date().toISOString(), ev, ...f }))
})
console.log(`${bots.length} bots running. Friend codes: ${bots.map((b) => b.code).join(' ')}`)
const stop = () => {
  for (const b of bots) b.stop()
  setTimeout(() => process.exit(0), 200)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
