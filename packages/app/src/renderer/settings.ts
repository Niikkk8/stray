// Settings window: your cat, friends, preferences, about.
import { normalizeRecoveryKey, type ItemId } from '@stray/protocol'
import { describeConnection } from '../friends/connection'
import { formatMinute, parseTime } from '../settings/quiet'
import type { Settings } from '../settings/schema'
import { PRESETS, withReminder } from '../settings/reminders'
import type { Info, RelayView, RestoreReply, UpdateView } from '../shared'
import { DOWNLOAD_LINK } from '../brand'
import { ASSETS } from './art'
import { drawHead } from './head'
import { CODE_CHANGED, addFriendMessage, restoreMessage } from './messages'
import { settingsApi as api } from './bridge'
import { askTwice } from './twice'
import { mountHouse, type House } from './house'
import { mountCustomise, type Customise } from './customise'
import { inviteLink } from '../friends/invite'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
let s: Settings
let info: Info
let update: UpdateView = { kind: 'off', version: null }
let relay: RelayView = {
  status: { state: 'idle' },
  friends: [],
  code: null,
  canRestore: false,
  signInLost: false,
  canName: true,
  trip: null
}
/** when the relay status last changed, so "reconnecting in N s" can count down */
let relayAt = Date.now()
let countdown: ReturnType<typeof setInterval> | null = null
let customise: Customise | null = null
let house: House | null = null

type ToggleKey =
  | 'wander'
  | 'mouseReact'
  | 'startWithWindows'
  | 'doNotDisturb'
  | 'autoVisits'
  | 'quietEnabled'
  | 'hotkeys'
  | 'chat'
  | 'autoUpdate'

/** One line about what just happened. It fades, a screen reader has read it by then. */
let fade: ReturnType<typeof setTimeout> | undefined
function say(text: string): void {
  const line = $('friendMsg')
  line.textContent = text
  line.classList.remove('old')
  clearTimeout(fade)
  fade = setTimeout(() => line.classList.add('old'), 5000)
}

async function save(patch: Partial<Settings>): Promise<void> {
  try {
    s = await api.set(patch)
  } catch {
    /* refused by the validator: keep what is shown */
  }
  render()
}

// ---------- tabs ----------
const TABS = [...document.querySelectorAll<HTMLButtonElement>('nav button')]
function showTab(name: string): void {
  document.body.dataset.tab = name
  for (const b of TABS) {
    const on = b.dataset.tab === name
    b.setAttribute('aria-selected', String(on))
    b.tabIndex = on ? 0 : -1
  }
  for (const sec of document.querySelectorAll<HTMLElement>('section.tab')) sec.hidden = sec.id !== name
}
TABS.forEach((b, i) => {
  b.addEventListener('click', () => showTab(b.dataset.tab!))
  // arrow keys move between tabs, as in any tab list
  b.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!d) return
    const next = TABS[(i + d + TABS.length) % TABS.length]!
    showTab(next.dataset.tab!)
    next.focus()
    e.preventDefault()
  })
})
;(window as unknown as { __showTab: (n: string) => void }).__showTab = showTab

// ---------- render ----------
/** The code to give out: the relay's while on the relay, else this install's own. */
function currentCode(): string | null {
  return relay.code
}

function renderConnection(): void {
  const v = describeConnection(s.friendsSource, relay.status, Date.now() - relayAt)
  const box = $('connection')
  box.dataset.kind = v.kind
  $('connTitle').textContent = v.title
  $('connDetail').textContent = v.detail
  drawSitter(v.kind === 'connected' || v.kind === 'local')
  $('moved').hidden = v.kind !== 'moved'
  $('retry').hidden = v.kind !== 'failed' && v.kind !== 'offline' && v.kind !== 'reconnecting'
  // count the seconds down while a reconnect is waiting
  if (v.kind === 'reconnecting' && !countdown) countdown = setInterval(renderConnection, 1000)
  if (v.kind !== 'reconnecting' && countdown) {
    clearInterval(countdown)
    countdown = null
  }
}

