// Electron main process: windows, tray, settings file, friends session, cursor polling, and the
// --capture / --selftest checks. No telemetry; the only network traffic is the friends layer's and
// the look for a new version on GitHub (updates.ts).

import {
  app,
  BrowserWindow,
  dialog,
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
import { autoUpdater } from 'electron-updater'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { APP_NAME, APP_VERSION, LICENSE_LINE, PRIVACY_DETAIL, PRIVACY_TITLE } from '../brand'
import type { WorldCommand } from '../behaviour/world'
import { FriendsSession } from '../friends/session'
import { DEMO_FRIEND, DEMO_ROWS, LocalSimulator } from '../friends/simulator'
import { AutoVisits } from '../friends/autoVisits'
import { RelayTransport, type RelayFriend as TransportFriend } from '../friends/relay/transport'
import { SupabaseTransport, type RestoredCat } from '../friends/supabase'
import { Chat, NO_CHAT, keepOpen, type OpenChat } from '../friends/chat'
import { ChatLog } from '../friends/chatLog'
import { NO_CAT_NAME, SOMEBODY, labelOf, tagOf, whoOf, type Names } from '../friends/names'
import { BlockSync } from '../friends/blocks'
import { followCodes, noteMoves, serverOf } from '../friends/codes'
import { Secrets } from './secrets'
import { DEFAULT_APPEARANCE, formatRecoveryKey, normalizeCode, shownName, type Appearance } from '@stray/protocol'
import { realClock, type ChatIn, type FriendsTransport, type Me } from '../friends/transport'
import { MOVED } from '../friends/moved'
import {
  addFriend,
  addLoot,
  allowsVisits,
  applyPatch,
  blockCode,
  moveCodes,
  redactSettings,
  removeFriend,
  reportCode,
  resetCat,
  setAllowVisits,
  setNickname,
  SIZES,
  unblockCode,
  type ReportReason,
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
  parseChatRetry,
  parseChatSend,
  parseCodeArg,
  parseHit,
  parseInviteAnswer,
  parseKeyArg,
  parseNothing,
  parseNickname,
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
  chatWindowOptions,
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
import type {
  AddFriendReply,
  ChatFriend,
  ChatView,
  IntroState,
  InviteResult,
  OverlayInit,
  RestoreReply,
  UpdateView
} from '../shared'
import type { Consent } from '../friends/session'
import type { RelayFriend, RelayView } from '../shared'
import { Logger } from './log'
import { FIRST_CHECK, TICK_EVERY, Updates, updateKind } from './updates'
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
let chatWin: BrowserWindow | null = null
/** the conversation the messages window shows, and the sign being answered in it */
let openTalk: OpenChat = NO_CHAT
let chatAbout: SignId | null = null
let secrets: Secrets
let chatLog: ChatLog
let chat: Chat
const blockSync = new BlockSync()
/** the code the invite window is asking about, until answered */
let inviteCode: string | null = null
/** an invite that arrived while the intro was open or the app was still starting */
let waitingInvite: string | null = null
let booted = false
let quitting = false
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
/** null in a dev or check run */
let updates: Updates | null = null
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
      icon: trayIcon(),
      room: screen.getPrimaryDisplay().workAreaSize.height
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
    if (quitting) {
      // the other windows are gone already: only write it down
      store.save({ ...settings(), introDone: true })
      return
    }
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
    notify(
      names.has(code)
        ? `You blocked ${nameOf(code)}. Unblock them in Settings, Friends to add them.`
        : 'You blocked whoever this invite is from. Unblock them in Settings, Friends to add them.'
    )
    return
  }
  if (s.friends.some((f) => f.code === code) || relay?.isFriend(code)) {
    notify(`You are already friends with ${nameOf(code)}.`)
    return
  }
  // a second click on a link must not look like nothing happened: bring up whatever is in the way
  if (inviteWin && !inviteWin.isDestroyed()) {
    log.log('invite ignored: a question is already open')
    inviteWin.show()
    inviteWin.focus()
    return
  }
  if (!s.introDone || (introWin && !introWin.isDestroyed())) {
    waitingInvite = code
    introWin?.show()
    introWin?.focus()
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
  pushChat()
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
  } else if (
    prev.catName !== s.catName ||
    prev.personName !== s.personName ||
    prev.coat !== s.coat ||
    prev.accessory !== s.accessory
  )
    void relay?.updateMe(me())
  if (prev.chat !== s.chat) chat.tellServer()
  if (prev.autoUpdate !== s.autoUpdate) updates?.switched()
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

/** What to call a friend in a sentence: "Niket (Biscuit)". Never the code, see friends/names.ts. */
function nameOf(code: string): string {
  return friendRows().find((f) => f.code === code)?.label ?? names.get(code) ?? SOMEBODY
}
/** What the name tag of their cat says: "Niket's Biscuit". `cat` is the name it came with just now. */
function catTagOf(code: string, cat: unknown): string {
  const f = friendRows().find((x) => x.code === code)
  return tagOf({ cat: shownName(cat), person: f?.who ?? '', nick: '' })
}

function sendCat(code: string): string {
  const r = session.visitFriend(code)
  if (r === 'busy') notify('A visit is already going on.')
  if (r === 'offline') notify(`${nameOf(code)} is offline.`)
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
  if (r === 'maybe') notify(`Sent, but ${nameOf(code)} looks offline. A sign is not kept for later, a message is.`)
  else if (r !== 'sent') notify(r === 'offline' ? `${nameOf(code)} is offline.` : 'Not a friend yet.')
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
  toWorld({
    type: 'homeSign',
    sign: { id: r.id, title: r.text, sub: `${settings().catName} says`, buttons: REMINDER_BUTTONS, ms: null }
  })
  log.log('reminder delivered')
}

function onReply(code: string, reply: ReplyId): void {
  // the cat holds the answer up. When it cannot (a reminder is up, or it is out, hidden or paused), say it
  // in a pop-up: an answer is not kept anywhere else
  if (showing || session.trip || paused || hiddenNow()) notify(`${nameOf(code)} says: ${REPLY_TEXT[reply]}`)
  else
    toWorld({
      type: 'homeSign',
      sign: { id: 'reply', title: REPLY_TEXT[reply], sub: `${nameOf(code)} says`, buttons: [], ms: 8000 }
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

/** Windows reads a single & in a menu label as "underline the next letter"; names may hold one. */
const inMenu = (text: string): string => text.replaceAll('&', '&&')

/** What you can ask your cat to do: the same list on the cat and in the tray. */
function catActions(): MenuItemConstructorOptions[] {
  const friends = friendCodes()
  const none: MenuItemConstructorOptions[] = [{ label: 'No friends yet', enabled: false }]
  return [
    { label: 'Come here', click: comeHere },
    { label: 'Sit and stay', click: () => toWorld({ type: 'catSit' }) },
    { label: 'Pet', click: () => toWorld({ type: 'catPet' }) },
    { label: 'Sleep now', click: () => toWorld({ type: 'catSleep' }) },
    { type: 'separator' },
    {
      label: 'Message',
      submenu: friends.length
        ? friends.map((c) => ({ label: inMenu(nameOf(c)) + unreadMark(c), click: () => openChat(c) }))
        : none
    },
    {
      label: 'Send a sign to',
      submenu: friends.length
        ? friends.map((c) => ({
            label: inMenu(nameOf(c)),
            submenu: SIGNS.map((sign) => ({ label: SIGN_TEXT[sign], click: () => sayTo(c, sign) }))
          }))
        : none
    },
    {
      label: 'Send your cat to visit',
      submenu: friends.length ? friends.map((c) => ({ label: inMenu(nameOf(c)), click: () => void sendCat(c) })) : none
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
  const unread = friendCodes().reduce((n, c) => n + chatLog.unread(c), 0)
  tray.setToolTip(
    `${s.catName} (${APP_NAME}): ${stateText()}\n${connectionLine()}` + (unread ? `\n${unread} unread` : '')
  )
  const items: MenuItemConstructorOptions[] = [
    { label: `Open ${APP_NAME}`, click: openSettings },
    ...(unread ? [{ label: `Messages (${unread} unread)`, click: () => openChat() }] : []),
    { type: 'separator' },
    // a status line, never a button
    { label: d.label ?? inMenu(`${s.catName} is ${stateText()}`), enabled: false },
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
    ...(updates?.version && updates.view().kind === 'installed'
      ? [{ label: `Restart to update to ${updates.version}`, click: () => void restartToUpdate() }]
      : []),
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

// ---------- updates ----------
function startUpdates(): void {
  const kind = updateKind(app.isPackaged, CHECK_RUN, process.execPath)
  if (kind === 'off') return
  updates = new Updates({
    updater: autoUpdater,
    kind,
    on: () => settings().autoUpdate,
    busy: () => session.busy(),
    now: () => Date.now(),
    log: (t) => log.log(t),
    changed: showUpdate
  })
  intervals.push(setTimeout(() => void updates?.tick(), FIRST_CHECK))
  intervals.push(setInterval(() => void updates?.tick(), TICK_EVERY))
}

function updateView(): UpdateView {
  return updates?.view() ?? { kind: 'off', version: null }
}

function showUpdate(): void {
  const v = updateView()
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(CH.settingsUpdate, v)
  buildTrayMenu()
  // one pop-up for each version, and not while the person wants quiet
  if (!v.version || v.version === settings().updateTold || dnd().active) return
  store.save({ ...settings(), updateTold: v.version })
  notify(
    v.kind === 'installed'
      ? `${APP_NAME} ${v.version} is ready. It installs when you quit, or now: right-click the tray icon, "Restart to update".`
      : `${APP_NAME} ${v.version} is out. Settings, About has the download link.`
  )
}

function restartToUpdate(): 'ok' | 'busy' | 'none' {
  const r = updates?.restart() ?? 'none'
  if (r === 'busy') notify('A visit is going on. Restart when it is over.')
  return r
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
      person: s.personName,
      appearance
    }
  return { userId: s.localId!, code: s.friendCode!, name: s.catName, person: s.personName, appearance }
}

/** What each window was last sent. The friends list is read every 15 s and is nearly always the same. */
const lastSent = { relay: '', chat: '' }
function isNews(what: keyof typeof lastSent, view: unknown): boolean {
  const now = JSON.stringify(view)
  if (now === lastSent[what]) return false
  lastSent[what] = now
  return true
}

function pushRelay(): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    const view = relayView()
    if (isNews('relay', view)) settingsWin.webContents.send(CH.settingsRelay, view)
  }
  pushChat()
  buildTrayMenu()
}

/** The friends as the pages and menus show them. A check run has no server, so it shows made-up ones. */
function friendRows(): RelayFriend[] {
  const rows = relay ? relay.friends : CHECK_RUN ? DEMO_ROWS : []
  // only what the pages show: no user ids
  return rows.map((f) => {
    const n: Names = { cat: f.name, person: f.person, nick: settings().nicknames[f.code] ?? '' }
    return {
      id: f.id,
      kind: f.kind,
      code: f.code,
      name: f.name || NO_CAT_NAME,
      who: whoOf(n),
      nick: n.nick,
      label: labelOf(n),
      online: f.online,
      coat: f.appearance.coat,
      accessory: f.appearance.accessory,
      unread: chatLog.unread(f.code)
    }
  })
}

function relayView(): RelayView {
  const demo: RelayView['status'] = CHECK_RUN ? { state: 'connected', code: 'biscuit-comet-23' } : { state: 'idle' }
  return {
    status: relay?.status ?? demo,
    friends: friendRows(),
    code: relay ? (relay.code ?? settings().relayCode) : CHECK_RUN ? 'biscuit-comet-23' : null,
    canRestore: relay ? relay.kind === 'supabase' && relay.chatReady : CHECK_RUN,
    // saving the new cat's key means the person has moved on
    signInLost: secrets.signInLost && !settings().keySaved,
    canName: relay ? relay.namesReady : CHECK_RUN,
    trip: session?.trip ?? null
  }
}

// ---------- messages ----------
function unreadMark(code: string): string {
  const n = chatLog.unread(code)
  return n ? ` (${n} unread)` : ''
}

const server = (): string => serverOf(relay?.kind ?? 'sim', settings().relayAddress)

function chatFriends(): ChatFriend[] {
  return friendRows()
    .filter((f) => f.kind === 'friend')
    .map(({ id, code, name, who, label, online, coat, accessory, unread }) => ({
      id: `${server()}:${id}`,
      code,
      name: who || name,
      label,
      online,
      coat,
      accessory,
      unread
    }))
}

function chatView(): ChatView {
  const friends = chatFriends()
  const online = relay ? relay.status.state === 'connected' : CHECK_RUN
  openTalk = keepOpen(openTalk, friends, online && (relay?.listed ?? true))
  if (openTalk.gone) chatAbout = null
  return {
    friends,
    open: openTalk.code,
    gone: openTalk.gone ? { id: openTalk.id, name: openTalk.name } : null,
    about: chatAbout,
    entries: openTalk.code ? [...chatLog.entries(openTalk.code)] : [],
    state: !settings().chat ? 'off' : !online ? 'offline' : !chat.ready ? 'unavailable' : 'ok'
  }
}

/** Being looked at: open, on this friend and in front. */
function chatSeen(code: string): boolean {
  return !!chatWin && !chatWin.isDestroyed() && chatWin.isFocused() && openTalk.code === code
}

function pushChat(): void {
  if (!chatWin || chatWin.isDestroyed()) return
  const view = chatView()
  if (isNews('chat', view)) chatWin.webContents.send(CH.chatChanged, view)
}

/** Somebody picked this friend. The name is for when they turn out to have left. */
function showTalk(from: string): void {
  const code = codeNow(from)
  openTalk = { ...NO_CHAT, code, name: names.get(code) ?? '' }
}

function openChat(code?: string, about: SignId | null = null): void {
  if (code) {
    showTalk(code)
    chatAbout = about
  }
  if (chatWin && !chatWin.isDestroyed()) {
    pushChat()
    chatWin.show()
    chatWin.focus()
    if (openTalk.code) chat.read(openTalk.code)
    return
  }
  chatWin = new BrowserWindow(
    chatWindowOptions({
      preload: join(ROOT, 'dist', 'preloadChat.js'),
      packaged: app.isPackaged,
      dark: nativeTheme.shouldUseDarkColors,
      title: 'Messages',
      icon: trayIcon()
    })
  )
  chatWin.setMenuBarVisibility(false)
  chatWin.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') log.log(`messages: ${e.message}`)
  })
  chatWin.once('ready-to-show', () => {
    if (CHECK_RUN) chatWin?.showInactive()
    else chatWin?.show()
  })
  chatWin.on('focus', () => {
    if (openTalk.code) chat.read(openTalk.code)
  })
  chatWin.on('closed', () => {
    chatWin = null
    openTalk = NO_CHAT
    chatAbout = null
  })
  void chatWin.loadURL(PAGE_URL.chat)
}

/** The friend's cat walks in with the message, unless you asked for quiet. It is in Messages either way. */
function onChatArrived(code: string, messages: ChatIn[]): void {
  log.log(`messages: ${messages.length} new from ${code}`)
  if (chatSeen(code)) return chat.read(code)
  const f = friendRows().find((x) => x.code === code)
  if (!f || paused || hiddenNow() || dnd().active || !allowsVisits(settings(), code)) return
  toWorld({
    type: 'noteArrive',
    id: `note:${code}`,
    text: messages[messages.length - 1]!.text,
    look: { name: catTagOf(code, f.name), coat: f.coat, accessory: f.accessory }
  })
}

// ---------- the recovery key ----------
function onRestored(cat: RestoredCat): void {
  log.log('a cat came back with its recovery key')
  secrets.catFound()
  update({
    ...settings(),
    catName: cat.name,
    personName: cat.person,
    coat: cat.appearance.coat,
    accessory: cat.appearance.accessory,
    relayCode: cat.code,
    // whoever has just used the key has it
    keySaved: true
  })
}

async function restoreCat(key?: string): Promise<RestoreReply> {
  if (relay?.kind !== 'supabase') return 'unavailable'
  // the intro can ask before the first connection is up
  for (let i = 0; i < 20 && relay.status.state === 'connecting'; i++) await sleep(500)
  const r = await relay.restore(key)
  log.log(`recovery key: ${r}`)
  pushRelay()
  return r
}

function shownKey(): string | null {
  const key = relay?.kind === 'supabase' ? relay.recoveryKey() : CHECK_RUN ? '0123456789abcdefghjkmnpqrstv' : null
  return key && formatRecoveryKey(key)
}

async function saveKey(): Promise<'saved' | 'cancelled' | 'failed'> {
  const key = shownKey()
  if (!key || !settingsWin) return 'failed'
  const r = await dialog.showSaveDialog(settingsWin, {
    title: 'Save the recovery key',
    defaultPath: join(app.getPath('documents'), 'Stray recovery key.txt'),
    filters: [{ name: 'Text', extensions: ['txt'] }]
  })
  if (r.canceled || !r.filePath) return 'cancelled'
  try {
    writeFileSync(
      r.filePath,
      [
        `Recovery key for your Stray cat (${settings().catName})`,
        '',
        key,
        '',
        'It brings your cat and your friends list back after a reinstall or on another computer:',
        'Settings, Preferences, "I have a key".',
        'Whoever has this key can take your cat. Do not send it to anyone.',
        ''
      ].join('\r\n')
    )
  } catch (e) {
    log.log(`recovery key: not saved (${(e as NodeJS.ErrnoException).code ?? 'error'})`)
    return 'failed'
  }
  update({ ...settings(), keySaved: true })
  return 'saved'
}

/** The cat lives on another computer now and stays there: this one gets a new cat without friends. */
function startNewCat(): void {
  secrets.wipeIdentity()
  chatLog.clear()
  store.save({ ...settings(), relayCode: null, keySaved: false })
  startFriends()
  pushSettings()
  pushRelay()
}

function supabase(): SupabaseTransport {
  return new SupabaseTransport({
    url: __STRAY_SUPABASE_URL__,
    publishableKey: __STRAY_SUPABASE_KEY__,
    storage: secrets.storage,
    keys: secrets.keys,
    onRestored,
    clock: realClock,
    rnd: Math.random,
    log: (t) => log.log(t),
    onCode: (code) => {
      if (settings().relayCode !== code) store.save({ ...settings(), relayCode: code })
    }
  })
}

/** Codes friends had since this start, to the ones they have now. */
const oldCodes = new Map<string, string>()
const codeNow = (code: string): string => oldCodes.get(code) ?? code
/** A code from a page: the page may not have heard yet that the friend changed theirs. */
function codeArg(arg: unknown): string | null {
  const code = parseCodeArg(arg)
  return code && codeNow(code)
}
/** What friends were last called in a sentence, by code. */
const names = new Map<string, string>()

/** Friends who changed their code keep their messages, their block and their visits switch here. */
function noteCodes(friends: readonly TransportFriend[]): void {
  for (const f of friends)
    names.set(f.code, labelOf({ cat: f.name, person: f.person, nick: settings().nicknames[f.code] ?? '' }))
  const s = settings()
  const { known, moves } = followCodes(s.knownCodes, server(), friends)
  if (known === s.knownCodes) return
  store.save(moveCodes({ ...s, knownCodes: known }, moves))
  if (moves.size === 0) return
  log.log(`${moves.size} friend(s) with a new code`)
  noteMoves(oldCodes, moves)
  session?.moveCodes(moves)
  if (openTalk.code) openTalk = { ...openTalk, code: moves.get(openTalk.code) ?? openTalk.code }
  try {
    chatLog.move(moves)
  } catch (e) {
    log.log(`messages: could not be stored under the new code (${(e as Error).message})`)
  }
  pushSettings()
}

/** (Re)builds the transport and session for the current friends source. */
function startFriends(): void {
  session?.stop()
  auto?.stop()
  chat.attach(null)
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
    transport = relay
  } else if (!CHECK_RUN) {
    relay = supabase()
    transport = relay
  } else transport = sim
  const port = relay
  const repeatBlocks = (): void => {
    if (port?.status.state === 'connected') void blockSync.run(port, settings().blocked)
  }
  port?.onStatus((st) => {
    if (st.state === 'connected') chat.tellServer()
    repeatBlocks()
    pushRelay()
  })
  port?.onFriends((friends) => {
    // before anything else looks at the list: everything here is filed under a friend's code
    if (port.status.state !== 'idle') noteCodes(friends)
    repeatBlocks()
    pushRelay()
  })
  chat.attach(relay ?? sim)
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
    // the cat coming home is visible on screen already; a trip that did not happen is not
    tell: notify,
    nameOf,
    tagOf: catTagOf,
    canWrite: () => settings().chat && chat.ready,
    onWrite: (code, about) => openChat(code, about),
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
      return c !== undefined && session.visitFriend(c, 'auto') === 'sent'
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
  const win = { overlay, settings: settingsWin, intro: introWin, invite: inviteWin, chat: chatWin }[page]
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
    if (we.type === 'note') {
      // the friend may have changed their code while the sign stood there
      const code = codeNow(we.id.replace(/^note:/, ''))
      if (we.action === 'open') openChat(code)
      else chat.read(code)
      return
    }
    log.log(`world: ${JSON.stringify(we)}`)
    session.onWorldEvent(we)
    // the friends page shows where your cat is
    if (we.type === 'catAway' || we.type === 'catHome') pushRelay()
  })
  onPage('overlay', CH.overlayMenu, (arg) => {
    if (parseNothing(arg) === null) {
      log.log('ipc refused: overlay:menu with a payload')
      return
    }
    showCatMenu()
  })
  handlePage('settings', CH.settingsGet, () => {
    lastSent.relay = ''
    return {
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
      relay: relayView(),
      update: updateView()
    }
  })
  handlePage('settings', CH.settingsRestart, (arg) => {
    noPayload(arg, CH.settingsRestart)
    return restartToUpdate()
  })
  handlePage('settings', CH.settingsMessage, (arg) => {
    openChat(parseCodeArg(arg) ?? bad(CH.settingsMessage))
    return 'ok'
  })
  handlePage('settings', CH.keyGet, (arg) => {
    noPayload(arg, CH.keyGet)
    return shownKey()
  })
  handlePage('settings', CH.keySave, (arg) => {
    noPayload(arg, CH.keySave)
    return saveKey()
  })
  handlePage('settings', CH.keyNew, async (arg) => {
    noPayload(arg, CH.keyNew)
    const key = relay?.kind === 'supabase' ? await relay.newKey() : null
    if (!key) return null
    update({ ...settings(), keySaved: false })
    return formatRecoveryKey(key)
  })
  handlePage('settings', CH.keyRestore, (arg) => restoreCat(parseKeyArg(arg) ?? bad(CH.keyRestore)))
  handlePage('settings', CH.catBringBack, (arg) => {
    noPayload(arg, CH.catBringBack)
    return restoreCat()
  })
  handlePage('settings', CH.catStartNew, (arg) => {
    noPayload(arg, CH.catStartNew)
    // only for a cat that is on another computer: this must not be a way to lose one
    if (relay?.status.state === 'failed' && relay.status.reason === MOVED) startNewCat()
    return 'ok'
  })
  handlePage('chat', CH.chatGet, (arg) => {
    noPayload(arg, CH.chatGet)
    lastSent.chat = ''
    return chatView()
  })
  handlePage('chat', CH.chatOpen, (arg) => {
    const code = codeArg(arg) ?? bad(CH.chatOpen)
    showTalk(code)
    chatAbout = null
    pushChat()
    chat.read(code)
    return 'ok'
  })
  handlePage('chat', CH.chatSend, (arg) => {
    const a = parseChatSend(arg) ?? bad(CH.chatSend)
    const ok = chat.send(codeNow(a.code), a.text, a.about)
    if (ok) chatAbout = null
    pushChat()
    return ok
  })
  handlePage('chat', CH.chatRetry, (arg) => {
    const a = parseChatRetry(arg) ?? bad(CH.chatRetry)
    chat.retry(codeNow(a.code), a.key)
    return 'ok'
  })
  handlePage('chat', CH.chatClear, (arg) => {
    chat.forget(codeArg(arg) ?? bad(CH.chatClear))
    return 'ok'
  })
  handlePage('chat', CH.chatBlock, async (arg) => {
    await blockFriend(codeArg(arg) ?? bad(CH.chatBlock))
    return 'ok'
  })
  handlePage('chat', CH.chatReport, async (arg) => {
    const r = parseReport(arg) ?? bad(CH.chatReport)
    await reportFriend(codeNow(r.code), r.reason)
    return 'ok'
  })
  handlePage('chat', CH.chatTurnOn, (arg) => {
    noPayload(arg, CH.chatTurnOn)
    update({ ...settings(), chat: true })
    return 'ok'
  })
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
  handlePage('settings', CH.settingsReset, async (arg) => {
    await resetData((parseReset(arg) ?? bad(CH.settingsReset)).what)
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
  handlePage('intro', CH.introRestore, (arg) => restoreCat(parseKeyArg(arg) ?? bad(CH.introRestore)))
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
    const asked = inviteWin
    for (let i = 0; i < 40 && relay && relay.status.state !== 'connected'; i++) await sleep(500)
    // closed or cancelled while waiting: that is a no
    if (!asked || asked.isDestroyed()) return { ok: false, message: '' }
    const res = await addFriendCode(code, CH.inviteAnswer)
    log.log(`invite answered yes: ${res.ok ? 'ok' : res.reason}`)
    return { ok: res.ok, message: addFriendMessage(res, relay !== null) }
  })
  handlePage('settings', CH.settingsSet, (arg) => {
    const patch = parseSettingsPatch(arg) ?? bad(CH.settingsSet)
    update(applyPatch(settings(), patch))
    return redactSettings(settings())
  })
  handlePage('settings', CH.codeChange, async (arg) => {
    noPayload(arg, CH.codeChange)
    const r = relay ? await relay.changeCode() : 'unavailable'
    log.log(`friend code change: ${r}`)
    pushRelay()
    return r
  })
  handlePage('settings', CH.friendsAdd, (arg) => addFriendCode(arg, CH.friendsAdd))
  handlePage('settings', CH.friendsRemove, (arg) => {
    const code = parseCodeArg(arg) ?? bad(CH.friendsRemove)
    update(removeFriend(settings(), code))
    chat.forget(code)
    return redactSettings(settings())
  })
  handlePage('settings', CH.relayRespond, async (arg) => {
    const a = parseRespond(arg) ?? bad(CH.relayRespond)
    if (!relay) return 'bad_args'
    const code = relay.friends.find((f) => f.id === a.id)?.code
    const r = await relay.respond(a.id, a.action)
    // no longer friends: the messages go as well
    if (r === 'ok' && code && (a.action === 'remove' || a.action === 'block')) chat.forget(codeNow(code))
    return r
  })
  handlePage('settings', CH.relayRetry, () => {
    if (relay) {
      startFriends()
      pushRelay()
    }
    return 'ok'
  })
  handlePage('settings', CH.friendsVisit, (arg) => sendCat(codeArg(arg) ?? bad(CH.friendsVisit)))
  handlePage('settings', CH.friendsSign, (arg) => {
    const a = parseSignArg(arg) ?? bad(CH.friendsSign)
    return sayTo(codeNow(a.code), a.sign)
  })
  handlePage('settings', CH.friendsAllowVisits, (arg) => {
    const p = parsePrefs(arg) ?? bad(CH.friendsAllowVisits)
    const code = codeNow(p.code)
    update(setAllowVisits(settings(), code, p.allowVisits))
    if (!p.allowVisits) session.endVisitsWith(code)
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsNickname, (arg) => {
    const n = parseNickname(arg) ?? bad(CH.friendsNickname)
    update(setNickname(settings(), codeNow(n.code), n.name))
    // the lists, the menus and the conversation call them by the new name at once
    pushRelay()
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsBlock, async (arg) => {
    await blockFriend(codeArg(arg) ?? bad(CH.friendsBlock))
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsUnblock, async (arg) => {
    const c = codeArg(arg) ?? bad(CH.friendsUnblock)
    update(unblockCode(settings(), c))
    const row = relay?.friends.find((f) => f.code === c && f.kind === 'blocked')
    if (relay && row) await relay.respond(row.id, 'unblock')
    return redactSettings(settings())
  })
  handlePage('settings', CH.friendsReport, async (arg) => {
    const r = parseReport(arg) ?? bad(CH.friendsReport)
    await reportFriend(codeNow(r.code), r.reason)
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
  const win = overlay
  // Windows closes a menu on Escape or a click elsewhere only when its window is in front. The cat's
  // window never takes focus, so it may for as long as the menu is open.
  win.setFocusable(true)
  win.setSkipTaskbar(true)
  win.focus()
  Menu.buildFromTemplate([...catActions(), { type: 'separator' }, { label: 'Settings', click: openSettings }]).popup({
    window: win,
    callback: () => {
      if (win.isDestroyed()) return
      // hands the keyboard back, unless an item has just opened one of our windows
      if (win.isFocused()) win.blur()
      win.setFocusable(false)
    }
  })
}

/** Reset my cat / Delete all my data, after the in-window confirmation. */
async function resetData(what: 'cat' | 'all'): Promise<void> {
  if (what === 'cat') {
    update(resetCat(settings()))
    log.log('cat reset')
    return
  }
  // the server first: once the sign-in is gone here, nobody can ask for it any more
  // (also after a switch to a relay: the cat made on the first start is still on our server)
  const online = relay?.kind === 'supabase' ? relay : !CHECK_RUN && secrets.signedIn ? supabase() : null
  const gone = online ? await Promise.race([online.forget(), sleep(8000).then(() => false)]) : true
  await online?.disconnect()
  await relay?.disconnect()
  secrets.wipeAll()
  chatLog.clear()
  const prev = settings()
  log.clear()
  store.reset()
  const s = settings()
  // applyChanges starts friends itself when the server changes; twice would be two cats
  if (prev.friendsSource === s.friendsSource && prev.relayAddress === s.relayAddress) startFriends()
  applyChanges(prev)
  log.log(
    `all data deleted here${online ? (gone ? ' and on the friends server' : ', the friends server did not answer') : ''}`
  )
  if (!gone)
    notify(
      'Deleted on this computer. The friends server did not answer, so your cat may still be in your friends lists.'
    )
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close()
  openIntro()
}

/** Block on this computer, and on the relay if the friend is on it. Ends a visit going on with them. */
async function blockFriend(code: string): Promise<void> {
  update(blockCode(settings(), code))
  await relayBlock(code)
  // the answer can bring the news that they changed their code
  session.endVisitsWith(codeNow(code))
  chat.forget(codeNow(code))
}

/** A report is a local note plus a block. The server learns only the block; no text goes anywhere. */
async function reportFriend(code: string, reason: ReportReason): Promise<void> {
  update(reportCode(settings(), code, reason, Date.now()))
  await relayBlock(code)
  // the answer can bring the news that they changed their code
  session.endVisitsWith(codeNow(code))
  chat.forget(codeNow(code))
  log.log(`reported ${code}: ${reason}`)
}

async function relayBlock(code: string): Promise<void> {
  const row = relay?.friends.find((f) => f.code === code && f.kind !== 'blocked')
  if (relay && row) await relay.respond(row.id, 'block')
}

function cleanup(): void {
  quitting = true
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
  secrets = new Secrets(app.getPath('userData'), (t) => {
    log.log(t)
    // the key that was saved belongs to a cat this computer can no longer sign in as
    store.save({ ...settings(), keySaved: false })
  })
  // a check run starts with no messages and leaves none
  chatLog = new ChatLog(CHECK_RUN ? null : secrets.chats.get(), (d) => {
    if (!CHECK_RUN) secrets.chats.set(d)
  })
  chat = new Chat({
    log: chatLog,
    now: () => Date.now(),
    on: () => settings().chat,
    allowed: (code) => !settings().blocked.includes(code),
    changed: () => pushRelay(),
    arrived: onChatArrived
  })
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
  startUpdates()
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
      const run = (js: string): Promise<unknown> => settingsWin!.webContents.executeJavaScript(js)
      await run("document.querySelector('.home').click()")
      await sleep(500)
      await shot(settingsWin!, `settings-friends-room${sfx}`, undefined, false)
      for (const what of ['signs', 'more']) {
        await run(`document.querySelector('.room [data-k=${what}]').click()`)
        await sleep(300)
        await shot(settingsWin!, `settings-friends-${what}${sfx}`, undefined, false)
        await run(
          "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"
        )
      }
    }
    if (tab === 'preferences') {
      const run = (js: string): Promise<unknown> => settingsWin!.webContents.executeJavaScript(js)
      await run("document.getElementById('keyShow').click()")
      await sleep(300)
      await run("document.getElementById('keep').scrollIntoView({ block: 'end' })")
      await sleep(300)
      await shot(settingsWin!, `settings-preferences-key${sfx}`, undefined, false)
      await run("document.getElementById('keyHide').click()")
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
  await captureChat(sfx)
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

/** The messages window with a made-up conversation, then answering a sign, a full box, and switched off. */
async function captureChat(sfx: string): Promise<void> {
  chatLog.clear()
  const other = 'otter-comet-42'
  sim.startIncomingChat(DEMO_FRIEND, 'your cat stole my mug again')
  chat.send(DEMO_FRIEND, 'she has taste', null)
  sim.startIncomingChat(DEMO_FRIEND, 'ok 1pm then? the ramen place, not the other one', [], 'lunch')
  chat.send(DEMO_FRIEND, 'perfect, I will be 5 min late', null)
  sim.startIncomingChat(other, 'build is green')
  openChat(DEMO_FRIEND)
  await new Promise<void>((r) => chatWin!.webContents.once('did-finish-load', () => r()))
  const run = (js: string): Promise<unknown> => chatWin!.webContents.executeJavaScript(js)
  await sleep(1200)
  await shot(chatWin!, `chat-1-talk${sfx}`, undefined, false)
  openChat(other, 'break')
  await run("document.getElementById('more').click()")
  await run(
    `(() => { const t = document.getElementById('text'); t.value = ${JSON.stringify('give me ten minutes, this test has been red all morning and I think I finally see why. it was the clock, of course it was the clock, it is always the clock and never the thing you look at')}; t.dispatchEvent(new Event('input')) })()`
  )
  await sleep(400)
  await shot(chatWin!, `chat-2-answer-sign${sfx}`, undefined, false)
  openChat('mochi-pebble-12')
  update({ ...settings(), chat: false })
  await sleep(400)
  await shot(chatWin!, `chat-3-off${sfx}`, undefined, false)
  update({ ...settings(), chat: true })
  chatWin!.destroy()
  chatWin = null
  openTalk = NO_CHAT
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
  // a friend's message, their sign (which takes its place), then a reminder your own cat holds
  sim.startIncomingChat(DEMO_FRIEND, 'ok 1pm then? the ramen place, not the other one, and bring the charger')
  await sleep(9000)
  await shot(overlay!, 'message-from-friend')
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
