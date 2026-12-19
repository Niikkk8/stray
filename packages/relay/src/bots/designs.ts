import type { Appearance } from '@stray/protocol'

// Ids are the drawn art (stray-app/assets). The owner's cat in the app is Biscuit, ginger, so no
// bot is called Biscuit or ginger. The first three are the ones `npm run bots` starts by default.
export const BOT_CATS: Array<{ name: string; appearance: Appearance }> = [
  { name: 'Noodle', appearance: { coat: 'black', pattern: 'tuxedo', eyes: 'amber', accessory: 'bandana' } },
  { name: 'Mochi', appearance: { coat: 'lilac', pattern: 'plain', eyes: 'blue', accessory: 'scarf' } },
  { name: 'Pepper', appearance: { coat: 'grey', pattern: 'tabby', eyes: 'yellow', accessory: 'bow' } },
  { name: 'Pickles', appearance: { coat: 'black', pattern: 'spots', eyes: 'green', accessory: 'glasses' } },
  { name: 'Waffles', appearance: { coat: 'cream', pattern: 'calico', eyes: 'copper', accessory: 'crown' } },
  { name: 'Cocoa', appearance: { coat: 'cocoa', pattern: 'plain', eyes: 'amber', accessory: 'bell' } },
  { name: 'Sprout', appearance: { coat: 'cream', pattern: 'tabby', eyes: 'green', accessory: 'none' } },
  { name: 'Bluebell', appearance: { coat: 'lilac', pattern: 'spots', eyes: 'yellow', accessory: 'bow' } }
]