/** Your cat on the ledge over the tabs: awake while friends can reach it, asleep while they cannot. */
function drawSitter(awake: boolean): void {
  customise?.art.face($<HTMLCanvasElement>('sitter'), s, awake ? 'idle' : 'sleep')
}

/** the code a request just went to: the note under the field goes once they accept */
let asked: string | null = null

function render(): void {
  customise?.render()
  for (const b of document.querySelectorAll<HTMLButtonElement>('#sources button'))
    b.setAttribute('aria-pressed', String(b.dataset.src === s.friendsSource))
  $('relayBox').hidden = s.friendsSource !== 'relay'
  const addr = $<HTMLInputElement>('relayAddr')
  if (document.activeElement !== addr) addr.value = s.relayAddress
  renderConnection()
  $('netNote').textContent =
    'Your own server gets what ours would: your cat\u2019s look and name, signs, visits and your messages.'
  const code = currentCode()
  $('myCode').textContent = code ?? 'Waiting for a code'
  $('myCode').classList.toggle('pending', !code)
  ;($('copy') as HTMLButtonElement).disabled = !code
  ;($('copyLink') as HTMLButtonElement).disabled = !code
  $('newCode').hidden = !code || relay.status.state !== 'connected'
  house?.render()
  renderKey()
  renderLoot()
  renderPreferences()
}

// ---------- the recovery key ----------
/** The key while it is on show; it is asked for only when the person wants to see it. */
let key: string | null = null

function renderKey(): void {
  $('keep').hidden = !relay.canRestore
  $('signInLost').hidden = !relay.signInLost
  $('keyBox').hidden = key === null
  $('keyShow').hidden = key !== null
  $('keyText').textContent = key ?? ''
  $('keyHint').textContent = s.keySaved
    ? 'You saved your key. It brings this cat and its friends back after a reinstall or on another computer.'
    : 'Not saved yet. This key brings your cat and its friends back after a reinstall or on another computer.'
}

async function restored(work: Promise<RestoreReply>, tell: (text: string) => void): Promise<boolean> {
  tell('Looking for your cat...')
  const r = await work.catch((): RestoreReply => 'offline')
  tell(restoreMessage(r))
  if (r !== 'ok') return false
  key = null
  ;({ settings: s, relay } = await api.get())
  render()
  return true
}

/** Who a thing came from; they may have left since. */
const friendOf = (code: string): string => relay.friends.find((f) => f.code === code)?.label ?? 'a friend'

function renderLoot(): void {
  const loot = $('loot')
  loot.innerHTML = ''
  if (s.loot.length === 0)
    loot.append(
      Object.assign(document.createElement('span'), {
        className: 'none',
        textContent: 'Nothing yet. Send your cat to a friend.'
      })
    )
  for (const l of [...s.loot].reverse()) {
    const sp = customise?.art.item(l.item as ItemId)
    if (!sp) continue
    loot.append(
      Object.assign(document.createElement('img'), {
        src: ASSETS + 'fx/' + sp.file3x,
        width: sp.width * 2,
        height: sp.height * 2,
        alt: `${l.item} from ${friendOf(l.from)}`,
        title: `${l.item} from ${friendOf(l.from)}`
      })
    )
  }
}

