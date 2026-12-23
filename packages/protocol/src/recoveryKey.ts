// The recovery key: the one secret that brings a cat, its friend code and its friends back after a
// lost sign-in or on another computer. Unlike a friend code it is a credential, so it is long
// (28 characters of 5 bits, 140 bits) and the server only ever stores its SHA-256.

// Crockford base32: no i, l, o or u, so nothing is misread
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const LENGTH = 28
const SHAPE = /^[0-9a-hjkmnp-tv-z]{28}$/

/** `bytes(n)` must return n random bytes from a secure source. 256 is a multiple of 32: no bias. */
export function generateRecoveryKey(bytes: (n: number) => Uint8Array): string {
  return [...bytes(LENGTH)].map((b) => ALPHABET[b % 32]).join('')
}

/** What a person pasted or typed -> the 28 characters, or null. Case, spaces and dashes do not matter. */
export function normalizeRecoveryKey(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 100) return null
  const t = input
    .toLowerCase()
    .replace(/[\s-]+/g, '')
    .replace(/o/g, '0')
    .replace(/[il]/g, '1')
  return SHAPE.test(t) ? t : null
}

/** Seven groups of four, for reading and writing down. */
export function formatRecoveryKey(key: string): string {
  return key.replace(/(.{4})(?=.)/g, '$1-')
}
