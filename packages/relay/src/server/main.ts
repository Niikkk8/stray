import { startRelay } from './server.js'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const host = arg('host') ?? process.env.STRAY_RELAY_HOST ?? '127.0.0.1'
const port = Number(arg('port') ?? process.env.STRAY_RELAY_PORT ?? 8787)
const dataDir = arg('data') ?? process.env.STRAY_RELAY_DATA ?? 'data'
const allowNonLoopback = process.argv.includes('--i-know-there-is-no-tls')

let r: Awaited<ReturnType<typeof startRelay>>
try {
  r = await startRelay({ host, port, dataDir, logToConsole: true, allowNonLoopback })
} catch (e) {
  console.error(`stray-relay: ${(e as Error).message}`)
  process.exit(2)
}
console.log(`stray-relay listening on ${r.url} (data: ${dataDir})`)

// State is written on every way out: a signal, a crash, and the last tick of a normal exit.
process.on('exit', () => r.flush())
let stopping = false
const stop = async (code: number): Promise<void> => {
  if (stopping) return
  stopping = true
  try {
    await r.stop()
  } finally {
    process.exit(code)
  }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(sig, () => void stop(0))
process.on('uncaughtException', (e) => {
  console.error('stray-relay: uncaught exception', e)
  void stop(1)
})
process.on('unhandledRejection', (e) => {
  console.error('stray-relay: unhandled rejection', e)
  void stop(1)
})
