// The security policy as plain data and pure functions, so tests can pin it. The code that
// applies it to Electron objects is in security.ts and windowOptions.ts.

import { join } from 'node:path'
import type { BrowserWindowConstructorOptions, Rectangle, WebPreferences } from 'electron'

// ---------- Content-Security-Policy ----------
// Everything the pages load comes from the app's own app://stray origin. No inline script, no
// eval, no inline style attributes, no remote origin. connect-src 'self' is the pages' fetch of
// the sprite manifests (JSON files from the app folder); the pages never open a network
// connection: the relay WebSocket lives in the main process.
const DIRECTIVES = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "worker-src 'none'"
] as const
/** The same policy in the <meta> tag of both pages. (frame-ancestors is not allowed in a meta tag.) */
export const CSP_META = DIRECTIVES.join('; ')
/** Sent as a header on every app:// response. */
export const CSP_HEADER = `${CSP_META}; frame-ancestors 'none'`

/**
 * The one permission the app's own pages get: putting plain text on the clipboard (the friend code
 * and invite link buttons). It cannot read the clipboard. Everything else stays refused.
 */
export function allowedPermission(permission: string): boolean {
  return permission === 'clipboard-sanitized-write'
}

// ---------- which page may do what ----------
const APP_ORIGIN = 'app://stray'
export type Page = 'overlay' | 'settings' | 'intro' | 'invite' | 'chat'
const PAGE_PATH: Record<Page, string> = {
  overlay: '/static/overlay.html',
  settings: '/static/settings.html',
  intro: '/static/intro.html',
  invite: '/static/invite.html',
  chat: '/static/chat.html'
}
export const PAGE_URL: Record<Page, string> = {
  overlay: APP_ORIGIN + PAGE_PATH.overlay,
  settings: APP_ORIGIN + PAGE_PATH.settings,
  intro: APP_ORIGIN + PAGE_PATH.intro,
  invite: APP_ORIGIN + PAGE_PATH.invite,
  chat: APP_ORIGIN + PAGE_PATH.chat
}

/** Is this exactly the given page of this app (no other host, scheme, query or fragment trick)? */
export function isPageUrl(url: unknown, page: Page): boolean {
  if (typeof url !== 'string') return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  return (
    u.protocol === 'app:' &&
    u.host === 'stray' &&
    u.username === '' &&
    u.password === '' &&
    u.pathname === PAGE_PATH[page]
  )
}

/** Folders the app:// scheme may serve, relative to the app root. */
const SERVED_DIRS = ['static', 'dist', 'assets'] as const

/**
 * Where an app:// URL points inside the app folder, or null if it must be refused: another host,
 * a path that escapes the root, or a folder that is not served.
 */
export function resolveAppPath(
  url: string,
  root: string,
  sep: string,
  normalize: (p: string) => string
): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'app:' || u.host !== 'stray') return null
  let rel: string
  try {
    rel = decodeURIComponent(u.pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  if (rel.includes('\0')) return null
  const full = normalize(join(root, rel))
  return SERVED_DIRS.some((d) => full.startsWith(join(root, d) + sep)) ? full : null
}

/**
 * Requests that may leave the session: the pages' own app:// origin, and the file:// reads the
 * app:// handler itself makes for files inside the app folder (`rootFileUrl`, with a trailing
 * slash; resolveAppPath has already confined those). DevTools only when not packaged.
 */
export function requestAllowed(url: string, packaged: boolean, rootFileUrl: string): boolean {
  if (url.startsWith('app://stray/')) return true
  if (url.startsWith(rootFileUrl) && !url.slice(rootFileUrl.length).split('/').includes('..')) return true
  if (!packaged && (url.startsWith('devtools://') || url.startsWith('chrome-extension://'))) return true
  return false
}

// ---------- window options (one pure function per window type) ----------
interface WindowContext {
  /** absolute path of the built preload script for this window */
  preload: string
  packaged: boolean
  title: string
  /** Windows is in dark mode: paint the window ground dark before the page loads */
  dark?: boolean
}

/** The window ground behind each page, the same colours as --ground in settings.css. */
export function windowGround(dark = false): string {
  return dark ? '#211A2E' : '#FFF4DC'
}

/** Used by every window. A test pins each field; a regression flips it. */
export function secureWebPreferences(preload: string, packaged: boolean): WebPreferences {
  return {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    plugins: false,
    experimentalFeatures: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    spellcheck: false,
    // devtools only in a dev run: a packaged app has no way to open them
    devTools: !packaged
  }
}

export function overlayWindowOptions(bounds: Rectangle, ctx: WindowContext): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    transparent: true,
    frame: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    thickFrame: false,
    type: 'toolbar',
    title: ctx.title,
    backgroundColor: '#00000000',
    webPreferences: { ...secureWebPreferences(ctx.preload, ctx.packaged), backgroundThrottling: false }
  }
}

export function settingsWindowOptions(
  ctx: WindowContext & { icon: BrowserWindowConstructorOptions['icon']; room?: number }
): BrowserWindowConstructorOptions {
  return {
    width: 600,
    // `room` = what the screen has for a window and its title bar: a laptop at 150 % has less than we would like
    height: Math.max(560, Math.min(680, (ctx.room ?? 800) - 40)),
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    title: ctx.title,
    show: false,
    backgroundColor: windowGround(ctx.dark),
    icon: ctx.icon,
    webPreferences: secureWebPreferences(ctx.preload, ctx.packaged)
  }
}

/** The first-run window, shown once and on request from About. */
export function introWindowOptions(
  ctx: WindowContext & { icon: BrowserWindowConstructorOptions['icon'] }
): BrowserWindowConstructorOptions {
  return {
    width: 600,
    height: 660,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    title: ctx.title,
    show: false,
    backgroundColor: windowGround(ctx.dark),
    icon: ctx.icon,
    webPreferences: secureWebPreferences(ctx.preload, ctx.packaged)
  }
}

/** Messages with friends. The only window that can be resized: a conversation has no fixed size. */
export function chatWindowOptions(
  ctx: WindowContext & { icon: BrowserWindowConstructorOptions['icon'] }
): BrowserWindowConstructorOptions {
  return {
    width: 380,
    height: 540,
    minWidth: 320,
    minHeight: 400,
    useContentSize: true,
    maximizable: false,
    fullscreenable: false,
    title: ctx.title,
    show: false,
    backgroundColor: windowGround(ctx.dark),
    icon: ctx.icon,
    webPreferences: secureWebPreferences(ctx.preload, ctx.packaged)
  }
}

/** The "Add <code> as a friend?" question. Small, always on top so it is not lost behind a browser. */
export function inviteWindowOptions(
  ctx: WindowContext & { icon: BrowserWindowConstructorOptions['icon'] }
): BrowserWindowConstructorOptions {
  return {
    width: 440,
    height: 300,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    title: ctx.title,
    show: false,
    backgroundColor: windowGround(ctx.dark),
    icon: ctx.icon,
    webPreferences: secureWebPreferences(ctx.preload, ctx.packaged)
  }
}
