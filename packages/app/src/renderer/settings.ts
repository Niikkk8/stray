// Settings window: your cat, friends, preferences, about.
import { type ItemId } from '@stray/protocol'
import { describeConnection, statusDot } from '../friends/connection'
import { formatMinute, parseTime } from '../settings/quiet'
import { allowsVisits, REPORT_REASONS, type ReportReason, type Settings } from '../settings/schema'
import { PRESETS, withReminder } from '../settings/reminders'
import { SIGNS } from '@stray/protocol'
import { SIGN_TEXT } from '../behaviour/notes'
import type { Info, RelayView } from '../shared'
import { ASSETS } from './art'
import { addFriendMessage } from './messages'
import { settingsApi as api } from './bridge'
import { mountCustomise, type Customise } from './customise'
import { inviteLink } from '../friends/invite'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
let s: Settings
let info: Info
let relay: RelayView = { status: { state: 'idle' }, friends: [], code: null }
/** when the relay status last changed, so "reconnecting in N s" can count down */
let relayAt = Date.now()
let countdown: ReturnType<typeof setInterval> | null = null
let customise: Customise | null = null

function button(text: string, fn: () => void | Promise<void>): HTMLButtonElement {
  const b = Object.assign(document.createElement('button'), { textContent: text })
  b.addEventListener('click', () => void fn())
  return b
}
type ToggleKey =
  'wander' | 'mouseReact' | 'startWithWindows' | 'doNotDisturb' | 'autoVisits' | 'quietEnabled' | 'hotkeys'
type FriendAction = 'accept' | 'decline' | 'cancel' | 'remove' | 'block' | 'unblock'

async function sendCat(code: string): Promise<void> {
  const res = await api.visit(code)
  $('addMsg').textContent =
    res === 'sent'
      ? `Asking ${code}...`
      : res === 'busy'
        ? 'A visit is already going on.'
        : res === 'offline'
          ? `${code} is offline.`
          : 'Not a friend.'
}

/** The friend whose sign picker is open: kept here so a refresh of the list does not close it. */
let openSigns: string | null = null

/** "Send a sign" opens the eight messages under the friend; one click sends it. */
function signButton(code: string, row: HTMLElement): HTMLButtonElement {
  const b = button('Send a sign', () => {
    openSigns = openSigns === code ? null : code
    render()
  })
  b.className = 'send-sign'
  b.setAttribute('aria-expanded', String(openSigns === code))
  if (openSigns !== code) return b
  const box = Object.assign(document.createElement('div'), { className: 'signs' })
  for (const sign of SIGNS)
    box.append(
      button(SIGN_TEXT[sign], async () => {
        const res = await api.sign(code, sign)
        openSigns = null
        render()
        $('addMsg').textContent =
          res === 'sent'
            ? `Sent "${SIGN_TEXT[sign]}" to ${code}.`
            : res === 'offline'
              ? `${code} is offline.`
              : 'Not a friend.'
      })
    )
  row.append(box)
  return b
}

/** Per-friend switch: may this friend's cat visit you. On by default. */
function visitsToggle(code: string): HTMLButtonElement {
  const on = allowsVisits(s, code)
  const b = button(on ? 'Visits: on' : 'Visits: off', async () => {
    s = await api.allowVisits(code, !on)
    render()
  })
  b.setAttribute('aria-pressed', String(on))
  b.title = on ? 'This friend can visit. Click to turn visits off.' : 'This friend cannot visit. Click to allow.'
  return b
}

const REASON_LABEL: Record<ReportReason, string> = {
  spam: 'Spam',
  annoying: 'Annoying',
  bad_name: 'Bad name',
  other: 'Other'
}

/** Report = block this friend and keep a note on this computer. Nothing is sent anywhere but the block. */
function reportMenu(code: string): HTMLSelectElement {
  const sel = document.createElement('select')
  sel.setAttribute('aria-label', `Report ${code}`)
  sel.title = 'Report: blocks this friend and keeps a note on this computer. No text is uploaded.'
  sel.append(Object.assign(document.createElement('option'), { value: '', textContent: 'Report...' }))
  for (const r of REPORT_REASONS)
    sel.append(Object.assign(document.createElement('option'), { value: r, textContent: REASON_LABEL[r] }))
  sel.addEventListener('change', async () => {
    if (!sel.value) return
    s = await api.report(code, sel.value as ReportReason)
    $('addMsg').textContent = `Reported and blocked ${code}.`
    render()
  })
  return sel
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
  $('connDot').textContent = statusDot(v.kind)
  $('connTitle').textContent = v.title
  $('connDetail').textContent = v.detail
  $('retry').hidden = v.kind !== 'failed' && v.kind !== 'offline' && v.kind !== 'reconnecting'
  // count the seconds down while a reconnect is waiting
  if (v.kind === 'reconnecting' && !countdown) countdown = setInterval(renderConnection, 1000)
  if (v.kind !== 'reconnecting' && countdown) {
    clearInterval(countdown)
    countdown = null
  }
}

