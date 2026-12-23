import { WORDS } from './words.js'

/**
 * A friend code is two words from the curated list in words.ts and two digits, lower case,
 * hyphen separated: otter-comet-42.
 *
 * Entropy: 1024 words x 1024 words x 100 numbers = 104,857,600 codes, about 1e8 or 26.7 bits.
 * That is small on purpose: a code is read aloud and typed by a person, and it is not a
 * credential. All it does is let someone ask to be your friend. The defence against guessing
 * is rate limiting (a lockout after a few wrong codes, on both servers) and that a request
 * needs your accept. A code gives no access to visits, messages or any data.
 */
const CODE_WORD_COUNT = WORDS.length
export const CODE_COUNT = CODE_WORD_COUNT * CODE_WORD_COUNT * 100

/** How often a cat may get a new code. Counted by the server; the SQL (003_change_code.sql) has the same number. */
export const CODE_CHANGES_PER_DAY = 3
/** Wrong codes in an hour before the hosted service stops looking any up. The relay counts by the minute. */
export const WRONG_CODES_PER_HOUR = 10

/** What came of asking for a new friend code. */
export type CodeChange = 'ok' | 'limit' | 'offline' | 'unavailable'

const WORD_SET: ReadonlySet<string> = new Set(WORDS)
const SHAPE = /^([a-z]{3,7})-([a-z]{3,7})-(\d{2})$/
/** Longest input normalizeCode looks at; anything longer cannot be a code. */
const MAX_INPUT = 40

export function isValidCode(code: string): boolean {
  const m = SHAPE.exec(code)
  return m !== null && WORD_SET.has(m[1]!) && WORD_SET.has(m[2]!)
}

/**
 * Makes a code. `rand(n)` must return a uniform integer in [0, n): crypto.randomInt does, and
 * is the real caller's choice. This function takes no remainder of its own, so it adds no
 * modulo bias: each word is rand(1024) and the number is rand(100). The caller passes the
 * source so this file has no node imports and also bundles for the renderer.
 */
export function generateCode(rand: (maxExclusive: number) => number): string {
  const word = (): string => WORDS[rand(WORDS.length)]!
  const first = word()
  const second = word()
  return `${first}-${second}-${String(rand(100)).padStart(2, '0')}`
}

/**
 * What a person typed -> the canonical code, or null if it cannot be one. Case does not
 * matter, spaces, underscores and hyphens all separate (runs of them count once), the ends
 * are trimmed, and the digits may follow the second word directly ("otter comet42").
 */
export function normalizeCode(input: string): string | null {
  if (typeof input !== 'string' || input.length > MAX_INPUT) return null
  const t = input
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
  const m = /^([a-z]+)-([a-z]+)-?(\d{2})$/.exec(t)
  if (!m) return null
  const code = `${m[1]}-${m[2]}-${m[3]}`
  return isValidCode(code) ? code : null
}

/** The first word of a code, capitalised: a stand-in name for a friend we only know by code. */
export function codeLabel(code: string): string {
  const w = code.split('-')[0] ?? code
  return w.charAt(0).toUpperCase() + w.slice(1)
}
