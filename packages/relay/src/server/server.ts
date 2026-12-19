import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { defaultConfig, type RelayConfig } from './config.js'
import { Logger } from './log.js'
import { Relay, short, type Conn } from './relay.js'
import { Store } from './store.js'

export interface RunningRelay {
  relay: Relay
  port: number
  host: string
  url: string
  adminToken: string
  /** Writes state to disk now. Called on every exit path. */
  flush(): void
  stop(): Promise<void>
}

/** 127.0.0.0/8, ::1 and localhost. Anything else is reachable from other machines. */
export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/** The minimal part of a WebSocket that safeSend needs (a fake in the tests). */
export interface Sendable {
  readyState: number
  OPEN: number
  bufferedAmount: number
  send(data: string): void
  terminate(): void
}

/**
 * Sends one frame unless the connection is closed. A connection that already has more than
 * `maxBuffered` bytes waiting is a slow or stalled reader: it is cut off, so one stuck client
 * cannot make the relay hold unbounded memory. Returns false if the frame was not sent.
 */
export function safeSend(ws: Sendable, obj: unknown, maxBuffered: number, onSlow: () => void): boolean {
  if (ws.readyState !== ws.OPEN) return false
  if (ws.bufferedAmount > maxBuffered) {
    onSlow()
    ws.terminate()
    return false
  }
  ws.send(JSON.stringify(obj))
  return true
}

const normIp = (ip: string | undefined): string => (ip ?? 'unknown').replace(/^::ffff:/, '')

/** The WebSocket and HTTP transport around Relay. */
export async function startRelay(over: Partial<RelayConfig> = {}): Promise<RunningRelay> {
  const cfg = defaultConfig(over)
  if (!isLoopback(cfg.host) && !cfg.allowNonLoopback) {
    throw new Error(
      `refusing to listen on ${cfg.host}: the relay has no TLS, so everything (tokens included) would cross the network in clear text. ` +
        'Use 127.0.0.1, or a tunnel that encrypts (Tailscale) and pass --i-know-there-is-no-tls.'
    )
  }
  const dir = cfg.dataDir
  if (dir) mkdirSync(dir, { recursive: true })
  const logger = new Logger({
    file: dir ? join(dir, 'logs', 'relay.log') : null,
    maxBytes: cfg.logMaxBytes,
    keep: cfg.logKeep,
    console: cfg.logToConsole
  })
  const store = new Store(dir ? join(dir, 'state.json') : null)
  const relay = new Relay(cfg, logger, store)

  // Admin token: lets the owner read friend codes. Kept in data/, never sent anywhere.
  let adminToken = randomBytes(24).toString('base64url')
  if (dir) {
    const f = join(dir, 'admin-token')
    if (existsSync(f)) adminToken = readFileSync(f, 'utf8').trim()
    else writeFileSync(f, adminToken, { mode: 0o600 })
  }

  const started = Date.now()
  const ipCount = new Map<string, number>()
  let nextId = 1

  const http: Server = createServer(
    { maxHeaderSize: cfg.maxHeaderBytes },
    (req: IncomingMessage, res: ServerResponse) => {
      const json = (code: number, body: unknown) => {
        res.writeHead(code, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff'
        })
        res.end(JSON.stringify(body))
      }
      // Both endpoints are GET and take no body. Any body is refused before it is read.
      if (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0) {
        res.shouldKeepAlive = false
        json(413, { error: 'no_body_allowed' })
        req.destroy()
        return
      }
      const url = (req.url ?? '').split('?')[0]
      if (req.method === 'GET' && url === '/health') {
        return json(200, {
          up: true,
          uptimeS: Math.round((Date.now() - started) / 1000),
          connections: relay.connectionCount(),
          counters: relay.counters
        })
      }
      if (req.method === 'GET' && url === '/admin/codes') {
        const given = Buffer.from(String(req.headers['x-admin-token'] ?? ''))
        const want = Buffer.from(adminToken)
        if (given.length !== want.length || !timingSafeEqual(given, want)) return json(401, { error: 'unauthorized' })
        return json(200, { codes: relay.codes() })
      }
      json(404, { error: 'not_found' })
    }
  )

  const wss = new WebSocketServer({ server: http, maxPayload: cfg.maxMessageBytes })

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const ip = normIp(req.socket.remoteAddress)
    // Closing the same socket twice or sending on a dead one must never crash the server.
    ws.on('error', (e: Error & { code?: string }) => {
      if (e.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') {
        relay.counters.oversize++
        logger.log('oversize', { ip })
      }
    })
    if ((ipCount.get(ip) ?? 0) >= cfg.maxConnsPerIp) {
      relay.counters.connectionsRefused++
      logger.log('conn_refused', { ip })
      ws.close(1013, 'too many connections')
      return
    }
    ipCount.set(ip, (ipCount.get(ip) ?? 0) + 1)
    const conn: Conn = {
      id: nextId++,
      ip,
      uid: null,
      helloAt: Date.now(),
      send: (o) => {
        safeSend(ws, o, cfg.maxBufferedBytes, () => {
          relay.counters.slowClosed++
          logger.log('slow_reader_closed', { ip })
        })
      },
      close: (code, reason) => ws.close(code, reason)
    }
    relay.onConnect(conn)
    const hello = setTimeout(() => {
      if (!conn.uid) ws.close(1008, 'hello timeout')
    }, cfg.helloTimeoutMs)
    hello.unref()
    ws.on('message', (data, isBinary) => {
      lastFrame.set(ws, Date.now())
      if (isBinary) return conn.send({ ok: false, error: 'bad_frame' })
      relay.onFrame(conn, data.toString('utf8'))
    })
    ws.on('close', () => {
      clearTimeout(hello)
      relay.onClose(conn)
      const n = (ipCount.get(ip) ?? 1) - 1
      if (n <= 0) ipCount.delete(ip)
      else ipCount.set(ip, n)
      logger.log('disconnect', { uid: short(conn.uid) })
    })
  })

  // Dead connection detection and housekeeping.
  const alive = new WeakSet<WebSocket>()
  const lastFrame = new WeakMap<WebSocket, number>()
  wss.on('connection', (ws) => {
    lastFrame.set(ws, Date.now())
    alive.add(ws)
    ws.on('pong', () => alive.add(ws))
  })
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate()
        continue
      }
      // idle: alive at the TCP level (it answers pings) but sends no frames; clients ping every 60 s
      if (Date.now() - (lastFrame.get(ws) ?? 0) > cfg.idleTimeoutMs) {
        relay.counters.idleClosed++
        logger.log('idle_closed')
        ws.close(1001, 'idle')
        continue
      }
      alive.delete(ws)
      ws.ping()
    }
    relay.sweep()
  }, cfg.sweepMs)
  timer.unref()

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(cfg.port, cfg.host, () => resolve())
  })
  const port = (http.address() as AddressInfo).port
  logger.log('start', { host: cfg.host, port })

  return {
    relay,
    port,
    host: cfg.host,
    adminToken,
    url: `ws://${cfg.host}:${port}`,
    flush: () => store.flush(),
    async stop() {
      clearInterval(timer)
      store.flush()
      for (const ws of wss.clients) ws.terminate()
      await new Promise<void>((r) => wss.close(() => r()))
      await new Promise<void>((r) => http.close(() => r()))
      store.flush()
      logger.log('stop')
    }
  }
}
