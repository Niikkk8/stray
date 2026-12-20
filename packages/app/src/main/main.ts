// Electron main process: windows, tray, settings file, friends session, cursor polling, and the
// --capture / --selftest checks. No network calls, no telemetry.

import {
  app,
  BrowserWindow,
  ipcMain,
  globalShortcut,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  screen,
  session as electronSession,
  shell,
  Tray,
  type MenuItemConstructorOptions,
  type NativeImage,
  type Rectangle
} from 'electron'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { APP_NAME, APP_VERSION, LICENSE_LINE, PRIVACY_DETAIL, PRIVACY_TITLE } from '../brand'
import type { WorldCommand } from '../behaviour/world'
import { FriendsSession } from '../friends/session'
import { DEMO_FRIEND, LocalSimulator } from '../friends/simulator'
import { AutoVisits } from '../friends/autoVisits'
import { RelayTransport } from '../friends/relay/transport'
import { SupabaseTransport } from '../friends/supabase'
import { sessionStorage } from './sessionStorage'
import { DEFAULT_APPEARANCE, normalizeCode, type Appearance } from '@stray/protocol'
import { realClock, type FriendsTransport, type Me } from '../friends/transport'
import {
  addFriend,
  addLoot,
  applyPatch,
  blockCode,
  redactSettings,
  removeFriend,
  reportCode,
  resetCat,
  setAllowVisits,
  SIZES,
  unblockCode,
  type Settings
} from '../settings/schema'
import { PRESETS, answerReminder, nextDue, withReminder } from '../settings/reminders'
import { REMINDER_BUTTONS, REPLY_TEXT, SIGN_TEXT } from '../behaviour/notes'
import { SIGNS, type ReplyId, type SignId } from '@stray/protocol'
import { dndState, quietHides } from '../settings/quiet'
import { describeConnection, statusDot } from '../friends/connection'
import { INVITE_SCHEME, inviteFromArgv, inviteLink } from '../friends/invite'
import { addFriendMessage } from '../renderer/messages'
import { CH } from '../ipc/channels'
import { MAX_CODE_INPUT } from '../settings/schema'
import {
  parseCodeArg,
  parseHit,
  parseInviteAnswer,
  parseNothing,
  parsePrefs,
  parseSignArg,
  parseReport,
  parseReset,
  parseRespond,
  parseSettingsPatch,
  parseWorldEvent
} from '../ipc/validate'
import {
  CSP_HEADER,
  introWindowOptions,
  inviteWindowOptions,
  overlayWindowOptions,
  PAGE_URL,
  resolveAppPath,
  settingsWindowOptions,
  type Page
} from './policy'
import { hardenSession, installGlobalGuards, senderIsPage } from './security'
import { sameRect, stripBounds } from './geometry'
import type { AddFriendReply, IntroState, InviteResult, OverlayInit } from '../shared'
import type { Consent } from '../friends/session'
import type { RelayView } from '../shared'
import { Logger } from './log'
import { SettingsStore } from './store'
import { safeStorageCodec } from './safe'

const CAPTURE = process.argv.includes('--capture')
/** --capture-ui: only the windows, once in the light theme and once in the dark one */
const CAPTURE_UI = process.argv.includes('--capture-ui')
const CAPTURE_RELAY = process.argv.includes('--capture-relay')
const SELFTEST = process.argv.includes('--selftest')
const CHECK_RUN = CAPTURE || CAPTURE_UI || CAPTURE_RELAY || SELFTEST
const ROOT = app.getAppPath()

// Checks run with their own settings folder so they never touch a real cat or friends.
if (CHECK_RUN) app.setPath('userData', join(app.getPath('appData'), `${APP_NAME}-dev-check`))
// A packaged app cannot write into its asar, so its captures go to the check profile.
const CAPTURE_DIR = app.isPackaged ? join(app.getPath('userData'), 'captures') : join(ROOT, 'captures')
app.setAppUserModelId('io.github.niikkk8.stray')
// Item 4 of the Electron security checklist: every renderer runs in the Chromium sandbox, whatever its window options say.
app.enableSandbox()
// Keep the overlay animating while Windows thinks it is hidden behind other windows.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

installGlobalGuards(app, app.isPackaged, (t) => log?.log(t))

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
])

let log: Logger
let store: SettingsStore
let overlay: BrowserWindow | null = null
let settingsWin: BrowserWindow | null = null
let introWin: BrowserWindow | null = null
let inviteWin: BrowserWindow | null = null
/** the code the invite window is asking about, until answered */
let inviteCode: string | null = null
/** an invite that arrived while the intro was open or the app was still starting */
let waitingInvite: string | null = null
let booted = false
let wasQuiet = false
let tray: Tray | null = null
let session: FriendsSession
let sim: LocalSimulator
/** the friends server in use: ours (Supabase) or one you run */
let relay: RelayTransport | SupabaseTransport | null = null
declare const __STRAY_SUPABASE_URL__: string
declare const __STRAY_SUPABASE_KEY__: string
let transport: FriendsTransport
let auto: AutoVisits | null = null
let catAsleep = false
let overlayReady = false
let paused = false
let ignoring = true
let floorY = 0
let lastCursor = ''
const intervals: ReturnType<typeof setInterval>[] = []

function settings(): Settings {
  return store.get()
}

// ---------- app:// scheme: serves static/, dist/ and assets/ from the app folder only ----------
function registerAppScheme(): void {
  protocol.handle('app', async (req) => {
    if (req.method !== 'GET') return new Response('method not allowed', { status: 405 })
    const full = resolveAppPath(req.url, ROOT, sep, normalize)
    if (!full) return new Response('not found', { status: 404 })
    const res = await net.fetch(pathToFileURL(full).toString())
    const headers = new Headers(res.headers)
    headers.set('Content-Security-Policy', CSP_HEADER)
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('Cache-Control', 'no-store')
    return new Response(res.body, { status: res.status, headers })
  })
}

// ---------- overlay ----------
function layout(): { bounds: Rectangle; init: OverlayInit } {
  // multi-monitor fallback: the cat always lives on the primary display's work area
  const wa = screen.getPrimaryDisplay().workArea
  const size = SIZES[settings().size]
  const g = stripBounds(wa, size)
  floorY = g.floorY
  return {
    bounds: g.bounds,
    init: {
      width: g.bounds.width,
      height: g.bounds.height,
      floorY: g.floorY,
      size,
      settings: redactSettings(settings()),
      capture: CHECK_RUN
    }
  }
}

/** Windows can move or resize windows when displays change; put the strip back if so. */
function checkBounds(): void {
  if (!overlay || overlay.isDestroyed()) return
  if (!sameRect(overlay.getBounds(), layout().bounds)) {
    log.log('overlay bounds drifted (display change?), putting it back')
    relayout()
  }
}

function createOverlay(): void {
  const { bounds } = layout()
  overlay = new BrowserWindow(
    overlayWindowOptions(bounds, {
      preload: join(ROOT, 'dist', 'preloadOverlay.js'),
      packaged: app.isPackaged,
      title: `${APP_NAME} cat`
    })
  )
  overlay.setAlwaysOnTop(true, 'screen-saver')
  overlay.setIgnoreMouseEvents(true, { forward: true })
  ignoring = true
  overlay.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') log.log(`overlay: ${e.message}`)
  })
  overlay.webContents.on('render-process-gone', (_e, d) => log.log(`overlay renderer gone: ${d.reason}`))
  overlay.webContents.on('did-finish-load', () => overlay?.webContents.send(CH.overlayInit, layout().init))
  void overlay.loadURL(PAGE_URL.overlay)
}

