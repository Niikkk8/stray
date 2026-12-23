import { randomInt } from 'node:crypto'
import { ANSWER_MS, CODE_CHANGES_PER_DAY, VISIT_MS } from '@stray/protocol'
import type { Clock } from './limits.js'

export interface RelayConfig {
  host: string
  port: number
  dataDir: string | null
  maxMessageBytes: number
  maxConnsPerIp: number
  msgPerSec: number
  visitsPerMin: number
  lookupsPerMin: number
  lookupLockMs: number
  friendRequestsPerDay: number
  codeChangesPerDay: number
  newIdentitiesPerHour: number
  authFailsPerMin: number
  authLockMs: number
  maxMessPerVisit: number
  visitMs: number
  answerMs: number
  answerGraceMs: number
  helloTimeoutMs: number
  /** a connection that sends no frame for this long is closed (clients ping every 60 s) */
  idleTimeoutMs: number
  /** a connection with more than this queued to send is a slow reader and is closed */
  maxBufferedBytes: number
  /** HTTP request header limit */
  maxHeaderBytes: number
  /** how often dead and idle connections are looked for */
  sweepMs: number
  /** allow a host that is not loopback although the relay has no TLS (--i-know-there-is-no-tls) */
  allowNonLoopback: boolean
  logMaxBytes: number
  logKeep: number
  logToConsole: boolean
  clock: Clock
  /** injectable randomness for ids and codes */
  rand: (maxExclusive: number) => number
}

export function defaultConfig(over: Partial<RelayConfig> = {}): RelayConfig {
  return {
    host: '127.0.0.1',
    port: 8787,
    dataDir: 'data',
    maxMessageBytes: 2048,
    maxConnsPerIp: 10,
    msgPerSec: 20,
    visitsPerMin: 5,
    lookupsPerMin: 10,
    lookupLockMs: 5 * 60_000,
    friendRequestsPerDay: 20,
    codeChangesPerDay: CODE_CHANGES_PER_DAY,
    newIdentitiesPerHour: 30,
    authFailsPerMin: 10,
    authLockMs: 60_000,
    maxMessPerVisit: 30,
    visitMs: VISIT_MS,
    answerMs: ANSWER_MS,
    answerGraceMs: 2000,
    helloTimeoutMs: 10_000,
    idleTimeoutMs: 5 * 60_000,
    maxBufferedBytes: 256 * 1024,
    maxHeaderBytes: 8 * 1024,
    sweepMs: 30_000,
    allowNonLoopback: false,
    logMaxBytes: 1_000_000,
    logKeep: 3,
    logToConsole: false,
    clock: () => Date.now(),
    rand: (n) => randomInt(n),
    ...over
  }
}
