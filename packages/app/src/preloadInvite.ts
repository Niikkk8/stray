// Preload for the "Add <code> as a friend?" window: read the code, give an answer.
import { contextBridge, ipcRenderer } from 'electron'
import { CH } from './ipc/channels'
import { parseInviteAnswer } from './ipc/validate'
import type { InviteApi } from './shared'

const api: InviteApi = {
  get: () => ipcRenderer.invoke(CH.inviteGet),
  answer: (add) => {
    const v = parseInviteAnswer({ add })
    if (!v) throw new TypeError('answer: boolean expected')
    return ipcRenderer.invoke(CH.inviteAnswer, v)
  }
}
contextBridge.exposeInMainWorld('stray', api)
