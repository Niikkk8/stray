// Preload for the settings page. Same rules as preloadOverlay.ts: a fixed set of typed functions,
// arguments checked here and again in the main process.
import { contextBridge, ipcRenderer } from 'electron'
import { CH } from './ipc/channels'
import {
  parseCodeArg,
  parseKeyArg,
  parseNickname,
  parsePrefs,
  parseReport,
  parseSignArg,
  parseReset,
  parseRespond,
  parseSettingsPatch
} from './ipc/validate'
import type { SettingsApi } from './shared'

function on<T>(channel: string, fn: (d: T) => void): void {
  if (typeof fn !== 'function') throw new TypeError('callback must be a function')
  ipcRenderer.on(channel, (_e, data: T) => fn(data))
}
function need<T>(v: T | null, what: string): T {
  if (v === null) throw new TypeError(`${what}: invalid argument`)
  return v
}
const code = (v: unknown): string => need(parseCodeArg(v), 'friend code')

const api: SettingsApi = {
  get: () => ipcRenderer.invoke(CH.settingsGet),
  set: (patch) => ipcRenderer.invoke(CH.settingsSet, need(parseSettingsPatch(patch), 'settings')),
  changeCode: () => ipcRenderer.invoke(CH.codeChange),
  addFriend: (c) => {
    // what the person typed goes to main as typed (bounded); main normalises it
    if (typeof c !== 'string' || c.length > 40) throw new TypeError('friend code: string up to 40 characters expected')
    return ipcRenderer.invoke(CH.friendsAdd, c)
  },
  removeFriend: (c) => ipcRenderer.invoke(CH.friendsRemove, code(c)),
  visit: (c) => ipcRenderer.invoke(CH.friendsVisit, code(c)),
  sign: (c, sign) => ipcRenderer.invoke(CH.friendsSign, need(parseSignArg({ code: c, sign }), 'sign')),
  message: (c) => ipcRenderer.invoke(CH.settingsMessage, code(c)),
  key: () => ipcRenderer.invoke(CH.keyGet),
  saveKey: () => ipcRenderer.invoke(CH.keySave),
  newKey: () => ipcRenderer.invoke(CH.keyNew),
  restore: (k) => ipcRenderer.invoke(CH.keyRestore, need(parseKeyArg(k), 'recovery key')),
  bringBack: () => ipcRenderer.invoke(CH.catBringBack),
  startNew: () => ipcRenderer.invoke(CH.catStartNew),
  respond: (id, action) => ipcRenderer.invoke(CH.relayRespond, need(parseRespond({ id, action }), 'respond')),
  retryRelay: () => ipcRenderer.invoke(CH.relayRetry),
  allowVisits: (c, allow) =>
    ipcRenderer.invoke(CH.friendsAllowVisits, need(parsePrefs({ code: c, allowVisits: allow }), 'prefs')),
  nickname: (c, name) => ipcRenderer.invoke(CH.friendsNickname, need(parseNickname({ code: c, name }), 'nickname')),
  block: (c) => ipcRenderer.invoke(CH.friendsBlock, code(c)),
  unblock: (c) => ipcRenderer.invoke(CH.friendsUnblock, code(c)),
  report: (c, reason) => ipcRenderer.invoke(CH.friendsReport, need(parseReport({ code: c, reason }), 'report')),
  replayIntro: () => ipcRenderer.invoke(CH.settingsReplayIntro),
  openDataFolder: () => ipcRenderer.invoke(CH.settingsOpenData),
  openLogFile: () => ipcRenderer.invoke(CH.settingsOpenLog),
  reset: (what, confirmed) => ipcRenderer.invoke(CH.settingsReset, need(parseReset({ what, confirmed }), 'reset')),
  restartToUpdate: () => ipcRenderer.invoke(CH.settingsRestart),
  onUpdate: (fn) => on(CH.settingsUpdate, fn),
  onSettings: (fn) => on(CH.settingsChanged, fn),
  onRelay: (fn) => on(CH.settingsRelay, fn),
  onNotice: (fn) => on(CH.settingsNotice, fn)
}
contextBridge.exposeInMainWorld('stray', api)
