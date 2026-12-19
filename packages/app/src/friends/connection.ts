// What the person is told about the friends connection. Pure: the raw status from the transport
// goes in, plain sentences come out. Raw error strings never reach the screen; they stay in the log.

import type { RelayStatus } from '../shared'

type ConnectionKind = 'local' | 'connected' | 'connecting' | 'reconnecting' | 'offline' | 'failed'

interface ConnectionView {
  kind: ConnectionKind
  /** one line for the status row and the tray tooltip */
  title: string
  /** a plain sentence that says what it means for the cat */
  detail: string
}

const SOLO = 'Your cat keeps doing its own thing meanwhile.'

/** The raw reason is only used to choose between two human explanations. */
export function failureText(reason: string): string {
  return /bad_token|bad_args|does not know this cat|identity/i.test(reason)
    ? 'The friends server did not accept this install. Choose Delete all my data in About to start over.'
    : 'Cannot reach the friends server. Check your internet connection and the server address.'
}

/**
 * `elapsedMs` is how long ago the status arrived, so a "reconnecting in 30 s" line can count down.
 * `source` is where friends come from: the built-in pretend friend or a relay server.
 */
export function describeConnection(source: 'simulator' | 'relay', status: RelayStatus, elapsedMs = 0): ConnectionView {
  if (source === 'simulator') {
    return {
      kind: 'local',
      title: 'Pretend friends',
      detail: 'Friends are played by your computer, so nothing goes over the internet.'
    }
  }
  switch (status.state) {
    case 'idle':
      return { kind: 'offline', title: 'Offline', detail: `Not connected to the friends server. ${SOLO}` }
    case 'connecting':
      return { kind: 'connecting', title: 'Connecting', detail: 'Reaching the friends server.' }
    case 'connected':
      return { kind: 'connected', title: 'Connected', detail: 'Friends can see when your cat is online.' }
    case 'reconnecting': {
      const left = Math.ceil((status.inMs - elapsedMs) / 1000)
      return {
        kind: 'reconnecting',
        title: left >= 1 ? `Reconnecting in ${left} s` : 'Reconnecting now',
        detail: `The connection dropped. ${SOLO}`
      }
    }
    case 'failed':
      return { kind: 'failed', title: 'Cannot connect', detail: failureText(status.reason) }
  }
}

/** The dot in front of the tray tooltip: filled when connected, a ring when not. */
export function statusDot(kind: ConnectionKind): string {
  return kind === 'connected' || kind === 'local' ? '●' : '○'
}
