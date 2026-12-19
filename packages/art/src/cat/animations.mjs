// The animation set: which poses make up each animation, and how an accessory is added to a frame.
import { ACCESSORIES } from '../accessories/index.mjs'
import { walkFrame, sit, carryFrame, shoo, swipe, sleep, plop } from './poses.mjs'

export const ANIMS = {
  idle: {
    fps: 5,
    loop: true,
    frames: [
      sit(),
      sit({ breath: 1 }),
      sit({ breath: 1, eye: 'closed' }),
      sit({ ears: 'twitch' }),
      sit({ flick: 1 }),
      sit({ breath: 1, flick: 0.5 })
    ]
  },
  walk: { fps: 10, loop: true, frames: [0, 1, 2, 3, 4, 5, 6, 7].map((f) => walkFrame(f)) },
  carry: { fps: 10, loop: true, frames: [0, 1, 2, 3, 4, 5, 6, 7].map(carryFrame) },
  shoo: { fps: 8, loop: false, frames: [0, 1, 2].map(shoo) },
  swipe: { fps: 10, loop: false, frames: [0, 1, 2, 3].map(swipe) },
  stare: {
    fps: 2,
    loop: true,
    frames: [
      sit({ eye: 'wide', brows: true }),
      sit({ eye: 'wide', brows: true, flick: 0.6, ears: 'twitch', headDy: 1 })
    ]
  },
  sleep: { fps: 1.5, loop: true, frames: [0, 1, 2].map(sleep) },
  plop: { fps: 6, loop: false, frames: [0, 1, 2].map(plop) }
}

// The frame with an accessory added: neck wear between body and head, the rest on top.
export function withAccessory(frame, key) {
  const a = ACCESSORIES[key]
  if (!a) return frame
  const v = a[frame.head.kind]
  if (!v) return frame
  const add = v(frame.head.x, frame.head.y, frame)
  const parts = frame.parts.slice()
  const at = parts.findIndex((p) => p && (p.part === 'head' || p.part === 'farEar' || p.part === 'ear'))
  const behind = add.parts.filter((p) => p.behind).map((p) => ({ ...p, overlay: true }))
  const front = add.parts.filter((p) => !p.behind).map((p) => ({ ...p, overlay: true }))
  parts.splice(at, 0, ...behind)
  parts.push(...front)
  return { ...frame, parts, accDetails: (add.details ?? []).map((d) => ({ ...d, claim: true })) }
}
