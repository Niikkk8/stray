# @stray/art

All the pixel art for Stray, generated from code: the cat in six coats, six accessories, the items
it steals, effects, UI and a small scene kit. Zero dependencies (Node built-ins and `zlib`), so it
needs no install. The PNGs are build output and are not committed.

![The six coats sitting and the ginger walk cycle](../../docs/media/cats.png)

## Commands

```
npm run build      # writes dist/cat and dist/fx (about 30 s)
npm test           # builds into a temp folder and checks every file
npm run preview    # builds, then writes preview/ (contact sheet, scene, hero strip, index.html)
```

Run from the repository root with `-w @stray/art`, or use `npm run preview:art`. `dist/` and `preview/`
are git-ignored. The desktop app copies `dist/` into its own `assets/` through
`packages/app/scripts/sync-art.mjs`, which builds the art first when `dist/` is missing.

## Layout

```
src/
  engine/        shapes.mjs (signed-distance shapes), render.mjs (shading and outlines),
                 sticker.mjs (white edge and drop shadow), image.mjs, png.mjs, grid.mjs
  cat/           anatomy.mjs (rig: head, legs, tail, face grids), poses.mjs, animations.mjs,
                 palette.mjs (coats and fixed colours), build.mjs
  accessories/   index.mjs, one entry per accessory
  items/         items.mjs, text grids for the stolen items
  effects/       effects.mjs
  ui/            ui.mjs
  scene/         scene.mjs, house.mjs (the friends list, painted with rectangles instead of grids)
  sprites/       palette.mjs (ramps and grid parser), place.mjs, build.mjs
  build.mjs      builds everything
  preview.mjs    contact sheet and HTML preview
test/art.test.mjs
```

## How the cat is drawn

Body parts are shapes placed by a rig, so legs are posed with two-bone IK. The renderer shades each
pixel from a light at the top left (a six-tone ramp per coat), adds tabby stripes, cast shadows,
a selective outline in a darker tone of the local colour and a rim light. Faces, toe beans and claws are
hand-drawn text grids. A frame is rendered once per direction and then coloured once per coat. Left-facing
frames are not mirrored images: the model is mirrored and shaded again, so the light stays top left.
Items, effects, UI and scene sprites are text grids, one character per pixel, coloured by ramps.

## Output

`dist/cat/manifest.json` describes the cat:

| Field                               | Meaning                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| `frameSize`, `scales`, `directions` | `[96, 96]`, `[1, 3]`, `["right", "left"]`                                                        |
| `coats`                             | per coat: `name` and every `colours` entry its strips may use                                    |
| `accessories`                       | accessory ids                                                                                    |
| `animations.<name>`                 | `fps`, `loop`, `frameCount`, `strips` and `overlays` path templates, `frames[]`                  |
| `frames[].x, y, w, h`               | the cell inside the strip                                                                        |
| `frames[].anchors`                  | `head`, `neck`, `ground` (and `mouth` on `carry`), per direction, in 1x pixels from the top left |
| `sticker`                           | colour of the white edge and of the shadow                                                       |
| `files`                             | every PNG with its size, scale and kind                                                          |

Files: `<coat>/<anim>-<right|left>[@3x].png` are horizontal strips with one 96 px cell per frame.
`overlays/<accessory>/<anim>-<dir>[@3x].png` line up cell for cell with the strips and are drawn on top.
An accessory never changes a cat pixel, so one overlay fits every coat (the build checks this).
Animations: idle 6 frames, walk 8, carry 8, shoo 3, swipe 4, stare 2, sleep 3, plop 3.

`dist/fx/manifest.json` lists every other sprite as `{ name, group, file, file3x, width, height }`
plus optional `nineSlice` `[top, right, bottom, left]`, `hotspot`, `tile`, `standY`, `frame`/`frames`.
Groups are `items` (32 px stickers, plus two mug steam frames), `carried` (16 px, drawn in the mouth),
`effects`, `ui`, `scene` and `house`. `animations` names the multi-frame effects (`paw`, `dust`, `sparkle`, `mug-steam`).
Every sprite also has an `@3x` file, a nearest-neighbour copy of the 1x file.

## Adding a coat, an accessory or an item

After the art change, update the roster in the first test (and the item list in the sprite test for an item). Add the id to `packages/protocol/src/whitelists.ts` and to the matching list in `packages/protocol/supabase/migrations/001_friends.sql` so the app and the relay accept it. For a coat or an accessory also add a label in `COAT_NAMES` or `ACC_NAMES` in `packages/app/src/renderer/customise.ts`. A coat also needs its tones in `COAT_TONES` in `packages/app/src/renderer/head.ts`, for the switches. `npm test` at the repository root fails if the lists and the drawn sprites disagree.

**Add a coat.** Append to `COATS` in `src/cat/palette.mjs`:

```js
COATS.sand = {
  name: 'Sand',
  tabby: false,
  white: true,
  coat: [/* six hex colours, darkest to lightest */],
  rim: '#D8C08C',
  stripe: null,
  light: [/* six colours for the white fur */],
  lid: '#E6DCC8'
}
```

`tabby: true` needs a `stripe` ramp. `mitts: true` gives white paws. Eyes, nose and accessories are fixed.

**Add an accessory.** Add an entry to `ACCESSORIES` in `src/accessories/index.mjs` with a `front` builder (the
sitting poses) and a `side` builder (everything else). Each returns `{ parts, details? }` and receives the head
centre, so offsets follow the head. `behind: true` places a part between body and head; colours come from the
ramps in `FIXED` (`red`, `teal`, `rose`, `gold`, `jewel`, `frame`).

```js
pin: {
  front: (x, y, fr) => { const p = P(fr, x, y), r = S(fr);
    return { parts: [{ s: circle(...p(9, -13), r(2.4)), mat: 'gold', round: 2.2, shine: true, part: 'pin' }] }; },
  side: (x, y, fr) => { const p = P(fr, x, y), r = S(fr);
    return { parts: [{ s: circle(...p(-2, -10), r(2.4)), mat: 'gold', round: 2.2, shine: true, part: 'pin' }] }; },
},
```

**Add an item.** Add an entry to `ITEMS` in `src/items/items.mjs`: `ramps` (up to five names from `RAMPS`) plus a
`big` grid (at most 29 x 29 so the edge and shadow fit in 32 px) and a `small` grid (at most 16 x 16) for the carried
version. In a grid, `0`-`4` are the first ramp from darkest to lightest, `a`-`e` the second, `K` is ink, `W` white
and `.` empty. The build emits `item-<id>.png` and `item-<id>-carry.png`.

```js
cheese: { ramps: ['y'], big: `...grid...`, small: `...grid...` },
```

## Licence

MIT, see the LICENSE file at the repository root.
