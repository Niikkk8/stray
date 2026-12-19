// Server plus bots in one process (still over a real WebSocket). The bots print their
// friend codes; add one in the app, or pass --friend-code to have the bots add that friend code.
import { startRelay } from '../server/server.js'
import { makeArgs } from './args.js'
import { startBots } from './runner.js'

const a = makeArgs(process.argv.slice(2))
const dataDir = a.get('data') ?? 'data'
const r = await startRelay({
  host: a.get('host') ?? '127.0.0.1',
  port: a.num('port', 8787),
  dataDir,
  logToConsole: false
})
console.log(`relay on ${r.url}`)
const bots = await startBots({
  url: r.url,
  count: a.num('count', 3),
  seed: a.num('seed', 1),
  speed: a.num('speed', 1),
  ...(a.get('friend-code') ? { friendCode: a.get('friend-code')! } : {}),
  identityFile: `${dataDir}/bots.json`,
  log: (ev, f) => console.log(JSON.stringify({ t: new Date().toISOString(), ev, ...f }))
})
console.log(`bot friend codes: ${bots.map((b) => `${b.code}`).join(' ')}`)
const stop = async () => {
  for (const b of bots) b.stop()
  await r.stop()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
