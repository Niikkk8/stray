// Builds every sprite into packages/art/dist: dist/cat and dist/fx. Node built-ins only.
//   node src/build.mjs
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCat } from './cat/build.mjs'
import { buildSprites, writeSprites } from './sprites/build.mjs'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')

const cat = buildCat(join(DIST, 'cat'))
const fx = writeSprites(buildSprites(), join(DIST, 'fx'))
console.log(`cat: ${cat.files.length} PNG files, fx: ${fx.counts.total} sprites`)