function renderReminders(): void {
  const list = $('reminderList')
  const own = s.reminders.filter((r) => !PRESETS.some((p) => p.id === r.id))
  const row = (title: string, hint: string, button: string, onClick: () => void): HTMLElement => {
    const el = document.createElement('div')
    el.className = 'opt'
    const b = Object.assign(document.createElement('button'), { type: 'button' })
    if (button === 'Remove') b.textContent = button
    else {
      b.className = 'toggle'
      b.setAttribute('role', 'switch')
      b.setAttribute('aria-checked', String(button === 'Turn off'))
      b.setAttribute('aria-label', title)
    }
    b.addEventListener('click', onClick)
    el.append(
      Object.assign(document.createElement('b'), { textContent: title }),
      Object.assign(document.createElement('p'), { textContent: hint }),
      b
    )
    return el
  }
  const remove = (id: string): void => void save({ reminders: s.reminders.filter((r) => r.id !== id) })
  list.replaceChildren(
    ...PRESETS.map((p) => {
      const on = s.reminders.some((r) => r.id === p.id)
      return row(
        p.text.charAt(0).toUpperCase() + p.text.slice(1),
        `Every ${p.everyMin} minutes`,
        on ? 'Turn off' : 'Turn on',
        () =>
          on
            ? remove(p.id)
            : void save({ reminders: withReminder(s.reminders, { ...p, due: Date.now() + p.everyMin * 60_000 }) })
      )
    }),
    ...own.map((r) => row(r.text, r.everyMin ? `Every ${r.everyMin} minutes` : 'Once', 'Remove', () => remove(r.id)))
  )
}

function renderPreferences(): void {
  renderReminders()
  for (const t of document.querySelectorAll<HTMLButtonElement>('.toggle[data-key]')) {
    const key = t.dataset.key as ToggleKey
    t.setAttribute('role', 'switch')
    t.setAttribute('aria-checked', String(s[key]))
  }
  for (const t of document.querySelectorAll<HTMLButtonElement>('.toggle')) {
    if (!t.firstChild) t.append(document.createElement('canvas'))
    drawHead(t.querySelector('canvas')!, s.coat, t.getAttribute('aria-checked') === 'true')
  }
  const sel = $<HTMLSelectElement>('sleep')
  if (![...sel.options].some((o) => Number(o.value) === s.sleepDelaySec)) {
    sel.append(
      Object.assign(document.createElement('option'), {
        value: String(s.sleepDelaySec),
        textContent: `${s.sleepDelaySec} seconds`
      })
    )
  }
  sel.value = String(s.sleepDelaySec)
  $<HTMLInputElement>('quietStart').value = formatMinute(s.quietStart)
  $<HTMLInputElement>('quietEnd').value = formatMinute(s.quietEnd)
  $<HTMLSelectElement>('quietMode').value = s.quietMode
  $('quietBox').hidden = !s.quietEnabled
}

// ---------- updates ----------
const UPDATE_HINT: Record<UpdateView['kind'], string> = {
  installed: 'Looks on GitHub once a day, downloads by itself, installs when you quit.',
  portable: 'Looks on GitHub once a day and tells you. The portable copy does not replace itself.',
  off: 'Works in the packaged app. In a dev run it is saved but does nothing.'
}
const COPY_LINK = 'Copy download link'

function renderUpdate(): void {
  $('updateHint').textContent = UPDATE_HINT[update.kind]
  $('update').hidden = !update.version
  const own = update.kind === 'installed'
  $('updateText').textContent = own
    ? `${info.appName} ${update.version} is downloaded. It installs when you quit.`
    : `${info.appName} ${update.version} is out. Download the new zip, quit Stray and unzip it over this folder. Your cat stays.`
  $('updateNow').textContent = own ? 'Restart to update' : COPY_LINK
}

async function updateNow(): Promise<void> {
  if (update.kind === 'installed') {
    $('updateMsg').textContent =
      (await api.restartToUpdate()) === 'busy' ? 'A visit is going on. Try again when it is over.' : ''
    return
  }
  const ok = await navigator.clipboard.writeText(DOWNLOAD_LINK).then(
    () => true,
    () => false
  )
  $('updateMsg').textContent = ok ? 'Copied. Paste it in your browser.' : DOWNLOAD_LINK
}

// ---------- danger zone ----------
type Pending = { what: 'cat' | 'all'; opener: HTMLElement } | null
let pending: Pending = null
function ask(what: 'cat' | 'all', opener: HTMLElement): void {
  pending = { what, opener }
  $('confirmText').textContent =
    what === 'cat'
      ? 'Reset your cat\u2019s name, coat, accessory and size? Your friends and settings stay.'
      : 'Delete your cat, friends, friend code, recovery key, messages and settings, here and on the friends server? This cannot be undone, not even with the key.'
  const yes = $('confirmYes')
  yes.textContent = what === 'cat' ? 'Reset my cat' : 'Delete everything'
  $('confirm').hidden = false
  $('confirmNo').focus()
}
function closeConfirm(): void {
  $('confirm').hidden = true
  pending?.opener.focus()
  pending = null
}

