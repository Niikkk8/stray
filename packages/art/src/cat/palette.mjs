import { RAMPS } from '../sprites/palette.mjs'

// Colour keys are "<ramp>:<tone>". Tone 0 is the selective outline (the darkest step of that colour,
// never black), 1 deep shadow, 2 shadow, 3 base, 4 light, 5 highlight, r rim light (coat only).
// Coat ramps change per coat; the other ramps are fixed.

const ramp = (name, list) => Object.fromEntries(list.map((h, i) => [`${name}:${i}`, h]))

export const COATS = {
  ginger: {
    name: 'Ginger tabby',
    tabby: true,
    white: true,
    coat: ['#5E2A1E', '#93452A', '#C2652F', '#E18942', '#F6AC63', '#FFD69E'],
    rim: '#E5935C',
    stripe: ['#5E2A1E', '#7C3420', '#A04B27', '#BC5F2C', '#D57A3C', '#E99A56'],
    light: ['#7E5A3E', '#B8946E', '#DDBE98', '#F4DFC0', '#FFF3E0', '#FFFCF4'],
    lid: '#F4DFC0'
  },
  black: {
    name: 'Black',
    tabby: false,
    white: false,
    coat: ['#0F0D19', '#1B1A2A', '#262539', '#34334B', '#4A4965', '#6A6987'],
    rim: '#7E8CAB',
    stripe: null,
    light: null,
    lid: '#5F6182'
  },
  cream: {
    name: 'Cream',
    tabby: true,
    white: true,
    coat: ['#7A5636', '#B08555', '#D6AC78', '#EECD9D', '#FBE5C3', '#FFF6E6'],
    rim: '#E8C795',
    stripe: ['#7A5636', '#A07448', '#C4975F', '#DDB680', '#EDCB98', '#F7DDB4'],
    light: ['#86664C', '#BFA383', '#E3CDB0', '#F8ECDA', '#FFF8EE', '#FFFFFF'],
    lid: '#F8ECDA'
  },
  grey: {
    mitts: true,
    name: 'Grey tabby',
    tabby: true,
    white: true,
    coat: ['#2A2E3F', '#4C5368', '#6D768A', '#929BAE', '#B7C0CF', '#E0E6EF'],
    rim: '#A3AFC6',
    stripe: ['#2A2E3F', '#373D50', '#474E63', '#575F75', '#6C758B', '#848EA3'],
    light: ['#5D6375', '#A0A6B6', '#C8CDD9', '#E5E8EF', '#F6F7FA', '#FFFFFF'],
    lid: '#E5E8EF'
  },
  cocoa: {
    mitts: true,
    name: 'Cocoa',
    tabby: false,
    white: true,
    coat: ['#2D1912', '#533327', '#714735', '#916246', '#B1825E', '#D1A57E'],
    rim: '#9A6E54',
    stripe: null,
    light: ['#5A3D2C', '#977860', '#C2A285', '#DFC5AB', '#F0DDCA', '#FBF0E4'],
    lid: '#DFC5AB'
  },
  lilac: {
    mitts: true,
    name: 'Lilac',
    tabby: false,
    white: true,
    coat: ['#433560', '#705D93', '#9181B4', '#B2A2D0', '#D1C4E6', '#EFE7F7'],
    rim: '#B9ACDB',
    stripe: null,
    light: ['#655781', '#A799C2', '#CBC0DF', '#E8E1F3', '#F7F4FB', '#FFFFFF'],
    lid: '#E8E1F3'
  }
}
export const COAT_KEYS = Object.keys(COATS)

export const FIXED = {
  ...ramp('pink', ['#6E2F45', '#A84E6B', '#CF6E86', '#EE93A5', '#FAB3BF', '#FFD4DB']),
  ...ramp('iris', ['#1C3F24', '#2E6B39', '#4F9B3F', '#86C64B', '#CDEA7B']),
  'eye:k': '#130F1A',
  'eye:h': '#FFFFFF',
  'whisker:1': '#F7F1E6',
  'mouth:0': '#3A1626',
  'fang:1': '#FFFFFF',
  // the stolen sock: the same cream and red as the sock item, so it keeps its colours when carried
  ...ramp('sock', [...RAMPS.c, '#FFFFFF']),
  ...ramp('knit', [...RAMPS.r, '#FFC1A8']),
  ...ramp('cuff', ['#6E7290', '#A9ADC4', '#C9CCDD', '#E6E8F1', '#F7F8FC', '#FFFFFF']),
  // accessories
  ...ramp('red', ['#5C1622', '#8E2230', '#B5302F', '#DC463D', '#F2715A', '#FFA58A']),
  ...ramp('teal', ['#123F45', '#1D5E62', '#26807D', '#33A39A', '#5BC6B6', '#9CE5D4']),
  ...ramp('rose', ['#5E1E44', '#8E2E62', '#BA3F80', '#E05C9F', '#F287BD', '#FFBADA']),
  ...ramp('gold', ['#5E3A10', '#8E5E18', '#BE8A1E', '#E6B42C', '#F8D54E', '#FFF09A']),
  ...ramp('jewel', ['#123A66', '#1D5A93', '#2A7BC0', '#47A2E4', '#86CBF5', '#D2F0FF']),
  ...ramp('frame', ['#120E18', '#1E1826', '#2B2433', '#3B3346', '#564C63', '#7A6F88']),
  'lens:1': '#D9EEF7',
  'lens:2': '#FFFFFF',
  'smear:1': '#FFFFFF',
  'smear:2': '#E7E9F2'
}

export function palette(coat) {
  const c = COATS[coat],
    out = { ...FIXED }
  c.coat.forEach((h, i) => {
    out[`coat:${i}`] = h
  })
  out['coat:r'] = c.rim
  ;(c.stripe ?? c.coat).forEach((h, i) => {
    out[`stripe:${i}`] = h
  })
  ;(c.light ?? c.coat).forEach((h, i) => {
    out[`light:${i}`] = h
  })
  ;(c.mitts ? c.light : c.coat).forEach((h, i) => {
    out[`paw:${i}`] = h
  })
  out['lid:1'] = c.lid
  return out
}