function render(): void {
  customise?.render()
  for (const b of document.querySelectorAll<HTMLButtonElement>('#sources button'))
    b.setAttribute('aria-pressed', String(b.dataset.src === s.friendsSource))
  $('relayBox').hidden = s.friendsSource !== 'relay'
  const addr = $<HTMLInputElement>('relayAddr')
  if (document.activeElement !== addr) addr.value = s.relayAddress
  renderConnection()
  $('netNote').textContent =
    'Only fixed ids travel: your cat\u2019s look, its name, signs, item ids and positions. Nothing from your screen.'
  const list = $('friendList')
  list.innerHTML = ''
  const code = currentCode()
  $('myCode').textContent = code ?? 'Waiting for a code'
  $('myCode').classList.toggle('pending', !code)
  ;($('copy') as HTMLButtonElement).disabled = !code
  ;($('copyLink') as HTMLButtonElement).disabled = !code
  renderRelayFriends(list)
  renderLoot()
  renderPreferences()
}

function renderRelayFriends(list: HTMLElement): void {
  const order = { incoming: 0, friend: 1, outgoing: 2, blocked: 3 }
  const rows = [...relay.friends].sort((a, b) => order[a.kind] - order[b.kind])
  for (const f of rows) {
    const li = document.createElement('li')
    if (f.kind === 'friend')
      li.append(
        Object.assign(document.createElement('span'), {
          className: `dot${f.online ? ' on' : ''}`,
          title: f.online ? 'online' : 'offline'
        })
      )
    li.append(Object.assign(document.createElement('span'), { className: 'who', textContent: f.code }))
    const tag = {
      friend: f.online ? f.name : `${f.name}, offline`,
      incoming: `${f.name} wants to be friends`,
      outgoing: 'waiting for them',
      blocked: 'blocked'
    }[f.kind]
    li.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: tag }))
    if (f.kind === 'friend' && f.online) li.append(signButton(f.code, li))
    const act = (a: FriendAction) => async () => {
      $('addMsg').textContent = (await api.respond(f.id, a)) === 'ok' ? '' : 'That did not work.'
    }
    if (f.kind === 'incoming') li.append(button('Accept', act('accept')), button('Decline', act('decline')))
    if (f.kind === 'outgoing') li.append(button('Cancel', act('cancel')))
    if (f.kind === 'blocked')
      li.append(
        button('Unblock', async () => {
          s = await api.unblock(f.code)
          render()
        })
      )
    if (f.kind === 'friend') {
      li.append(
        button('Send cat', () => sendCat(f.code)),
        visitsToggle(f.code),
        reportMenu(f.code),
        button('Block', async () => {
          s = await api.block(f.code)
          render()
        }),
        button('Remove', act('remove'))
      )
    }
    list.append(li)
  }
  if (rows.length === 0)
    list.append(
      Object.assign(document.createElement('li'), {
        className: 'empty',
        textContent:
          relay.status.state === 'connected'
            ? 'No friends yet. Add a code above, or give yours out.'
            : 'Connect to the friends server to see your friends.'
      })
    )
}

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
        alt: l.item,
        title: `${l.item} from ${l.from}`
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
    const text = document.createElement('div')
    text.append(
      Object.assign(document.createElement('b'), { textContent: title }),
      Object.assign(document.createElement('p'), { className: 'hint', textContent: hint })
    )
    const b = Object.assign(document.createElement('button'), { type: 'button' })
    if (button === 'Remove') b.textContent = button
    else {
      b.className = 'toggle'
      b.setAttribute('role', 'switch')
      b.setAttribute('aria-checked', String(button === 'Turn off'))
      b.setAttribute('aria-label', title)
    }
    b.addEventListener('click', onClick)
    el.append(text, b)
    return el
  }
  const remove = (id: string): void => void save({ reminders: s.reminders.filter((r) => r.id !== id) })
  list.replaceChildren(
    ...PRESETS.map((p) => {
      const on = s.reminders.some((r) => r.id === p.id)
      return row(p.text, `Every ${p.everyMin} minutes`, on ? 'Turn off' : 'Turn on', () =>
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

// ---------- danger zone ----------
type Pending = { what: 'cat' | 'all'; opener: HTMLElement } | null
let pending: Pending = null
function ask(what: 'cat' | 'all', opener: HTMLElement): void {
  pending = { what, opener }
  $('confirmText').textContent =
    what === 'cat'
      ? 'Reset your cat\u2019s name, coat, accessory and size? Your friends and settings stay.'
      : 'Delete all your data on this computer? This clears your settings, friends list, friend code and saved server identity, and cannot be undone. The intro will show again.'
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
  document.title = `${info.appName} settings`
  $('appName').textContent = info.appName
  $('ver').textContent = `version ${info.version}`
  $('aboutVer').textContent = info.version
  $('licence').textContent = info.license
  $('privacy').textContent = info.privacyDetail
  document.querySelector('.privacy b')!.textContent = info.privacyTitle
  $('dataDir').textContent = info.dataDir
  if (!info.packaged)
    $('loginHint').textContent = 'Works in the installed app. In a dev run it is saved but not applied.'

  customise = await mountCustomise($('customiseRoot'), { settings: () => s, save })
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

  const copy = (id: string, text: () => string | null, label: string): void => {
    $(id).addEventListener('click', async () => {
      const v = text()
      if (!v) return
      try {
        await navigator.clipboard.writeText(v)
      } catch {
        $('addMsg').textContent = `Could not copy. Type it instead: ${v}`
        return
      }
      $(id).textContent = 'Copied'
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
  api.onNotice((d) => {
    $('addMsg').textContent = String(d)
  })

  // about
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
