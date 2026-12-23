// A friend can change their friend code, and this computer files everything about them under it: messages,
// blocks, whether they may visit. So it remembers which code belongs to which friend and, when a list comes in
// with a new one, moves all of it along. Otherwise a new code would be a way around "Stop their visits" and
// around a block made while offline. Pure.
import { isValidCode } from '@stray/protocol'

/** old code -> new code */
export type CodeMoves = ReadonlyMap<string, string>

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const HOSTED = 's'
const KEY = /^(s:\d{1,16}|r:\S{1,300}:[0-9a-f-]{36})$/
export const isFriendKey = (key: string): boolean => KEY.test(key)

/** Which server a list came from. Numbers and codes of one server say nothing about another one. */
export const serverOf = (kind: 'relay' | 'supabase' | 'sim', address: string): string =>
  kind === 'supabase' ? HOSTED : `r:${address}`

interface Listed {
  id: number
  uid: string
  kind: string
  code: string
}

/**
 * What stays the same when a friend changes their code. On the hosted service the friendship's number: a user id
 * changes when a cat moves with its recovery key. On a relay the user id: its numbers start again when its data
 * is wiped.
 */
const friendKey = (server: string, f: Listed): string => `${server}:${server === HOSTED ? f.id : f.uid}`

/**
 * `known` is what was remembered; returned unchanged (the same object) when there is nothing new. A relay can be
 * run by anybody, so what it lists is checked, and it never moves anything of a friend from another server.
 */
export function followCodes(
  known: Record<string, string>,
  server: string,
  list: readonly Listed[]
): { known: Record<string, string>; moves: CodeMoves } {
  const elsewhere = new Set(
    Object.entries(known)
      .filter(([key]) => !key.startsWith(`${server}:`))
      .map(([, code]) => code)
  )
  const moves = new Map<string, string>()
  const next = { ...known }
  let news = false
  for (const f of list) {
    // strangers who ask are not remembered: enough of them would push a friend out
    if ((f.kind !== 'friend' && f.kind !== 'blocked') || !isValidCode(f.code)) continue
    if (server !== HOSTED && !UUID.test(f.uid)) continue
    const key = friendKey(server, f)
    const old = known[key]
    if (old === f.code) continue
    if (old !== undefined && !elsewhere.has(old) && !elsewhere.has(f.code)) moves.set(old, f.code)
    next[key] = f.code
    news = true
  }
  return { known: news ? next : known, moves }
}

/** Every code a friend had since the start, to the one they have now: pages and signs can still hold an old one. */
export function noteMoves(now: Map<string, string>, moves: CodeMoves): void {
  for (const [old, code] of now) now.set(old, moves.get(code) ?? code)
  for (const [old, code] of moves) now.set(old, code)
  for (const code of moves.values()) now.delete(code)
}