function relayout(): void {
  if (!overlay || overlay.isDestroyed()) return
  const { bounds, init } = layout()
  overlay.setBounds(bounds)
  overlay.webContents.send(CH.overlayInit, init)
  log.log(
    `layout ${bounds.width}x${bounds.height} at ${bounds.x},${bounds.y}, floor ${init.floorY}, cat ${init.size}px`
  )
}

/** The cat is off screen: switched off, the intro is still open, or quiet hours say it hides. */
function hiddenNow(): boolean {
  const s = settings()
  return s.hidden || !s.introDone || quietHides(s, new Date())
}

/** Do Not Disturb, from the switch or from quiet hours. */
function dnd() {
  return dndState(settings(), new Date())
}

function applyVisibility(): void {
  if (!overlay || !overlayReady) return
  if (hiddenNow()) overlay.hide()
  else if (!overlay.isVisible()) overlay.showInactive()
}

/** Called every few seconds and whenever settings change: reacts when quiet hours start or end. */
function tickQuiet(force = false): void {
  const q = dnd().source === 'quiet'
  if (q === wasQuiet && !force) return
  const changed = q !== wasQuiet
  wasQuiet = q
  const s = settings()
  if (q && s.quietMode === 'sleep') {
    toWorld({ type: 'catSleep' })
    catAsleep = true
  }
  if (changed)
    log.log(q ? `quiet hours start (the cat ${s.quietMode === 'sleep' ? 'sleeps' : 'hides'})` : 'quiet hours end')
  applyVisibility()
  buildTrayMenu()
}

function toWorld(cmd: WorldCommand): void {
  overlay?.webContents.send(CH.overlayCmd, cmd)
}

function pollCursor(): void {
  if (!overlay || !overlayReady || paused || hiddenNow()) return
  const p = screen.getCursorScreenPoint()
  const b = overlay.getBounds()
  const key = `${p.x},${p.y}`
  if (key === lastCursor) return
  lastCursor = key
  overlay.webContents.send(CH.overlayCursor, { x: p.x - b.x, y: p.y - b.y })
}

// ---------- settings window ----------
function openSettings(): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show()
    settingsWin.focus()
    return
  }
  settingsWin = new BrowserWindow(
    settingsWindowOptions({
      preload: join(ROOT, 'dist', 'preloadSettings.js'),
      packaged: app.isPackaged,
      dark: nativeTheme.shouldUseDarkColors,
      title: `${APP_NAME} settings`,
      icon: trayIcon()
    })
  )
  settingsWin.setMenuBarVisibility(false)
  settingsWin.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') log.log(`settings: ${e.message}`)
  })
  settingsWin.once('ready-to-show', () => {
    if (CHECK_RUN) settingsWin?.showInactive()
    else settingsWin?.show()
  })
  settingsWin.on('closed', () => {
    settingsWin = null
  })
  void settingsWin.loadURL(PAGE_URL.settings)
}

// ---------- first run and invite windows ----------
function openIntro(): void {
  if (introWin && !introWin.isDestroyed()) {
    introWin.show()
    introWin.focus()
    return
  }
  introWin = new BrowserWindow(
    introWindowOptions({
      preload: join(ROOT, 'dist', 'preloadIntro.js'),
      packaged: app.isPackaged,
      dark: nativeTheme.shouldUseDarkColors,
      title: `Welcome to ${APP_NAME}`,
      icon: trayIcon()
    })
  )
  introWin.setMenuBarVisibility(false)
  introWin.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') log.log(`intro: ${e.message}`)
  })
  introWin.once('ready-to-show', () => {
    if (CHECK_RUN) introWin?.showInactive()
    else introWin?.show()
  })
  introWin.on('closed', () => {
    introWin = null
    // closing the window counts as finishing: the intro is shown once
    if (!settings().introDone) update({ ...settings(), introDone: true })
    flushInvite()
  })
  void introWin.loadURL(PAGE_URL.intro)
}

/** An invite link only ever leads here: a question, never an action. */
function offerInvite(code: string): void {
  if (!booted) {
    waitingInvite = code
    return
  }
  const s = settings()
  if (code === myCode()) {
    notify('That is your own invite link.')
    return
  }
  if (s.blocked.includes(code)) {
    notify(`You blocked ${code}. Unblock them in Settings to add them.`)
    return
  }
  if (s.friends.some((f) => f.code === code) || relay?.isFriend(code)) {
    notify(`You are already friends with ${code}.`)
    return
  }
  if (inviteWin && !inviteWin.isDestroyed()) {
    log.log('invite ignored: a question is already open')
    return
  }
  if (!s.introDone || (introWin && !introWin.isDestroyed())) {
    waitingInvite = code
    return
  }
  inviteCode = code
  inviteWin = new BrowserWindow(
    inviteWindowOptions({
      preload: join(ROOT, 'dist', 'preloadInvite.js'),
      packaged: app.isPackaged,
      dark: nativeTheme.shouldUseDarkColors,
      title: `Add a friend`,
      icon: trayIcon()
    })
  )
  inviteWin.setMenuBarVisibility(false)
  inviteWin.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') log.log(`invite: ${e.message}`)
  })
  inviteWin.once('ready-to-show', () => {
    if (CHECK_RUN) inviteWin?.showInactive()
    else {
      inviteWin?.show()
      inviteWin?.focus()
    }
  })
  inviteWin.on('closed', () => {
    inviteWin = null
    inviteCode = null
  })
  log.log('invite link: asking before adding')
  void inviteWin.loadURL(PAGE_URL.invite)
}

function flushInvite(): void {
  const c = waitingInvite
  waitingInvite = null
  if (c) offerInvite(c)
}

/** The code to give out: the relay's while on the relay, else this install's own. */
function myCode(): string | null {
  const s = settings()
  return relay ? (relay.code ?? s.relayCode) : s.friendCode
}

function pushSettings(): void {
  overlay?.webContents.send(CH.overlaySettings, redactSettings(settings()))
  if (settingsWin && !settingsWin.isDestroyed())
    settingsWin.webContents.send(CH.settingsChanged, redactSettings(settings()))
  buildTrayMenu()
}

function update(next: Settings): void {
  const prev = settings()
  store.save(next)
  applyChanges(prev)
}

/** Make the running app match the settings, given what they were before. */
function applyChanges(prev: Settings): void {
  const s = settings()
  if (prev.size !== s.size) relayout()
  applyVisibility()
  tickQuiet()
  if (prev.startWithWindows !== s.startWithWindows) applyLoginItem()
  if (prev.hotkeys !== s.hotkeys) applyHotkeys()
  // a reminder that was removed in Settings must not stay on screen
  if (showing && !s.reminders.some((r) => r.id === showing)) {
    toWorld({ type: 'clearHomeSign', id: showing })
    showing = null
  }
  if (prev.friendsSource !== s.friendsSource || prev.relayAddress !== s.relayAddress) {
    startFriends()
    pushRelay()
  } else if (prev.catName !== s.catName || prev.coat !== s.coat || prev.accessory !== s.accessory)
    void relay?.updateMe(me())
  if (prev.autoVisits !== s.autoVisits && auto) {
    if (s.autoVisits) auto.start()
    else auto.stop()
  }
  pushSettings()
}

function applyLoginItem(): void {
  if (!app.isPackaged || CHECK_RUN) {
    log.log(`start with Windows = ${settings().startWithWindows} saved; only applied in the installed app`)
    return
  }
  app.setLoginItemSettings({ openAtLogin: settings().startWithWindows, args: ['--hidden-start'] })
}

