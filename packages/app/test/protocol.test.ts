// The id lists, message validation, host rules and friend codes live in packages/protocol and are
// tested there. This file only checks what needs the app's art: the lists match the drawn sprites.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ACCESSORIES, COATS, ITEMS } from '@stray/protocol'
import { parseCatManifest, parseFxManifest, itemSprite } from '../src/core/manifest'

test('the protocol id lists match the synced art', () => {
  const cat = parseCatManifest(JSON.parse(readFileSync('assets/cat/manifest.json', 'utf8')))
  assert.deepEqual([...COATS].sort(), Object.keys(cat.coats).sort())
  assert.deepEqual(ACCESSORIES.filter((a) => a !== 'none').sort(), [...cat.accessories].sort())
  const fx = parseFxManifest(JSON.parse(readFileSync('assets/fx/manifest.json', 'utf8')))
  for (const it of ITEMS) {
    assert.ok(itemSprite(fx, it), `item sprite ${it}`)
    assert.ok(itemSprite(fx, it, true), `carried sprite ${it}`)
  }
})
