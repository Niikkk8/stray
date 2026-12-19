// Stands in for the owner's app: accepts friends, answers visits, shoos thieves, visits bots.
import { mulberry32 } from '../util.js'
import { makeArgs } from './args.js'
import { Bot, NORMAL_TIMING, scaleTiming } from './bot.js'

const a = makeArgs(process.argv.slice(2))
const owner = new Bot({
  url: a.get('url') ?? process.env.STRAY_RELAY_URL ?? 'ws://127.0.0.1:8787',
  name: 'Owner',
  appearance: { coat: 'black', pattern: 'plain', eyes: 'green', accessory: 'none' },
  rng: mulberry32(a.num('seed', 99)),
  timing: scaleTiming(NORMAL_TIMING, a.num('speed', 1)),
  okChance: 1,
  shooChance: 0.8,
  visitsOut: a.get('no-visits') === undefined,
  log: (ev, f) => console.log(JSON.stringify({ t: new Date().toISOString(), ev, ...f }))
})
await owner.start()
console.log(`friend-code: ${owner.code}`)
const stop = () => {
  owner.stop()
  setTimeout(() => process.exit(0), 200)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