// ---------- tray ----------
function trayIcon(): NativeImage {
  const img = nativeImage.createFromPath(join(ROOT, 'assets', 'fx', 'ui-tray-16.png'))
  img.addRepresentation({ scaleFactor: 1.5, buffer: readFileSync(join(ROOT, 'assets', 'fx', 'ui-tray-24.png')) })
  img.addRepresentation({ scaleFactor: 2, buffer: readFileSync(join(ROOT, 'assets', 'fx', 'ui-tray-32.png')) })
  return img
}

function friendCodes(): string[] {
  if (relay) return relay.friends.filter((f) => f.kind === 'friend').map((f) => f.code)
  // only test and screenshot runs have no server
  return [DEMO_FRIEND]
}

function onlineCodes(): string[] {
  return friendCodes().filter((c) => transport.isOnline(c))
}

function sendCat(code: string): string {
  const r = session.visitFriend(code)
  if (r === 'busy') notify('A visit is already going on.')
  if (r === 'offline') notify(`${code} is offline.`)
  return r
}

function friendVisits(code: string): string {
  if (relay) return 'On the relay, friends visit when they like.'
  if (paused) return 'Paused. Unpause to have visitors.'
  if (hiddenNow()) return 'The cat is hidden. Show it to have visitors.'
  const d = dnd()
  if (d.active) return `${d.label}. Turn it off to have visitors.`
  const id = sim.startIncomingVisit(code)
  return id ? 'ok' : 'A visit is already going on.'
}

/** One word for what the cat is doing right now, for the tray menu and tooltip. */
function stateText(): string {
  if (paused) return 'paused'
  if (hiddenNow()) return 'hidden'
  const d = dnd()
  return d.label ? d.label.charAt(0).toLowerCase() + d.label.slice(1) : 'awake'
}

function connectionLine(): string {
  const s = settings()
  const v = describeConnection(relay ? s.friendsSource : 'simulator', relay?.status ?? { state: 'idle' })
  return `${statusDot(v.kind)} ${v.kind === 'reconnecting' ? 'Reconnecting' : v.title}`
}

// ---------- signs, reminders and steering ----------
let showing: string | null = null

function sayTo(code: string, sign: SignId): string {
  const r = session.sendSign(code, sign)
  // a pop-up only when it did not go
  if (r !== 'sent') notify(r === 'offline' ? `${code} is offline.` : 'Not a friend yet.')
  return r
}

function remindOnce(text: string, minutes: number): void {
  const r = { id: `once-${Date.now().toString(36)}`, text, everyMin: 0, due: Date.now() + minutes * 60_000 }
  update({ ...settings(), reminders: withReminder(settings().reminders, r) })
  log.log(`reminder set for ${minutes} minutes`)
}

function tickReminders(): void {
  if (showing || !overlayReady || paused || hiddenNow() || dnd().active || session.away) return
  const r = nextDue(settings().reminders, Date.now())
  if (!r) return
  showing = r.id
  catAsleep = false
  toWorld({
    type: 'homeSign',
    sign: { id: r.id, title: r.text, sub: `${settings().catName} says`, buttons: REMINDER_BUTTONS, ms: null }
  })
  log.log('reminder delivered')
}

function onReply(code: string, reply: ReplyId): void {
  // the cat holds the answer up. A reminder on screen is not replaced, so then say it in a pop-up
  if (showing) notify(`${code} says: ${REPLY_TEXT[reply]}`)
  else
    toWorld({
      type: 'homeSign',
      sign: { id: 'reply', title: REPLY_TEXT[reply], sub: `${code} says`, buttons: [], ms: 8000 }
    })
}

function comeHere(): void {
  const b = layout().bounds
  const x = ((screen.getCursorScreenPoint().x - b.x) / b.width) * 100
  toWorld({ type: 'catCome', x: Math.min(100, Math.max(0, x)) })
}

function applyHotkeys(): void {
  globalShortcut.unregisterAll()
  if (!settings().hotkeys || CHECK_RUN) return
  const keys: Array<[string, () => void]> = [
    ['Control+Alt+Left', () => toWorld({ type: 'catStep', dir: 'left' })],
    ['Control+Alt+Right', () => toWorld({ type: 'catStep', dir: 'right' })],
    ['Control+Alt+Up', comeHere],
    ['Control+Alt+Down', () => toWorld({ type: 'catSit' })]
  ]
  for (const [accel, fn] of keys) if (!globalShortcut.register(accel, fn)) log.log(`hotkey taken: ${accel}`)
}

/** What you can ask your cat to do: the same list on the cat and in the tray. */
function catActions(): MenuItemConstructorOptions[] {
  const friends = friendCodes()
  const none: MenuItemConstructorOptions[] = [{ label: 'No friends yet', enabled: false }]
  return [
    { label: 'Come here', click: comeHere },
    { label: 'Sit and stay', click: () => toWorld({ type: 'catSit' }) },
    { label: 'Pet', click: () => toWorld({ type: 'catPet' }) },
    {
      label: 'Sleep now',
      click: () => {
        catAsleep = true
        toWorld({ type: 'catSleep' })
      }
    },
    { type: 'separator' },
    {
      label: 'Send a sign to',
      submenu: friends.length
        ? friends.map((c) => ({
            label: c,
            submenu: SIGNS.map((sign) => ({ label: SIGN_TEXT[sign], click: () => sayTo(c, sign) }))
          }))
        : none
    },
    {
      label: 'Send your cat to visit',
      submenu: friends.length ? friends.map((c) => ({ label: c, click: () => void sendCat(c) })) : none
    },
    {
      label: 'Remind me',
      submenu: PRESETS.map((p) => ({
        label: p.text,
        submenu: [10, 30, 60].map((m) => ({ label: `in ${m} minutes`, click: () => remindOnce(p.text, m) }))
      }))
    }
  ]
}

function buildTrayMenu(): void {
  if (!tray) return
  const s = settings()
  const d = dnd()
  tray.setToolTip(`${s.catName} (${APP_NAME}): ${stateText()}\n${connectionLine()}`)
  const items: MenuItemConstructorOptions[] = [
    { label: `Open ${APP_NAME}`, click: openSettings },
    { type: 'separator' },
    // a status line, never a button
    { label: d.label ?? `${s.catName} is ${stateText()}`, enabled: false },
    { type: 'separator' },
    {
      label: 'Show cat',
      type: 'checkbox',
      checked: !s.hidden,
      click: (m) => update({ ...settings(), hidden: !m.checked })
    },
    {
      label: 'Pause (freeze the cat where it is)',
      type: 'checkbox',
      checked: paused,
      click: (m) => setPaused(m.checked)
    },
    {
      label: 'Auto visits',
      type: 'checkbox',
      checked: s.autoVisits,
      click: (m) => update({ ...settings(), autoVisits: m.checked })
    },
    {
      label: 'Do not disturb',
      type: 'checkbox',
      checked: s.doNotDisturb,
      click: (m) => update({ ...settings(), doNotDisturb: m.checked })
    },
    { type: 'separator' },
    ...catActions(),
    {
      label: 'Steer with Ctrl+Alt+arrows',
      type: 'checkbox',
      checked: s.hotkeys,
      click: (m) => update({ ...settings(), hotkeys: m.checked })
    },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]
  tray.setContextMenu(Menu.buildFromTemplate(items))
}

function setPaused(p: boolean): void {
  paused = p
  overlay?.webContents.send(CH.overlayPaused, p)
  if (p && overlay && !ignoring) {
    overlay.setIgnoreMouseEvents(true, { forward: true })
    ignoring = true
  }
  log.log(p ? 'paused' : 'resumed')
  buildTrayMenu()
}

function notify(text: string): void {
  log.log(`notice: ${text}`)
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(CH.settingsNotice, text)
  if (!CHECK_RUN && tray) tray.displayBalloon({ title: APP_NAME, content: text, iconType: 'none', noSound: true })
}

