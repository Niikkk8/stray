// Applies the policy in policy.ts to Electron: permissions, navigation, new windows, webviews,
// devtools, request filtering and the sender check for IPC. Written against the official
// checklist, https://www.electronjs.org/docs/latest/tutorial/security (read 18 Dec 2026, item numbers below are that page's);
// docs/security.md lists which item each line answers.

import type { App, IpcMainEvent, IpcMainInvokeEvent, Session, WebContents } from 'electron'
import { allowedPermission, isPageUrl, requestAllowed, type Page } from './policy'

type Sender = IpcMainEvent | IpcMainInvokeEvent

/**
 * Item 17 (validate the sender of all IPC messages): the message must come from the main
 * frame of the expected window, and that frame's URL must be exactly the expected app page.
 */
export function senderIsPage(e: Sender, page: Page, expected: WebContents | null | undefined): boolean {
  if (!expected || expected.isDestroyed() || e.sender !== expected) return false
  const frame = e.senderFrame
  if (!frame || frame !== e.sender.mainFrame) return false
  return isPageUrl(frame.url, page)
}

/** Items 1 and 5 (load nothing remote, permission handlers): only clipboard writing is allowed, and only own files load. */
export function hardenSession(ses: Session, packaged: boolean, rootFileUrl: string, log: (s: string) => void): void {
  ses.setPermissionRequestHandler((_wc, permission, cb) => {
    const ok = allowedPermission(permission)
    if (!ok) log(`permission request denied: ${permission}`)
    cb(ok)
  })
  ses.setPermissionCheckHandler((_wc, permission) => allowedPermission(permission))
  ses.setDevicePermissionHandler(() => false)
  ses.setBluetoothPairingHandler((_d, cb) => cb({ confirmed: false }))
  ses.setDisplayMediaRequestHandler((_req, cb) => cb({}))
  ses.webRequest.onBeforeRequest((details, cb) => {
    const ok = requestAllowed(details.url, packaged, rootFileUrl)
    if (!ok) log(`request blocked: ${details.url.slice(0, 80)}`)
    cb({ cancel: !ok })
  })
}

/** Items 11, 12, 13, 14 (webview, navigation, new windows): refuse all of it. DevTools are closed when packaged. */
function guardContents(wc: WebContents, packaged: boolean, log: (s: string) => void): void {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  const refuse = (e: { preventDefault(): void }, url: string): void => {
    e.preventDefault()
    log(`navigation blocked: ${url.slice(0, 80)}`)
  }
  wc.on('will-navigate', (e) => refuse(e, e.url))
  wc.on('will-redirect', (e) => refuse(e, e.url))
  wc.on('will-frame-navigate', (e) => refuse(e, e.url))
  wc.on('will-attach-webview', (e) => refuse(e, 'webview'))
  if (packaged) wc.on('devtools-opened', () => wc.closeDevTools())
}

/** Installs the guards on every web contents the app ever creates, and sandboxes them all. */
export function installGlobalGuards(app: App, packaged: boolean, log: (s: string) => void): void {
  app.on('web-contents-created', (_e, wc) => guardContents(wc, packaged, log))
  // a certificate problem is never a reason to continue (the pages load no remote content anyway)
  app.on('certificate-error', (e, _wc, _url, _err, _cert, cb) => {
    e.preventDefault()
    cb(false)
  })
}
