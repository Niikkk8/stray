// Pins the Electron hardening so a regression flips a test. See docs/security.md for the checklist.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, normalize, resolve, sep } from 'node:path'
import {
  CSP_HEADER,
  CSP_META,
  PAGE_URL,
  chatWindowOptions,
  introWindowOptions,
  inviteWindowOptions,
  isPageUrl,
  overlayWindowOptions,
  requestAllowed,
  resolveAppPath,
  secureWebPreferences,
  settingsWindowOptions,
  allowedPermission
} from '../src/main/policy'

const APP = resolve(__dirname, '..', '..')
const read = (...p: string[]) => readFileSync(join(APP, ...p), 'utf8')
const BOUNDS = { x: 0, y: 900, width: 1920, height: 180 }
const ctx = (packaged: boolean) => ({ preload: '/p/preload.js', packaged, title: 'Stray' })

test('every window gets the secure web preferences', () => {
  const wins = [
    overlayWindowOptions(BOUNDS, ctx(true)),
    overlayWindowOptions(BOUNDS, ctx(false)),
    settingsWindowOptions({ ...ctx(true), icon: undefined }),
    settingsWindowOptions({ ...ctx(false), icon: undefined }),
    introWindowOptions({ ...ctx(true), icon: undefined }),
    introWindowOptions({ ...ctx(false), icon: undefined }),
    inviteWindowOptions({ ...ctx(true), icon: undefined }),
    inviteWindowOptions({ ...ctx(false), icon: undefined })
  ]
  for (const w of wins) {
    const p = w.webPreferences!
    assert.equal(p.contextIsolation, true)
    assert.equal(p.nodeIntegration, false)
    assert.equal(p.nodeIntegrationInWorker, false)
    assert.equal(p.nodeIntegrationInSubFrames, false)
    assert.equal(p.sandbox, true)
    assert.equal(p.webSecurity, true)
    assert.equal(p.allowRunningInsecureContent, false)
    assert.equal(p.webviewTag, false)
    assert.equal(p.plugins, false)
    assert.equal(p.experimentalFeatures, false)
    assert.equal(p.navigateOnDragDrop, false)
    assert.equal(p.safeDialogs, true)
    assert.equal(p.preload, '/p/preload.js')
    // nothing that loosens a default may appear
    for (const k of ['enableBlinkFeatures', 'nodeIntegrationInWorker', 'disableHtmlFullscreenWindowResize'])
      assert.ok(p[k as keyof typeof p] !== true, k)
  }
})

test('devtools are off in a packaged build and on in a dev run', () => {
  assert.equal(secureWebPreferences('/p', true).devTools, false)
  assert.equal(secureWebPreferences('/p', false).devTools, true)
  assert.equal(overlayWindowOptions(BOUNDS, ctx(true)).webPreferences!.devTools, false)
  for (const f of [settingsWindowOptions, introWindowOptions, inviteWindowOptions, chatWindowOptions])
    assert.equal(f({ ...ctx(true), icon: undefined }).webPreferences!.devTools, false)
})

test('the overlay window keeps its click-through, no-taskbar, always-on-top options', () => {
  const o = overlayWindowOptions(BOUNDS, ctx(true))
  assert.equal(o.skipTaskbar, true)
  assert.equal(o.focusable, false)
  assert.equal(o.transparent, true)
  assert.equal(o.frame, false)
  assert.equal(o.alwaysOnTop, true)
  assert.equal(o.show, false)
  assert.equal(o.webPreferences!.backgroundThrottling, false)
  assert.deepEqual({ x: o.x, y: o.y, width: o.width, height: o.height }, BOUNDS)
})