// ---------- friends ----------
function me(): Me {
  const s = settings()
  const appearance: Appearance = { ...DEFAULT_APPEARANCE, coat: s.coat, accessory: s.accessory }
  if (relay)
    return {
      userId: s.relayIdentity?.uid ?? s.localId!,
      code: s.relayCode ?? s.friendCode!,
      name: s.catName,
      appearance
    }
  return { userId: s.localId!, code: s.friendCode!, name: s.catName, appearance }
}

function pushRelay(): void {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(CH.settingsRelay, relayView())
  buildTrayMenu()
}

function relayView(): RelayView {
  // only what the settings page shows: no user ids, no looks
  const friends = (relay?.friends ?? []).map((f) => ({
    id: f.id,
    kind: f.kind,
    code: f.code,
    name: f.name,
    online: f.online
  }))
  return { status: relay?.status ?? { state: 'idle' }, friends, code: relay?.code ?? settings().relayCode }
}

/** (Re)builds the transport and session for the current friends source. */
function startFriends(): void {
  session?.stop()
  auto?.stop()
  if (relay) {
    void relay.disconnect()
    relay = null
  }
  void sim?.disconnect()
  const s = settings()
  // check runs never get shooed at the friend's, so the capture shows loot coming home
  sim = new LocalSimulator(realClock, { rnd: Math.random, shooChance: CHECK_RUN ? 0 : 0.25 })
  if (s.friendsSource === 'relay') {
    relay = new RelayTransport({
      address: s.relayAddress,
      identity: s.relayIdentity,
      onIdentity: (id) => {
        store.save({ ...settings(), relayIdentity: { uid: id.uid, token: id.token } })
        log.log('relay: new identity stored in settings')
      },
      onCode: (code) => {
        if (settings().relayCode !== code) store.save({ ...settings(), relayCode: code })
      },
      clock: realClock,
      rnd: Math.random,
      log: (t) => log.log(t)
    })
    relay.onStatus(() => pushRelay())
    relay.onFriends(() => pushRelay())
    transport = relay
  } else if (!CHECK_RUN) {
    relay = new SupabaseTransport({
      url: __STRAY_SUPABASE_URL__,
      publishableKey: __STRAY_SUPABASE_KEY__,
      storage: sessionStorage(app.getPath('userData')),
      clock: realClock,
      rnd: Math.random,
      log: (t) => log.log(t),
      onCode: (code) => {
        if (settings().relayCode !== code) store.save({ ...settings(), relayCode: code })
      }
    })
    relay.onStatus(() => pushRelay())
    relay.onFriends(() => pushRelay())
    transport = relay
  } else transport = sim
  log.log(`friends source: ${transport.kind}`)
  session = new FriendsSession({
    transport,
    clock: realClock,
    rnd: Math.random,
    me,
    isFriend: (code) =>
      relay ? relay.isFriend(code) : code === DEMO_FRIEND || settings().friends.some((f) => f.code === code),
    consent,
    flags: () => ({ paused, hidden: hiddenNow() }),
    world: toWorld,
    // what the friends layer has to say (came home, no answer) is visible on screen already
    notify: (t) => log.log(`friends: ${t}`),
    log: (t) => log.log(`friends: ${t}`),
    onLoot: (item, from) => update(addLoot(settings(), item, from, Date.now())),
    onReply
  })
  session.start()
  void transport.connect(me())
  auto = new AutoVisits({
    clock: realClock,
    rnd: Math.random,
    ready: () => !catAsleep && !session.busy() && !paused && !hiddenNow() && !dnd().active && overlayReady,
    incoming: relay
      ? null
      : () => {
          const codes = friendCodes()
          return sim.startIncomingVisit(codes[Math.floor(Math.random() * codes.length)] ?? DEMO_FRIEND) !== null
        },
    trip: () => {
      const codes = onlineCodes()
      const c = codes[Math.floor(Math.random() * codes.length)]
      return c !== undefined && session.visitFriend(c) === 'sent'
    },
    log: (t) => log.log(t)
  })
  if (settings().autoVisits && !CHECK_RUN) auto.start()
}

// ---------- IPC ----------

/** Who may visit, read fresh on every message from the settings. */
function consent(): Consent {
  const s = settings()
  return {
    doNotDisturb: dnd().active,
    blocked: new Set(s.blocked),
    noVisits: new Set(
      Object.entries(s.friendPrefs)
        .filter(([, p]) => !p.allowVisits)
        .map(([c]) => c)
    )
  }
}

/** Item 17 of the checklist: a handler runs only for a message from the main frame of its own page. */
function contentsOf(page: Page): Electron.WebContents | undefined {
  const win = { overlay, settings: settingsWin, intro: introWin, invite: inviteWin }[page]
  return win && !win.isDestroyed() ? win.webContents : undefined
}
function onPage(page: Page, channel: string, fn: (arg: unknown) => void): void {
  ipcMain.on(channel, (e, arg: unknown) => {
    const wc = contentsOf(page)
    if (!senderIsPage(e, page, wc)) {
      log.log(`ipc refused: ${channel} from an unexpected sender`)
      return
    }
    fn(arg)
  })
}
function handlePage<T>(page: Page, channel: string, fn: (arg: unknown) => T | Promise<T>): void {
  ipcMain.handle(channel, (e, arg: unknown) => {
    const wc = contentsOf(page)
    if (!senderIsPage(e, page, wc)) {
      log.log(`ipc refused: ${channel} from an unexpected sender`)
      throw new Error('forbidden')
    }
    return fn(arg)
  })
}
const bad = (channel: string): never => {
  log.log(`ipc refused: ${channel} with a bad payload`)
  throw new Error('bad payload')
}
/** Refuses a channel that must be called with no payload. */
const noPayload = (arg: unknown, channel: string): void => {
  if (parseNothing(arg) === null) bad(channel)
}

