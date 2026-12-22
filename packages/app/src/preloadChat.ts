// Preload for the messages window. Same rules as the other preloads: a fixed set of typed
// functions, arguments checked here and again in the main process.
import { contextBridge, ipcRenderer } from 'electron'
import { CH } from './ipc/channels'
import { parseChatRetry, parseChatSend, parseCodeArg, parseReport } from './ipc/validate'
import type { ChatApi, ChatView } from './shared'

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new TypeError(`${what}: invalid argument`)
  return v
}
const code = (v: unknown): string => need(parseCodeArg(v), 'friend code')

const api: ChatApi = {
  get: () => ipcRenderer.invoke(CH.chatGet),
  open: (c) => ipcRenderer.invoke(CH.chatOpen, code(c)),
  send: (c, text, about) => ipcRenderer.invoke(CH.chatSend, need(parseChatSend({ code: c, text, about }), 'message')),
  retry: (c, key) => ipcRenderer.invoke(CH.chatRetry, need(parseChatRetry({ code: c, key }), 'message')),
  clear: (c) => ipcRenderer.invoke(CH.chatClear, code(c)),
  block: (c) => ipcRenderer.invoke(CH.chatBlock, code(c)),
  report: (c, reason) => ipcRenderer.invoke(CH.chatReport, need(parseReport({ code: c, reason }), 'report')),
  turnOn: () => ipcRenderer.invoke(CH.chatTurnOn),
  onView: (fn) => {
    if (typeof fn !== 'function') throw new TypeError('callback must be a function')
    ipcRenderer.on(CH.chatChanged, (_e, v: ChatView) => fn(v))
  }
}
contextBridge.exposeInMainWorld('stray', api)
