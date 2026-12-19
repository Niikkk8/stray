// Preload for the overlay page: the only things that page may do. Runs sandboxed, with context
// isolation: the page sees window.stray and nothing of ipcRenderer. Every function checks its
// arguments before sending; the main process checks them again (src/ipc/validate.ts).
import { contextBridge, ipcRenderer } from 'electron'
import { CH } from './ipc/channels'
import { parseHit, parseWorldEvent } from './ipc/validate'
import type { OverlayApi } from './shared'

function on<T>(channel: string, fn: (d: T) => void): void {
  if (typeof fn !== 'function') throw new TypeError('callback must be a function')
  ipcRenderer.on(channel, (_e, data: T) => fn(data))
}

const api: OverlayApi = {
  ready: () => ipcRenderer.send(CH.overlayReady),
  hit: (over) => {
    const v = parseHit(over)
    if (v === null) throw new TypeError('hit: boolean expected')
    ipcRenderer.send(CH.overlayHit, v)
  },
  event: (ev) => {
    const v = parseWorldEvent(ev)
    if (!v) throw new TypeError('event: not a world event')
    ipcRenderer.send(CH.overlayEvent, v)
  },
  onInit: (fn) => on(CH.overlayInit, fn),
  onCursor: (fn) => on(CH.overlayCursor, fn),
  onCommand: (fn) => on(CH.overlayCmd, fn),
  onSettings: (fn) => on(CH.overlaySettings, fn),
  onPaused: (fn) => on(CH.overlayPaused, fn),
  onDev: (fn) => on(CH.overlayDev, fn),
  menu: () => ipcRenderer.send(CH.overlayMenu)
}
contextBridge.exposeInMainWorld('stray', api)