function registerIpc(): void {
  onPage('overlay', CH.overlayReady, () => {
    overlayReady = true
    applyVisibility()
    tickQuiet(true)
    log.log('overlay ready')
  })
  onPage('overlay', CH.overlayHit, (arg) => {
    const h = parseHit(arg)
    if (h === null || !overlay) return
    const want = h !== true
    if (want !== ignoring) {
      overlay.setIgnoreMouseEvents(want, { forward: true })
      ignoring = want
    }
  })
  onPage('overlay', CH.overlayEvent, (arg) => {
    const we = parseWorldEvent(arg)
    if (!we) {
      log.log('ipc refused: overlay:event with a bad payload')
      return
    }
    if (we.type === 'catSleep') {
      catAsleep = we.asleep
      return
    }
    if (we.type === 'reminder') {
      showing = null
      update({ ...settings(), reminders: answerReminder(settings().reminders, we.id, we.action, Date.now()) })
      return
    }
    log.log(`world: ${JSON.stringify(we)}`)
    session.onWorldEvent(we)
  })
  onPage('overlay', CH.overlayMenu, (arg) => {
    if (parseNothing(arg) === null) {
      log.log('ipc refused: overlay:menu with a payload')
      return
    }
    showCatMenu()
  })
  handlePage('settings', CH.settingsGet, () => ({
    settings: redactSettings(settings()),
    info: {
      appName: APP_NAME,
      version: APP_VERSION,
      privacyTitle: PRIVACY_TITLE,
      privacyDetail: PRIVACY_DETAIL,
      license: LICENSE_LINE,
      transport: transport.kind,
      dataDir: app.getPath('userData'),
      packaged: app.isPackaged
    },
    relay: relayView()
  }))
  handlePage('settings', CH.settingsReplayIntro, (arg) => {
    noPayload(arg, CH.settingsReplayIntro)
    openIntro()
    return 'ok'
  })
  handlePage('settings', CH.settingsOpenData, async (arg) => {
    noPayload(arg, CH.settingsOpenData)
    return (await shell.openPath(app.getPath('userData'))) || 'ok'
  })
  handlePage('settings', CH.settingsOpenLog, async (arg) => {
    noPayload(arg, CH.settingsOpenLog)
    return (await shell.openPath(log.file)) || 'ok'
  })
  handlePage('settings', CH.settingsReset, (arg) => {
    resetData((parseReset(arg) ?? bad(CH.settingsReset)).what)
    return 'ok'
  })
  handlePage('intro', CH.introGet, (arg): IntroState => {
    noPayload(arg, CH.introGet)
    const code = myCode()
    return {
      settings: redactSettings(settings()),
      appName: APP_NAME,
      code,
      link: code ? inviteLink(code) : null,
      packaged: app.isPackaged
    }
  })
  handlePage('intro', CH.introSet, (arg) => {
    update(applyPatch(settings(), parseSettingsPatch(arg) ?? bad(CH.introSet)))
    return redactSettings(settings())
  })
  handlePage('intro', CH.introAddFriend, (arg) => addFriendCode(arg, CH.introAddFriend))
  handlePage('intro', CH.introDone, (arg) => {
    noPayload(arg, CH.introDone)
    if (!settings().introDone) update({ ...settings(), introDone: true })
    // closing is deferred so this reply reaches the window first
    setImmediate(() => {
      if (introWin && !introWin.isDestroyed()) introWin.close()
    })
    return 'ok'
  })
  handlePage('invite', CH.inviteGet, (arg) => {
    noPayload(arg, CH.inviteGet)
    return { code: inviteCode ?? '', relay: relay !== null }
  })
  handlePage('invite', CH.inviteAnswer, async (arg): Promise<InviteResult> => {
    const a = parseInviteAnswer(arg) ?? bad(CH.inviteAnswer)
    const code = inviteCode
    inviteCode = null
    if (!a.add || !code) {
      setImmediate(() => {
        if (inviteWin && !inviteWin.isDestroyed()) inviteWin.close()
      })
      return { ok: false, message: '' }
    }
    // a link opened as the app starts has to wait for the connection
    for (let i = 0; i < 40 && relay && relay.status.state !== 'connected'; i++) await sleep(500)
    const res = await addFriendCode(code, CH.inviteAnswer)
    log.log(`invite answered yes: ${res.ok ? 'ok' : res.reason}`)
    return { ok: res.ok, message: addFriendMessage(res, relay !== null) }
  })
  handlePage('settings', CH.settingsSet, (arg) => {
    const patch = parseSettingsPatch(arg) ?? bad(CH.settingsSet)
    update(applyPatch(settings(), patch))
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsAdd, (arg) => addFriendCode(arg, CH.friendsAdd))
  handlePage('settings', CH.friendsRemove, (arg) => {
    update(removeFriend(settings(), parseCodeArg(arg) ?? bad(CH.friendsRemove)))
    return redactSettings(settings())
  })
  handlePage('settings', CH.relayRespond, async (arg) => {
    const a = parseRespond(arg) ?? bad(CH.relayRespond)
    return relay ? relay.respond(a.id, a.action) : 'bad_args'
  })
  handlePage('settings', CH.relayRetry, () => {
    if (relay) {
      startFriends()
      pushRelay()
    }
    return 'ok'
  })
  handlePage('settings', CH.friendsVisit, (arg) => sendCat(parseCodeArg(arg) ?? bad(CH.friendsVisit)))
  handlePage('settings', CH.friendsSign, (arg) => {
    const a = parseSignArg(arg) ?? bad(CH.friendsSign)
    return sayTo(a.code, a.sign)
  })
  handlePage('settings', CH.friendsAllowVisits, (arg) => {
    const p = parsePrefs(arg) ?? bad(CH.friendsAllowVisits)
    update(setAllowVisits(settings(), p.code, p.allowVisits))
    if (!p.allowVisits) session.endVisitsWith(p.code)
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsBlock, async (arg) => {
    await blockFriend(parseCodeArg(arg) ?? bad(CH.friendsBlock))
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsUnblock, async (arg) => {
    const c = parseCodeArg(arg) ?? bad(CH.friendsUnblock)
    update(unblockCode(settings(), c))
    const row = relay?.friends.find((f) => f.code === c && f.kind === 'blocked')
    if (relay && row) await relay.respond(row.id, 'unblock')
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsReport, async (arg) => {
    const r = parseReport(arg) ?? bad(CH.friendsReport)
    // a report is a local note plus a block. The relay learns only the block; no text goes anywhere.
    update(reportCode(settings(), r.code, r.reason, Date.now()))
    await relayBlock(r.code)
    session.endVisitsWith(r.code)
    log.log(`reported ${r.code}: ${r.reason}`)
    return redactSettings(settings())
  })
}

/** Adds a friend from what the person typed or an invite they confirmed: a request on the relay, an entry locally. */
async function addFriendCode(arg: unknown, channel: string): Promise<AddFriendReply> {
  if (typeof arg !== 'string' || arg.length > MAX_CODE_INPUT) return bad(channel)
  const c = normalizeCode(arg)
  if (!c) return { ok: false, reason: 'invalid' }
  if (settings().blocked.includes(c)) return { ok: false, reason: 'blocked' }
  if (relay) {
    const st = await relay.requestFriend(c)
    return st === 'sent' || st === 'accepted'
      ? { ok: true, code: c, status: st, settings: redactSettings(settings()) }
      : { ok: false, reason: st }
  }
  const r = addFriend(settings(), c, Date.now())
  if (r.ok) update(r.settings)
  return r.ok ? { ok: true, code: r.code, settings: redactSettings(settings()) } : r
}

/** Right-click on the cat. In a check run the native menu is only logged: it would block the run. */
function showCatMenu(): void {
  if (!overlay || overlay.isDestroyed() || paused) return
  if (CHECK_RUN) {
    log.log('cat menu requested')
    return
  }
  Menu.buildFromTemplate([...catActions(), { type: 'separator' }, { label: 'Settings', click: openSettings }]).popup({
    window: overlay
  })
}

/** Reset my cat / Delete all my data, after the in-window confirmation. */
function resetData(what: 'cat' | 'all'): void {
  if (what === 'cat') {
    update(resetCat(settings()))
    log.log('cat reset')
    return
  }
  const prev = settings()
  store.reset()
  applyChanges(prev)
  log.log('all local data deleted')
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close()
  openIntro()
}

/** Block on this computer, and on the relay if the friend is on it. Ends a visit going on with them. */
async function blockFriend(code: string): Promise<void> {
  update(blockCode(settings(), code))
  await relayBlock(code)
  session.endVisitsWith(code)
}

async function relayBlock(code: string): Promise<void> {
  const row = relay?.friends.find((f) => f.code === code && f.kind !== 'blocked')
  if (relay && row) await relay.respond(row.id, 'block')
}

function cleanup(): void {
  globalShortcut.unregisterAll()
  for (const i of intervals) clearInterval(i)
  intervals.length = 0
  session?.stop()
  auto?.stop()
  void sim?.disconnect()
  void relay?.disconnect()
  tray?.destroy()
  tray = null
  log?.log('quit')
}

// ---------- boot ----------
async function boot(): Promise<void> {
  mkdirSync(app.getPath('userData'), { recursive: true })
  log = new Logger(app.getPath('userData'), CHECK_RUN)
  log.log(
    `start ${APP_NAME} ${APP_VERSION}, electron ${process.versions.electron}, displays ${screen
      .getAllDisplays()
      .map((d) => `${d.bounds.width}x${d.bounds.height}@${d.scaleFactor}`)
      .join(' ')}`
  )
  store = new SettingsStore(app.getPath('userData'), (t) => log.log(t), safeStorageCodec())
  // check runs use a throwaway profile and open the first-run window only when a capture asks for it
  if (CHECK_RUN && !settings().introDone) store.save({ ...settings(), introDone: true })
  hardenSession(electronSession.defaultSession, app.isPackaged, pathToFileURL(ROOT + sep).toString(), (t) => log.log(t))
  if (app.isPackaged) Menu.setApplicationMenu(null)
  registerAppScheme()
  registerIpc()
  startFriends()
  createOverlay()
  tray = new Tray(trayIcon())
  tray.on('click', openSettings)
  tray.on('double-click', openSettings)
  buildTrayMenu()
  applyLoginItem()
  // the invite scheme can only be claimed by a packaged app; a dev run would register electron.exe,
  // and a check run must not change the user's link handlers
  if (app.isPackaged && !CHECK_RUN) app.setAsDefaultProtocolClient(INVITE_SCHEME)
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed'] as const) {
    screen.on(ev as 'display-added', () => relayout())
  }
  intervals.push(setInterval(pollCursor, 100))
  intervals.push(
    setInterval(() => {
      if (overlay && !overlay.isDestroyed() && overlay.isVisible()) overlay.setAlwaysOnTop(true, 'screen-saver')
    }, 15_000)
  )
  intervals.push(setInterval(checkBounds, 30_000))
  intervals.push(setInterval(() => tickQuiet(), 20_000))
  intervals.push(setInterval(tickReminders, 5_000))
  applyHotkeys()
  booted = true
  if (!settings().introDone) openIntro()
  // a link the app was started with (Windows passes it as an argument), or one that came in during startup
  const first = waitingInvite ?? inviteFromArgv(process.argv)
  waitingInvite = null
  if (first) offerInvite(first)
  if (CAPTURE_RELAY)
    void runCaptureRelay().catch((e) => {
      log.log(`capture-relay failed: ${(e as Error).stack}`)
      cleanup()
      app.exit(1)
    })
  if (CAPTURE || CAPTURE_UI)
    void runCapture().catch((e) => {
      log.log(`capture failed: ${(e as Error).stack}`)
      app.exit(1)
    })
  if (SELFTEST)
    void runSelftest().catch((e) => {
      log.log(`selftest failed: ${(e as Error).stack}`)
      app.exit(1)
    })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    const code = inviteFromArgv(argv)
    if (code) offerInvite(code)
    else if (booted) openSettings()
  })
  app.on('window-all-closed', () => {
    /* tray app: keep running */
  })
  app.on('before-quit', cleanup)
  void app.whenReady().then(boot)
}

// =====================================================================================
// --capture: screenshots of the overlay and the settings window, for review without a human.
// =====================================================================================
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface Report {
  cat: { mode: string; x: number; carrying: string | null }
  visitor: { phase: string; x: number; carrying: string | null } | null
  items: { item: string; phase: string; x: number; owner: string }[]
  effects: string[]
  frames: number
  hit: boolean
  size: number
  width: number
}

async function report(): Promise<Report> {
  return overlay!.webContents.executeJavaScript('window.__strayReport()') as Promise<Report>
}

async function waitFor(pred: (r: Report) => boolean, ms: number): Promise<Report> {
  const end = Date.now() + ms
  let r = await report()
  while (!pred(r) && Date.now() < end) {
    await sleep(100)
    r = await report()
  }
  return r
}

/** Transparent pixels composited onto a mid grey, so the PNG is readable anywhere. */
function onGrey(img: NativeImage): NativeImage {
  const { width, height } = img.getSize()
  const bm = img.toBitmap()
  const out = Buffer.alloc(bm.length)
  const bg = [0x8c, 0x8a, 0x94]
  for (let i = 0; i < bm.length; i += 4) {
    const a = bm[i + 3]! / 255
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.round(bm[i + c]! + bg[c]! * (1 - a))) // premultiplied
    out[i + 3] = 255
  }
  return nativeImage.createFromBitmap(out, { width, height })
}

