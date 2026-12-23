// What to call a friend. One rule for every pop-up, menu, sign and list: the person and their cat together, so
// nobody has to remember whose cat is called what, and never the friend code. The person is the nickname you gave
// them here, or else the name they set themselves. Without either it is only the cat. Pure.
import { shownName } from '@stray/protocol'

export interface Names {
  /** the cat's name; empty when there is nothing to show */
  cat: string
  /** what the friend calls themselves; empty when they did not say */
  person: string
  /** what you call them; only on this computer */
  nick: string
}

export const NO_CAT_NAME = 'A cat'
/** A friend who left before we ever heard their name. */
export const SOMEBODY = 'A friend'
/** Longest part of a name tag; a longer one is cut there, the lists show all of it. */
const TAG_MAX = 16

/** The person, or empty. */
export const whoOf = (n: Names): string => n.nick || n.person

// brackets are ours: a cat called "Niket (Biscuit)" must not read like a person and their cat
const bare = (s: string): string => s.replace(/[()]/g, '').trim()
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
const cut = (s: string): string => ([...s].length > TAG_MAX ? [...s].slice(0, TAG_MAX - 1).join('') + '…' : s)

/** In a sentence, a menu or a title: "Niket (Biscuit)", or only "Biscuit". */
export function labelOf(n: Names): string {
  const who = bare(whoOf(n))
  const cat = bare(n.cat)
  if (!who) return cat || NO_CAT_NAME
  return cat && !same(who, cat) ? `${who} (${cat})` : who
}

/** For the cat itself, on its name tag and the signs it carries: "Niket's Biscuit", or only "Biscuit". */
export function tagOf(n: Names): string {
  const who = cut(bare(whoOf(n)))
  const cat = cut(bare(n.cat))
  if (!who) return cat || NO_CAT_NAME
  if (same(who, cat)) return cat
  return `${who}'s ${cat || 'cat'}`
}

/** What a server says about a friend, made safe to show. */
export const namesFrom = (cat: unknown, person: unknown, nick = ''): Names => ({
  cat: shownName(cat),
  person: shownName(person),
  nick
})
