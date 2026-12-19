// The relay token is a secret. On disk it is stored encrypted ("tokenEnc"), in memory it is the
// plain string the rest of the app already uses. The encryption itself is injected: the main
// process passes Electron safeStorage (Windows DPAPI, tied to the Windows user account), tests
// pass a fake. This file has no electron import.

export interface SecretCodec {
  /** false when the OS cannot encrypt (then the token stays plaintext and a warning is logged) */
  available(): boolean
  /** returns an opaque string, or null if it fails */
  encrypt(plain: string): string | null
  /** returns the plain string, or null if the data cannot be decrypted (other user, other machine) */
  decrypt(enc: string): string | null
}

const PREFIX = 'v1:'

/**
 * Raw settings.json content -> content the schema validator understands.
 * - { uid, tokenEnc } is decrypted into { uid, token }; if it cannot be, the identity is dropped
 *   (the app then makes a new one) and `warn` says so.
 * - { uid, token } (the old plaintext form) passes through; the next save re-writes it encrypted.
 */
export function revealSecrets(raw: unknown, codec: SecretCodec | null, warn: (s: string) => void): unknown {
  if (typeof raw !== 'object' || raw === null) return raw
  const o = raw as Record<string, unknown>
  const ri = o.relayIdentity
  if (typeof ri !== 'object' || ri === null) return raw
  const r = ri as Record<string, unknown>
  if (typeof r.tokenEnc !== 'string') return raw
  const plain = codec && r.tokenEnc.startsWith(PREFIX) ? codec.decrypt(r.tokenEnc.slice(PREFIX.length)) : null
  if (plain === null) {
    warn(
      'the stored relay token could not be decrypted (other Windows user or machine?); dropping the relay identity, a new one will be made'
    )
    return { ...o, relayIdentity: null }
  }
  return { ...o, relayIdentity: { uid: r.uid, token: plain } }
}

/** Settings object -> what is written to disk: the token encrypted when the codec can. */
export function hideSecrets<T extends { relayIdentity: { uid: string; token: string } | null }>(
  s: T,
  codec: SecretCodec | null,
  warn: (s: string) => void
): unknown {
  if (!s.relayIdentity) return s
  if (!codec || !codec.available()) {
    warn('OS encryption is not available: the relay token is stored in plaintext')
    return s
  }
  const enc = codec.encrypt(s.relayIdentity.token)
  if (enc === null) {
    warn('could not encrypt the relay token: stored in plaintext this time')
    return s
  }
  return { ...s, relayIdentity: { uid: s.relayIdentity.uid, tokenEnc: PREFIX + enc } }
}