async function shot(win: BrowserWindow, name: string, rect?: Rectangle, grey = true): Promise<void> {
  const img = rect ? await win.webContents.capturePage(rect) : await win.webContents.capturePage()
  writeFileSync(join(CAPTURE_DIR, `${name}.png`), (grey ? onGrey(img) : img).toPNG())
  log.log(`capture ${name}.png ${img.getSize().width}x${img.getSize().height}`)
}

/** A crop of the overlay around the cats and items, so the sprites are big enough to judge. */
async function closeUp(name: string): Promise<void> {
  const r = await report()
  const xs = [r.cat.mode !== 'away' ? r.cat.x : null, r.visitor?.x ?? null, ...r.items.map((i) => i.x)].filter(
    (x): x is number => x !== null
  )
  const size = r.size
  if (xs.length === 0) return shot(overlay!, name)
  const b = overlay!.getBounds()
  const lo = Math.max(0, Math.min(...xs) - size * 0.6)
  const hi = Math.min(b.width, Math.max(...xs) + size * 1.6)
  return shot(overlay!, name, {
    x: Math.round(lo),
    y: 0,
    width: Math.round(Math.max(size * 3, hi - lo)),
    height: b.height
  })
}

/** The intro, the invite question and every settings tab, in one theme. */
async function captureWindows(sfx: string): Promise<void> {
  // first run: the three steps (DOM clicks inside the page, no real mouse)
  openIntro()
  await new Promise<void>((r) => introWin!.webContents.once('did-finish-load', () => r()))
  await sleep(1800)
  await shot(introWin!, `intro-1-meet${sfx}`, undefined, false)
  for (const [n, name] of [
    [2, 'intro-2-cat'],
    [3, 'intro-3-friends']
  ] as const) {
    await introWin!.webContents.executeJavaScript("document.getElementById('next').click()")
    await sleep(700)
    if (n === 2) {
      await introWin!.webContents.executeJavaScript('document.querySelector(\'button[data-coat="lilac"]\').click()')
      await sleep(600)
    }
    await shot(introWin!, `${name}${sfx}`, undefined, false)
  }
  introWin!.destroy()
  introWin = null

  // an invite link: the question, never the action
  offerInvite('otter-comet-42')
  await new Promise<void>((r) => inviteWin!.webContents.once('did-finish-load', () => r()))
  await sleep(1000)
  await shot(inviteWin!, `invite-confirm${sfx}`, undefined, false)
  inviteWin!.destroy()
  inviteWin = null
  inviteCode = null

  // settings, every tab; quiet hours on to show their row, then the danger zone's confirmation
  openSettings()
  await new Promise<void>((r) => settingsWin!.webContents.once('did-finish-load', () => r()))
  await sleep(1500)
  update({ ...settings(), quietEnabled: true })
  for (const tab of ['cat', 'friends', 'preferences', 'about']) {
    await settingsWin!.webContents.executeJavaScript(`window.__showTab(${JSON.stringify(tab)})`)
    await sleep(500)
    await shot(settingsWin!, `settings-${tab}${sfx}`, undefined, false)
    if (tab === 'friends') {
      await settingsWin!.webContents.executeJavaScript("document.querySelector('.send-sign')?.click()")
      await sleep(300)
      await shot(settingsWin!, `settings-friends-signs${sfx}`, undefined, false)
    }
    if (tab === 'preferences') {
      await settingsWin!.webContents.executeJavaScript(
        "document.getElementById('reminderList').previousElementSibling.previousElementSibling.scrollIntoView()"
      )
      await sleep(300)
      await shot(settingsWin!, `settings-reminders${sfx}`, undefined, false)
    }
    if (tab === 'preferences') {
      await settingsWin!.webContents.executeJavaScript(
        "document.getElementById('quietBox').scrollIntoView({ block: 'center' })"
      )
      await sleep(300)
      await shot(settingsWin!, `settings-preferences-quiet${sfx}`, undefined, false)
    }
  }
  await settingsWin!.webContents.executeJavaScript("document.getElementById('deleteAll').click()")
  await sleep(300)
  await settingsWin!.webContents.executeJavaScript(
    "document.getElementById('confirm').scrollIntoView({ block: 'end' })"
  )
  await sleep(300)
  await shot(settingsWin!, `settings-about-danger${sfx}`, undefined, false)
  // an honest connection state: point at a random port nothing listens on
  const deadPort = 40_000 + Math.floor(Math.random() * 20_000)
  await settingsWin!.webContents.executeJavaScript("document.getElementById('confirmNo').click()")
  update({ ...settings(), quietEnabled: false, friendsSource: 'relay', relayAddress: `127.0.0.1:${deadPort}` })
  await sleep(2500)
  await settingsWin!.webContents.executeJavaScript('window.__showTab("friends")')
  await sleep(500)
  await shot(settingsWin!, `settings-friends-reconnecting${sfx}`, undefined, false)
  log.log(`capture: tray tooltip while offline: ${JSON.stringify(connectionLine())}`)
  update({ ...settings(), friendsSource: 'supabase', relayAddress: '127.0.0.1:8787' })
  settingsWin!.destroy()
  settingsWin = null
}

