// The knob of every switch is your cat's own head: awake when the thing is on, asleep when it is off.
// The same rule as the friends list, where an online friend's cat is awake and an offline one sleeps.

/** 'o' outline, 'c' coat, 's' its shadow, 'm' muzzle, 'p' ear, 'e' eye, 'k' pupil, 'l' closed lid, 'n' nose */
const AWAKE = [
  '.o..........o.',
  'opo........opo',
  'oppo......oppo',
  'occcoooooocsso',
  'occccccccccsso',
  'occccccccccsso',
  'occekcccceksso',
  'occekcccceksso',
  'occccmnnmccsso',
  '.occcmmmmcsso.',
  '..oooooooooo..'
]
const ASLEEP = AWAKE.map((row, y) => (y === 6 ? 'occccccccccsso' : y === 7 ? 'occllccccllsso' : row))
export const HEAD = { w: 14, h: 11 }

/** outline, shadow, coat, muzzle, closed lid: the tones of packages/art/src/cat/palette.mjs */
const COAT_TONES: Record<string, readonly [string, string, string, string, string]> = {
  ginger: ['#5E2A1E', '#C2652F', '#E18942', '#F4DFC0', '#5E2A1E'],
  black: ['#0F0D19', '#262539', '#34334B', '#4A4965', '#9A99B8'],
  cream: ['#7A5636', '#D6AC78', '#EECD9D', '#FFF8EE', '#7A5636'],
  grey: ['#2A2E3F', '#6D768A', '#929BAE', '#F6F7FA', '#2A2E3F'],
  cocoa: ['#2D1912', '#714735', '#916246', '#F0DDCA', '#2D1912'],
  lilac: ['#433560', '#9181B4', '#B2A2D0', '#F7F4FB', '#433560']
}

export function drawHead(c: HTMLCanvasElement, coat: string, awake: boolean): void {
  const ctx = c.getContext('2d')!
  const [o, s, fill, m, l] = COAT_TONES[coat] ?? COAT_TONES['ginger']!
  const tone: Record<string, string> = { o, s, c: fill, m, l, p: '#EE93A5', n: '#CF6E86', e: '#86C64B', k: '#130F1A' }
  c.width = HEAD.w
  c.height = HEAD.h
  ;(awake ? AWAKE : ASLEEP).forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const t = tone[row[x]!]
      if (!t) continue
      ctx.fillStyle = t
      ctx.fillRect(x, y, 1, 1)
    }
  })
}
