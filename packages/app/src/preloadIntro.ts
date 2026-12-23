// Preload for the first-run window. Same rules as the other preloads: a fixed set of typed
// functions, arguments checked here and again in the main process.
import { contextBridge, ipcRenderer } from 'electron'
import { CH } from './ipc/channels'
import { parseKeyArg, parseSettingsPatch } from './ipc/validate'
import type { IntroApi } from './shared'

const api: IntroApi = {
  get: () => ipcRenderer.invoke(CH.introGet),
  set: (patch) => {
    const v = parseSettingsPatch(patch)
    if (!v) throw new TypeError('settings: invalid argument')
    return ipcRenderer.invoke(CH.introSet, v)
  },
  addFriend: (c) => {
    // what the person typed goes to main as typed (bounded); main normalises it
    if (typeof c !== 'string' || c.length > 40) throw new TypeError('friend code: string up to 40 characters expected')
    return ipcRenderer.invoke(CH.introAddFriend, c)
  },
  restore: (k) => {
    const v = parseKeyArg(k)
    if (!v) throw new TypeError('recovery key: invalid argument')
    return ipcRenderer.invoke(CH.introRestore, v)
  },
  done: () => ipcRenderer.invoke(CH.introDone)
}
contextBridge.exposeInMainWorld('stray', api)