async function runCapture(): Promise<void> {
  mkdirSync(CAPTURE_DIR, { recursive: true })
  while (!overlayReady) await sleep(100)
  update({ ...settings(), hidden: false, wander: true })
  await sleep(3000)
  await shot(overlay!, 'overlay-idle-full')
  await closeUp('overlay-idle')

  if (CAPTURE_UI) {
    for (const theme of ['light', 'dark'] as const) {
      nativeTheme.themeSource = theme
      await sleep(300)
      await captureWindows(`-${theme}`)
    }
    nativeTheme.themeSource = 'system'
    log.log('capture done')
    app.quit()
    return
  }
  // a friend's sign, then a reminder your own cat holds
  sim.startIncomingSign(DEMO_FRIEND)
  await sleep(9000)
  await shot(overlay!, 'sign-from-friend')
  toWorld({
    type: 'homeSign',
    sign: { id: 'water', title: 'drink water', sub: 'Biscuit says', buttons: REMINDER_BUTTONS, ms: null }
  })
  await sleep(9000)
  await shot(overlay!, 'reminder')
  toWorld({ type: 'clearHomeSign', id: 'water' })

  await captureWindows('')

  // a friend visits: paw prints, a knock, a theft
  log.log(`capture: incoming visit ${friendVisits(DEMO_FRIEND)}`)
  await sleep(4000)
  await closeUp('visit-1-arrive')
  await waitFor((r) => r.items.some((i) => i.phase === 'fallen'), 9000)
  await sleep(500)
  await closeUp('visit-2-knocked')
  await shot(overlay!, 'visit-2-knocked-full')
  const carrying = await waitFor((r) => !!r.visitor?.carrying, 10_000)
  await sleep(600)
  await closeUp('visit-3-stealing')
  if (carrying.visitor?.carrying) {
    overlay!.webContents.send(CH.overlayDev, 'shoo')
    await sleep(350)
    await closeUp('visit-4-shooed')
    await sleep(1500)
    await closeUp('visit-5-dropped')
  }
  await waitFor((r) => r.visitor === null, 15_000)

  // your cat visits the demo friend and comes home
  log.log(`capture: send cat ${sendCat(DEMO_FRIEND)}`)
  await waitFor((r) => r.cat.mode === 'away', 20_000)
  await shot(overlay!, 'away-empty-floor-full')
  await waitFor((r) => r.cat.mode === 'return', 20_000)
  await sleep(900)
  await closeUp('home-1-returning')
  await waitFor((r) => r.cat.mode !== 'return', 15_000)
  await sleep(700)
  await closeUp('home-2-dropped')
  const final = await report()
  writeFileSync(join(CAPTURE_DIR, 'capture-report.json'), JSON.stringify(final, null, 2))
  log.log('capture done')
  app.quit()
}

// =====================================================================================
// --selftest: checks from the app's own state and read-only Win32 queries.
// It never moves or clicks the mouse and never opens or closes other programs.
// =====================================================================================
function win32Check(win: BrowserWindow): Promise<Record<string, unknown>> {
  const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0).toString()
  return new Promise((resolve) => {
    const ps = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        // PowerShell cannot read inside an asar, so the script is unpacked next to it
        join(ROOT.replace(/app\.asar$/, 'app.asar.unpacked'), 'static', 'win32-check.ps1'),
        '-Hwnd',
        hwnd,
        '-Name',
        APP_NAME
      ],
      { windowsHide: true }
    )
    let out = ''
    ps.stdout.on('data', (d) => {
      out += String(d)
    })
    ps.stderr.on('data', (d) => log.log(`win32-check stderr: ${String(d).slice(0, 300)}`))
    const kill = setTimeout(() => ps.kill(), 30_000)
    ps.on('close', () => {
      clearTimeout(kill)
      try {
        resolve(JSON.parse(out.trim().split('\n').pop() ?? '{}') as Record<string, unknown>)
      } catch {
        resolve({ error: out.slice(0, 300) })
      }
    })
  })
}

async function cpuSample(
  ms: number
): Promise<{ cpuPercentTotal: number; perProcess: { type: string; cpu: number; mb: number }[]; workingSetMB: number }> {
  app.getAppMetrics() // resets the per-process cpu counters
  await sleep(ms)
  const m = app.getAppMetrics()
  const perProcess = m.map((p) => ({
    type: p.type,
    cpu: Math.round(p.cpu.percentCPUUsage * 100) / 100,
    mb: Math.round(p.memory.workingSetSize / 1024)
  }))
  return {
    cpuPercentTotal: Math.round(perProcess.reduce((a, p) => a + p.cpu, 0) * 100) / 100,
    perProcess,
    workingSetMB: perProcess.reduce((a, p) => a + p.mb, 0)
  }
}

