import {
  ACCESSORIES,
  COATS,
  EYES,
  PATTERNS,
  isOneOf,
  type AccessoryId,
  type CoatId,
  type EyesId,
  type PatternId
} from './whitelists.js'

export interface Appearance {
  coat: CoatId
  pattern: PatternId
  eyes: EyesId
  accessory: AccessoryId
}

export const DEFAULT_APPEARANCE: Appearance = {
  coat: 'ginger',
  pattern: 'tabby',
  eyes: 'green',
  accessory: 'none'
}

/** Exactly four keys, each a whitelisted id. Anything else (extra keys, free text) is null. */
export function parseAppearance(v: unknown): Appearance | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (Object.keys(o).length !== 4) return null
  if (!isOneOf(COATS, o.coat) || !isOneOf(PATTERNS, o.pattern)) return null
  if (!isOneOf(EYES, o.eyes) || !isOneOf(ACCESSORIES, o.accessory)) return null
  return { coat: o.coat, pattern: o.pattern, eyes: o.eyes, accessory: o.accessory }
}

/** The cat name is the only free text: 1 to 24 characters, no control characters. */
export function parseCatName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (t.length < 1 || t.length > 24 || /[\u0000-\u001f\u007f]/.test(t)) return null
  return t
}