async function main(): Promise<void> {
  const r = await api.get()
  s = r.settings
  info = r.info
  relay = r.relay
  update = r.update
  renderUpdate()
  document.title = `${info.appName} settings`
  $('appName').textContent = info.appName
  $('aboutVer').textContent = info.version
  $('licence').textContent = info.license
  $('privacy').textContent = info.privacyDetail
  $('privacyTitle').textContent = info.privacyTitle
  $('dataDir').textContent = info.dataDir
  if (!info.packaged)
    $('loginHint').textContent = 'Works in the installed app. In a dev run it is saved but not applied.'

  customise = await mountCustomise($('customiseRoot'), { settings: () => s, save, canName: () => relay.canName })
  const redraw = customise.art.onLoad
  customise.art.onLoad = () => {
    redraw()
    renderConnection()
  }
  house = mountHouse({
    art: customise.art,
    api,
    settings: () => s,
    relay: () => relay,
    took: (next) => {
      s = next
      render()
    },
    say,
    nameYourself: () => {
      showTab('cat')
      $('person').focus()
    }
  })
  showTab('cat')
  render()

  for (const t of document.querySelectorAll<HTMLButtonElement>('.toggle[data-key]')) {
    t.addEventListener('click', () => {
      const key = t.dataset.key as ToggleKey
      void save({ [key]: !s[key] })
    })
  }
  $('reminderForm').addEventListener('submit', (e) => {
    e.preventDefault()
    const text = $<HTMLInputElement>('reminderText')
    const min = Math.round(Number($<HTMLInputElement>('reminderMin').value))
    const repeat = $<HTMLInputElement>('reminderRepeat').checked
    if (!text.value.trim() || !(min >= 5 && min <= 720)) return
    const r = {
      id: `own-${Date.now().toString(36)}`,
      text: text.value.trim(),
      everyMin: repeat ? min : 0,
      due: Date.now() + min * 60_000
    }
    text.value = ''
    void save({ reminders: withReminder(s.reminders, r) })
  })
  $<HTMLSelectElement>('sleep').addEventListener(
    'change',
    (e) => void save({ sleepDelaySec: Number((e.target as HTMLSelectElement).value) })
  )
  for (const [id, key] of [
    ['quietStart', 'quietStart'],
    ['quietEnd', 'quietEnd']
  ] as const) {
    $<HTMLInputElement>(id).addEventListener('change', (e) => {
      const m = parseTime((e.target as HTMLInputElement).value)
      if (m === null) {
        render()
        return
      }
      void save({ [key]: m })
    })
  }
  $<HTMLSelectElement>('quietMode').addEventListener(
    'change',
    (e) => void save({ quietMode: (e.target as HTMLSelectElement).value as Settings['quietMode'] })
  )

  const copy = (id: string, text: () => string | null, label: string, done?: () => void): void => {
    $(id).addEventListener('click', async () => {
      const v = text()
      if (!v) return
      try {
        await navigator.clipboard.writeText(v)
      } catch {
        say(`Could not copy. Type it instead: ${v}`)
        return
      }
      $(id).textContent = 'Copied'
      done?.()
      setTimeout(() => {
        $(id).textContent = label
      }, 1500)
    })
  }
  copy('copy', currentCode, 'Copy code')
  copy(
    'copyLink',
    () => {
      const c = currentCode()
      return c ? inviteLink(c) : null
    },
    'Copy invite link'
  )
  askTwice(
    $('newCode'),
    'Change it?',
    async () => {
      $('codeMsg').textContent = CODE_CHANGED[await api.changeCode()]
    },
    (up) => {
      $('codeMsg').textContent = up
        ? 'Your old code and invite links stop working. Friends and blocks stay. Requests you have not answered are dropped.'
        : ''
    }
  )
  copy(
    'keyCopy',
    () => key,
    'Copy',
    () => void save({ keySaved: true })
  )
  $('keyShow').addEventListener('click', async () => {
    key = await api.key()
    if (!key) $('keyMsg').textContent = 'Not connected to the friends server. Try again in a moment.'
    else $('keyMsg').textContent = ''
    render()
  })
  $('keyHide').addEventListener('click', () => {
    key = null
    render()
  })
  $('keySave').addEventListener('click', async () => {
    const r = await api.saveKey()
    $('keyMsg').textContent = r === 'saved' ? 'Saved.' : r === 'failed' ? 'Could not write that file.' : ''
  })
  askTwice($('keyNew'), 'Old one stops working. Make it?', async () => {
    const k = await api.newKey()
    if (k) key = k
    $('keyMsg').textContent = k
      ? 'This is your new key. The old one no longer works.'
      : 'Could not make a new key. Try again in a moment.'
    render()
  })
  $('keyForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const input = $<HTMLInputElement>('keyInput')
    const k = normalizeRecoveryKey(input.value)
    const ok = await restored(
      k ? api.restore(k) : Promise.resolve('bad'),
      (text) => ($('keyFormMsg').textContent = text)
    )
    if (ok) input.value = ''
  })
  $('bringBack').addEventListener('click', () => void restored(api.bringBack(), say))
  $('startNew').addEventListener('click', () => void api.startNew())
  $('addForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const input = $<HTMLInputElement>('addCode')
    const msg = $('addMsg')
    if (input.value.length > 40) {
      msg.textContent = 'That does not look like a code. It is two words and two digits, like otter-comet-42.'
      return
    }
    const res = await api.addFriend(input.value)
    msg.textContent = addFriendMessage(res, true)
    if (res.ok) {
      asked = res.code
      s = res.settings
      input.value = ''
      render()
    }
  })
  $('retry').addEventListener('click', () => void api.retryRelay())
  api.onSettings((d) => {
    s = d
    render()
  })
  api.onRelay((d) => {
    relay = d
    relayAt = Date.now()
    if (asked && d.friends.some((f) => f.code === asked && f.kind === 'friend')) {
      asked = null
      $('addMsg').textContent = ''
    }
    render()
  })
  for (const b of document.querySelectorAll<HTMLButtonElement>('#sources button')) {
    b.addEventListener('click', () => void save({ friendsSource: b.dataset.src as Settings['friendsSource'] }))
  }
  $('relayForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const v = $<HTMLInputElement>('relayAddr').value.trim()
    if (v === s.relayAddress) {
      await api.retryRelay()
      return
    }
    try {
      s = await api.set({ relayAddress: v })
      $('relayMsg').textContent = ''
      render()
    } catch {
      $('relayMsg').textContent = 'That is not an address like 127.0.0.1:8787.'
    }
  })
  api.onNotice((d) => say(String(d)))

  // about
  $('updateNow').addEventListener('click', () => void updateNow())
  api.onUpdate((d) => {
    update = d
    renderUpdate()
  })
  $('openData').addEventListener('click', () => void api.openDataFolder())
  $('openLog').addEventListener('click', () => void api.openLogFile())
  $('replay').addEventListener('click', () => void api.replayIntro())
  $('resetCat').addEventListener('click', (e) => ask('cat', e.currentTarget as HTMLElement))
  $('deleteAll').addEventListener('click', (e) => ask('all', e.currentTarget as HTMLElement))
  $('confirmNo').addEventListener('click', closeConfirm)
  $('confirm').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      closeConfirm()
    }
  })
  $('confirmYes').addEventListener('click', async () => {
    if (!pending) return
    const { what } = pending
    closeConfirm()
    try {
      await api.reset(what, true)
    } catch {
      /* the main process refused; nothing changed */
    }
  })
}

void main()