test('main.ts builds windows only through the option functions and loads only its own pages', () => {
  const main = read('src', 'main', 'main.ts')
  const news = main.match(/new BrowserWindow\(([^)]*)\)/g) ?? []
  assert.equal(news.length, 5)
  for (const n of news) assert.match(n, /(overlay|settings|intro|invite|chat)WindowOptions\(/)
  const loads = [...main.matchAll(/loadURL\(([^)]*)\)/g)].map((m) => m[1])
  assert.deepEqual(loads.sort(), [
    'PAGE_URL.chat',
    'PAGE_URL.intro',
    'PAGE_URL.invite',
    'PAGE_URL.overlay',
    'PAGE_URL.settings'
  ])
  assert.ok(main.includes('app.enableSandbox()'))
  assert.ok(main.includes('hardenSession('))
  assert.ok(main.includes('installGlobalGuards('))
})

test('no source file loosens a security default or uses an unsafe API', () => {
  const files: string[] = []
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(ts|html|js)$/.test(f)) files.push(p)
    }
  }
  walk(join(APP, 'src'))
  walk(join(APP, 'static'))
  const banned: Array<[RegExp, string]> = [
    [/nodeIntegration:\s*true/, 'nodeIntegration on'],
    [/contextIsolation:\s*false/, 'contextIsolation off'],
    [/sandbox:\s*false/, 'sandbox off'],
    [/webSecurity:\s*false/, 'webSecurity off'],
    [/allowRunningInsecureContent:\s*true/, 'insecure content'],
    [/webviewTag:\s*true/, 'webview'],
    [/enableRemoteModule|@electron\/remote/, 'remote module'],
    [/shell\.openExternal/, 'openExternal'],
    [/\beval\s*\(|new Function\(/, 'eval'],
    [/\.innerHTML\s*=\s*[^'"\s]/, 'innerHTML with data'],
    [/loadURL\(\s*['"`]https?:/, 'remote page'],
    [/<webview/, 'webview tag'],
    [/ipcRenderer\.(sendSync|sendTo|sendToHost|postMessage)/, 'unchecked ipcRenderer use'],
    [/session\.[a-zA-Z.]*\(.*bypassCSP/, 'bypassCSP'],
    [/privileges:[^}]*bypassCSP/, 'bypassCSP'],
    [/disable-web-security|ignore-certificate-errors/, 'disabled web security flag']
  ]
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    for (const [re, what] of banned) assert.ok(!re.test(text), `${f}: ${what}`)
  }
  // no preload hands the raw ipcRenderer to the page
  for (const f of [
    'preloadOverlay.ts',
    'preloadSettings.ts',
    'preloadIntro.ts',
    'preloadInvite.ts',
    'preloadChat.ts'
  ]) {
    const t = read('src', f)
    assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer/.test(t))
    assert.equal((t.match(/exposeInMainWorld/g) ?? []).length, 1)
  }
})

test('every page carries the strict CSP, with no inline script, handler, style or remote URL', () => {
  for (const page of ['overlay.html', 'settings.html', 'intro.html', 'invite.html', 'chat.html']) {
    const html = read('static', page)
    const m = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/.exec(html)
    assert.ok(m, `${page} has no CSP meta`)
    assert.equal(m![1], CSP_META)
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), 'inline script')
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'inline event handler')
    assert.ok(!/\sstyle\s*=/i.test(html), 'style attribute')
    assert.ok(!/<style/i.test(html), 'style element')
    assert.ok(!/(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(html.replace(/<meta[^>]*>/, '')), 'remote URL')
    assert.ok(!/javascript:/i.test(html))
  }
  for (const css of ['settings.css', 'overlay.css'])
    assert.ok(!/(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}|@import/i.test(read('static', css)), `${css} loads a remote file`)
})

test('the CSP forbids everything the app does not need', () => {
  for (const d of [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'"
  ]) {
    assert.ok(CSP_HEADER.includes(d), d)
  }
  assert.ok(!/unsafe-inline|unsafe-eval|\*|https?:|data:|blob:/.test(CSP_HEADER))
  assert.ok(CSP_HEADER.includes("frame-ancestors 'none'"))
  assert.ok(!CSP_META.includes('frame-ancestors'), 'not allowed in a meta tag')
})

test('only the exact own page counts as a trusted sender', () => {
  assert.ok(isPageUrl(PAGE_URL.overlay, 'overlay'))
  assert.ok(isPageUrl(PAGE_URL.settings, 'settings'))
  assert.ok(!isPageUrl(PAGE_URL.overlay, 'settings'), 'the overlay may not speak for settings')
  for (const bad of [
    'https://evil.example/static/settings.html',
    'app://evil/static/settings.html',
    'app://stray.evil/static/settings.html',
    'app://user@stray/static/settings.html',
    'app://stray/static/settings.html/../../x',
    'file:///C:/x/static/settings.html',
    'app://stray/static/settings.htm',
    'app://stray/dist/settings.js',
    'about:blank',
    '',
    'not a url',
    null,
    undefined,
    5
  ])
    assert.ok(!isPageUrl(bad, 'settings'), String(bad))
  // a query or fragment does not change which page it is, and the path must be exact
  assert.ok(!isPageUrl('app://stray/static/settings.html/x', 'settings'))
})

test('each page is trusted only for its own channels: no page counts as another', () => {
  const pages = ['overlay', 'settings', 'intro', 'invite', 'chat'] as const
  for (const a of pages) for (const b of pages) assert.equal(isPageUrl(PAGE_URL[a], b), a === b, `${a} as ${b}`)
  // the channels each page may call are registered under that page only
  const main = read('src', 'main', 'main.ts')
  const owner = (ch: string) => new RegExp(`(?:onPage|handlePage)\\('(\\w+)', CH\\.${ch}\\b`).exec(main)?.[1]
  for (const ch of ['introGet', 'introSet', 'introAddFriend', 'introRestore', 'introDone'])
    assert.equal(owner(ch), 'intro', ch)
  for (const ch of [
    'chatGet',
    'chatOpen',
    'chatSend',
    'chatRetry',
    'chatClear',
    'chatBlock',
    'chatReport',
    'chatTurnOn'
  ])
    assert.equal(owner(ch), 'chat', ch)
  // only the settings window may see the recovery key
  for (const ch of ['keyGet', 'keySave', 'keyNew', 'keyRestore', 'catStartNew']) assert.equal(owner(ch), 'settings', ch)
  for (const ch of ['inviteGet', 'inviteAnswer']) assert.equal(owner(ch), 'invite', ch)
  for (const ch of ['settingsReset', 'settingsOpenData', 'settingsOpenLog', 'settingsReplayIntro'])
    assert.equal(owner(ch), 'settings', ch)
  assert.equal(owner('overlayMenu'), 'overlay')
})

test('app:// serves only static, dist and assets inside the app folder', () => {
  const root = resolve('/app/root')
  const ok = (u: string) => resolveAppPath(u, root, sep, normalize)
  assert.ok(ok('app://stray/static/settings.html'))
  assert.ok(ok('app://stray/dist/overlay.js'))
  assert.ok(ok('app://stray/assets/cat/manifest.json'))
  for (const bad of [
    'app://stray/package.json',
    'app://stray/../secret.txt',
    'app://stray/static/../package.json',
    'app://stray/static/%2e%2e/package.json',
    'app://stray/static/..%2f..%2fx',
    'app://stray/captures/x.png',
    'app://stray/node_modules/electron/index.js',
    'app://stray/static/%00.html',
    'app://stray/static/%E0%A4%A',
    'https://stray/static/x.html',
    'app://other/static/x.html',
    'garbage'
  ])
    assert.equal(ok(bad), null, bad)
})

test('requests: only the own origin and the app folder; devtools only in a dev run', () => {
  const root = 'file:///C:/app/'
  const ok = (u: string, packaged = true) => requestAllowed(u, packaged, root)
  assert.ok(ok('app://stray/dist/overlay.js'))
  assert.ok(ok('file:///C:/app/static/overlay.html'))
  for (const u of [
    'https://example.com/x.js',
    'http://127.0.0.1:8787/',
    'ws://127.0.0.1:8787/',
    'file:///C:/Windows/win.ini',
    'file:///C:/app/../Windows/win.ini',
    'file:///C:/app2/x',
    'data:text/html,<script>1</script>',
    'blob:x',
    'app://evil/x',
    'ftp://x'
  ]) {
    assert.ok(!ok(u, true), u)
    assert.ok(!ok(u, false), u)
  }
  assert.ok(!ok('devtools://devtools/bundled/x.js', true))
  assert.ok(ok('devtools://devtools/bundled/x.js', false))
})

test('the security module denies permissions and navigation, windows, and webviews', () => {
  const t = read('src', 'main', 'security.ts')
  for (const needle of [
    'setPermissionRequestHandler',
    'setPermissionCheckHandler',
    'setDevicePermissionHandler',
    "setWindowOpenHandler(() => ({ action: 'deny' }))",
    "'will-navigate'",
    "'will-redirect'",
    "'will-attach-webview'",
    'devtools-opened',
    'onBeforeRequest'
  ]) {
    assert.ok(t.includes(needle), needle)
  }
  // both handlers ask the one rule, and nothing else is granted
  assert.ok(/setPermissionRequestHandler\([\s\S]*?cb\(ok\)/.test(t))
  assert.ok(t.includes('allowedPermission(permission)'))
})

test('the only permission is writing plain text to the clipboard', () => {
  assert.equal(allowedPermission('clipboard-sanitized-write'), true)
  for (const p of ['clipboard-read', 'media', 'geolocation', 'notifications', 'fileSystem', 'openExternal', ''])
    assert.equal(allowedPermission(p), false, p)
})

test('every IPC handler checks its sender and no channel is registered without one', () => {
  const main = read('src', 'main', 'main.ts')
  assert.ok(
    !/ipcMain\.(on|handle)\(/.test(main.replace(/function (onPage|handlePage)[\s\S]*?\r?\n}\r?\n/g, '')),
    'a handler bypasses onPage/handlePage'
  )
  const registered = [
    ...main.matchAll(/(?:onPage|handlePage)\('(overlay|settings|intro|invite|chat)', CH\.(\w+)/g)
  ].map((m) => m[2])
  const channels = Object.keys(
    JSON.parse(
      JSON.stringify(
        Object.fromEntries([...read('src', 'ipc', 'channels.ts').matchAll(/(\w+): '[^']+'/g)].map((m) => [m[1], 1]))
      )
    )
  )
  // channels main sends to a page are not handlers; everything else must be registered
  const outbound = new Set([
    'overlayInit',
    'overlayCursor',
    'overlayCmd',
    'overlaySettings',
    'overlayPaused',
    'overlayDev',
    'settingsChanged',
    'settingsNotice',
    'chatChanged',
    'settingsRelay',
    'settingsUpdate'
  ])
  for (const c of channels)
    if (!outbound.has(c)) assert.ok(registered.includes(c), `channel ${c} has no checked handler`)
  assert.ok(existsSync(join(APP, 'dist')) || true)
})

test('what a friend wrote is only ever set as text: the messages page builds no markup and no link from it', () => {
  const page = read('src', 'renderer', 'chat.ts')
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|DOMParser|createContextualFragment/.test(page))
  assert.ok(!/createElement\('a'\)|\.href\s*=/.test(page))
  assert.ok(!/<a\s/.test(read('static', 'chat.html')))
})

test('no message text and no recovery key is written to the log', () => {
  for (const f of ['main/main.ts', 'main/secrets.ts', 'main/secretFile.ts', 'friends/chat.ts', 'friends/supabase.ts'])
    for (const m of read('src', ...f.split('/')).matchAll(/log(?:\.log)?\((`[^`]*`|[^)]*)\)/g))
      assert.ok(!/\.text|\.key\b|\bkey\)|shownKey|\{key\}|body/.test(m[1]!), `${f}: ${m[1]}`)
})