async function runSelftest(): Promise<void> {
  mkdirSync(CAPTURE_DIR, { recursive: true })
  const results: { check: string; pass: boolean | null; detail: string }[] = []
  const add = (check: string, pass: boolean | null, detail: string): void => {
    results.push({ check, pass, detail })
    log.log(`SELFTEST ${pass === null ? 'INFO' : pass ? 'PASS' : 'FAIL'} ${check}: ${detail}`)
  }
  while (!overlayReady) await sleep(100)
  update({ ...settings(), hidden: false })
  await sleep(3000)
  const o = overlay!
  const b = o.getBounds()
  const wa = screen.getPrimaryDisplay().workArea
  add('overlay visible', o.isVisible(), `isVisible=${o.isVisible()}`)
  add('always on top (Electron flag)', o.isAlwaysOnTop(), `isAlwaysOnTop=${o.isAlwaysOnTop()}`)
  add('not focusable', !o.isFocusable(), `isFocusable=${o.isFocusable()}`)
  add(
    'spans the work area width',
    b.x === wa.x && b.width === wa.width,
    `overlay x=${b.x} w=${b.width}, work area x=${wa.x} w=${wa.width}`
  )
  add(
    'floor on the work area bottom',
    b.y + floorY === wa.y + wa.height,
    `floor y=${b.y + floorY}, work area bottom=${wa.y + wa.height}`
  )
  add(
    'strip inside the work area (never over the taskbar, clock or tray)',
    b.x >= wa.x && b.y >= wa.y && b.x + b.width <= wa.x + wa.width && b.y + b.height <= wa.y + wa.height,
    `strip ${b.x},${b.y} ${b.width}x${b.height}, work area ${wa.x},${wa.y} ${wa.width}x${wa.height}`
  )
  const r = await report()
  add(
    'cat drawn',
    r.frames > 0 && r.cat.mode !== 'away',
    `frames drawn=${r.frames}, mode=${r.cat.mode}, x=${r.cat.x}, size=${r.size}`
  )
  add('click-through by default', ignoring === !r.hit, `ignoring mouse=${ignoring}, cursor over a sprite=${r.hit}`)

  const w = await win32Check(o)
  writeFileSync(join(CAPTURE_DIR, 'win32-check.json'), JSON.stringify(w, null, 2))
  add('WS_EX_TOPMOST set', w.topmost === true, `exstyle=0x${Number(w.exstyle ?? 0).toString(16)}`)
  add(
    'WS_EX_TOOLWINDOW set, WS_EX_APPWINDOW clear (no taskbar or Alt+Tab entry by style)',
    w.toolwindow === true && w.appwindow === false,
    `toolwindow=${w.toolwindow}, appwindow=${w.appwindow}`
  )
  add(
    'WS_EX_NOACTIVATE set (never takes focus)',
    w.noactivate === true,
    `noactivate=${w.noactivate}, foreground is overlay=${w.fgIsMe}`
  )
  add(
    'WS_EX_TRANSPARENT set while the cursor is off the cat (OS-level click-through)',
    ignoring ? w.transparent === true : null,
    `transparent=${w.transparent}, ignoring=${ignoring}`
  )
  add(
    'above the foreground window in z-order',
    typeof w.zIndex === 'number' &&
      typeof w.fgZIndex === 'number' &&
      (w.zIndex as number) >= 0 &&
      ((w.fgZIndex as number) < 0 || (w.zIndex as number) < (w.fgZIndex as number)),
    `overlay z=${w.zIndex}, foreground z=${w.fgZIndex}`
  )
  const buttons = Array.isArray(w.taskbarButtons) ? (w.taskbarButtons as string[]) : []
  if (w.taskbarError || buttons.length === 0) {
    add(
      'no taskbar button (UI Automation)',
      null,
      `could not read the taskbar: ${String(w.taskbarError ?? 'no buttons found')}`
    )
  } else {
    const mine = buttons.filter((n) => n && (n.includes(APP_NAME) || n.toLowerCase().includes('electron')))
    add(
      'no taskbar button (UI Automation)',
      mine.length === 0,
      `${buttons.length} taskbar buttons read; matching "${APP_NAME}" or "electron": ${JSON.stringify(mine)}`
    )
  }

  const idle = await cpuSample(20_000)
  add(
    'idle CPU and memory over 20 s (info)',
    null,
    `total cpu ${idle.cpuPercentTotal}% (sum over processes), working set ${idle.workingSetMB} MB; ${idle.perProcess.map((p) => `${p.type} ${p.cpu}% ${p.mb}MB`).join(', ')}`
  )
  friendVisits(DEMO_FRIEND)
  const busy = await cpuSample(15_000)
  add(
    'CPU during a simulated visit over 15 s (info)',
    null,
    `total cpu ${busy.cpuPercentTotal}%, working set ${busy.workingSetMB} MB`
  )
  const r2 = await report()
  add(
    'visit ran',
    r2.items.length > 0 || r2.visitor !== null,
    `visitor=${JSON.stringify(r2.visitor)}, items=${r2.items.map((i) => `${i.item}:${i.phase}`).join(' ')}`
  )

  const failed = results.filter((x) => x.pass === false)
  writeFileSync(
    join(CAPTURE_DIR, 'selftest.json'),
    JSON.stringify({ when: new Date().toISOString(), results, idle, busy }, null, 2)
  )
  log.log(`SELFTEST SUMMARY ${results.length} checks, ${failed.length} failed`)
  cleanup()
  app.exit(failed.length ? 1 : 0)
}

// =====================================================================================
// --capture-relay: the end-to-end check against a running relay with bots.
// Writes the cat's relay friend code to captures/relay-code.txt so the bots can befriend it,
// accepts their requests (check runs only; a person clicks Accept), waits for a bot to visit,
// and saves screenshots of the visit and of a trip to a bot.
// =====================================================================================
async function runCaptureRelay(): Promise<void> {
  mkdirSync(CAPTURE_DIR, { recursive: true })
  while (!overlayReady) await sleep(100)
  update({ ...settings(), hidden: false, wander: true })
  const r = relay
  if (!r) throw new Error('friends source is not relay; write the settings override first')
  const t0 = Date.now()
  while (r.status.state !== 'connected' && Date.now() - t0 < 30_000) await sleep(200)
  if (r.status.state !== 'connected') throw new Error(`relay not connected: ${JSON.stringify(r.status)}`)
  writeFileSync(join(CAPTURE_DIR, 'relay-code.txt'), r.code ?? '')
  log.log(`capture-relay: my code ${r.code}`)

  // accept friend requests as they come in, until a bot cat is on screen
  let visitor: Report['visitor'] = null
  const t1 = Date.now()
  while (Date.now() - t1 < 180_000) {
    await r.refresh()
    for (const f of r.friends.filter((x) => x.kind === 'incoming')) {
      log.log(`capture-relay: accepting ${f.code} (${f.name}): ${await r.respond(f.id, 'accept')}`)
    }
    visitor = (await report()).visitor
    if (visitor) break
    await sleep(1000)
  }
  if (!visitor) throw new Error('no bot visited within 180 s')
  openSettings()
  await new Promise<void>((res) => settingsWin!.webContents.once('did-finish-load', () => res()))
  await sleep(1200)
  await settingsWin!.webContents.executeJavaScript('window.__showTab("friends")')
  await sleep(400)
  await shot(settingsWin!, 'relay-settings-friends', undefined, false)
  settingsWin!.close()

  let n = 0
  let shooed = false
  const t2 = Date.now()
  while (Date.now() - t2 < 40_000) {
    const rep = await report()
    if (!rep.visitor) break
    await closeUp(`relay-visit-${++n}`)
    if (!shooed && rep.visitor.carrying) {
      shooed = true
      overlay!.webContents.send(CH.overlayDev, 'shoo')
      await sleep(350)
      await closeUp(`relay-visit-${++n}-shooed`)
    }
    await sleep(2500)
  }
  await shot(overlay!, 'relay-after-visit-full')

  // your cat visits an online bot
  await r.refresh()
  const online = r.friends.filter((f) => f.kind === 'friend' && f.online)
  if (online[0]) {
    await waitFor((x) => x.visitor === null, 20_000)
    log.log(`capture-relay: trip to ${online[0].code}: ${sendCat(online[0].code)}`)
    const away = await waitFor((x) => x.cat.mode === 'away', 25_000)
    if (away.cat.mode === 'away') {
      const back = await waitFor((x) => x.cat.mode === 'return', 40_000)
      if (back.cat.mode === 'return') {
        await sleep(900)
        await closeUp('relay-trip-returning')
        await waitFor((x) => x.cat.mode !== 'return', 15_000)
        await sleep(600)
        await closeUp('relay-trip-home')
      }
    } else log.log(`capture-relay: the trip did not start (${away.cat.mode})`)
  }
  writeFileSync(
    join(CAPTURE_DIR, 'relay-report.json'),
    JSON.stringify(
      {
        report: await report(),
        friends: r.friends.map((f) => ({ code: f.code, kind: f.kind, online: f.online, name: f.name })),
        dropped: session.dropped,
        rateLimited: session.rateLimited
      },
      null,
      2
    )
  )
  log.log('capture-relay done')
  app.quit()
}
