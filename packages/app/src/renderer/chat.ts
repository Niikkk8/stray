// Messages window. Your friends' cats sit in a row along the top; pick one to talk to its person.
// Everything a friend wrote is set as plain text: no links, no pictures, no markup.
import { CHAT_MAX, cleanChatText } from '@stray/protocol'
import { SIGN_TEXT } from '../behaviour/notes'
import type { ChatEntry } from '../friends/chatLog'
import type { ReportReason } from '../settings/schema'
import type { ChatFriend, ChatView } from '../shared'
import { Art, loadManifests } from './art'
import { chatApi as api } from './bridge'
import { signIcon } from './signboard'
import { askTwice } from './twice'
import { REASON_LABEL, SEND_FAILED } from './messages'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const text = $<HTMLTextAreaElement>('text')
const list = $('list')
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
/** Two messages closer than this share one time. */
const SAME_TIME_MS = 5 * 60_000

let v: ChatView
let art: Art
/** the friendship on show: a friend who changes their code is still the same one */
let shown: string | null = null
/** what was in the box when the friend on show left, to show it once more */
let unsent: { id: string; words: string } | null = null
/** the conversation as it is on the page, to leave it alone when only a dot changed */
let drawn = ''
/** what was typed for each friend and not sent */
const drafts = new Map<string, string>()

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  content = ''
): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), { className, textContent: content })
}

// ---------- the cats ----------
function catButton(f: ChatFriend): HTMLButtonElement {
  const b = make('button', 'cat')
  b.type = 'button'
  b.dataset.code = f.code
  b.setAttribute('role', 'tab')
  b.setAttribute('aria-selected', String(f.code === v.open))
  b.tabIndex = f.code === v.open ? 0 : -1
  b.title = f.label
  b.setAttribute(
    'aria-label',
    `${f.label}, ${f.online ? 'online' : 'offline'}${f.unread ? `, ${f.unread} unread` : ''}`
  )
  b.append(Object.assign(document.createElement('canvas'), { width: 88, height: 78 }), make('span', 'name', f.name))
  if (f.unread) b.append(make('span', 'badge', String(f.unread)))
  b.addEventListener('click', () => void api.open(f.code))
  return b
}

function drawCats(): void {
  const now = reduceMotion ? 0 : performance.now()
  for (const b of $('cats').querySelectorAll<HTMLButtonElement>('.cat')) {
    const f = v.friends.find((x) => x.code === b.dataset.code)
    // awake when they are there, asleep when not; only the one you talk to moves
    if (f) art.face(b.querySelector('canvas')!, f, f.online ? 'idle' : 'sleep', f.code === v.open ? now : 0)
  }
}

function renderCats(): void {
  const box = $('cats')
  const had = box.contains(document.activeElement)
  box.replaceChildren(...v.friends.map(catButton))
  const open = box.querySelector<HTMLElement>('[aria-selected="true"]')
  open?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (had) open?.focus()
  drawCats()
}
$('cats').addEventListener('keydown', (e) => {
  const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!d || !v.friends.length) return
  const i = v.friends.findIndex((f) => f.code === v.open)
  e.preventDefault()
  void api.open(v.friends[(i + d + v.friends.length) % v.friends.length]!.code)
})

// ---------- the conversation ----------
function when(at: number): string {
  const d = new Date(at)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === new Date().toDateString()) return time
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`
}

function stateText(e: ChatEntry, name: string): string {
  switch (e.state) {
    case 'sending':
      return 'Sending'
    case 'waiting':
      return `Waiting for ${name}'s PC`
    case 'delivered':
      return 'Sent'
    case 'expired':
      return 'Sent over a week ago, may not have arrived'
    default:
      return SEND_FAILED[e.why ?? 'error'] ?? SEND_FAILED.error!
  }
}

function entry(e: ChatEntry, prev: ChatEntry | undefined, last: boolean, name: string): HTMLElement {
  const mine = e.state !== 'in'
  const li = make('li', mine ? 'mine' : 'theirs')
  if (!prev || e.at - prev.at > SAME_TIME_MS) li.append(make('time', '', when(e.at)))
  if (e.about) {
    const quote = make('span', 'quote', `${mine ? 'to' : 'to your'} "${SIGN_TEXT[e.about]}"`)
    quote.prepend(signIcon(e.about))
    li.append(quote)
  }
  li.append(make('p', '', e.text))
  if (e.state === 'failed') {
    const row = make('span', 'status failed', stateText(e, name) + ' ')
    if (e.why !== 'not_friend' && e.why !== 'bad') {
      const again = make('button', 'subtle', 'Try again')
      again.type = 'button'
      again.addEventListener('click', () => void api.retry(v.open!, e.key))
      row.append(again)
    }
    li.append(row)
  } else if (mine && (last || e.state === 'expired')) li.append(make('span', 'status', stateText(e, name)))
  return li
}

const BLOCKED_BY: Record<ChatView['state'], string> = {
  ok: '',
  off: 'Messages are off. Friends cannot write to you.',
  offline: 'Not connected. You can send again when the connection is back.',
  unavailable: 'This friends server does not have messages.'
}

/** The friend you were writing to is no longer one. Nobody takes their place, and your words are not lost. */
function renderGone(): void {
  $('gone').hidden = v.gone === null
  if (v.gone === null) {
    unsent = null
    return
  }
  // out of the box at once: whoever is picked next starts with their own words
  if (shown !== null) {
    if (shown === v.gone.id) unsent = { id: shown, words: text.value.trim() }
    else drafts.set(shown, text.value)
    shown = null
    text.value = ''
  }
  $('goneText').textContent =
    `${v.gone.name} is no longer in your friends list.` +
    (v.friends.length ? ' Pick a cat above to write to someone else.' : '')
  const words = unsent && unsent.id === v.gone.id ? unsent.words : ''
  $('unsent').hidden = !words
  $('unsent').textContent = words && `Not sent: ${words}`
}

function render(): void {
  const f = v.friends.find((x) => x.code === v.open)
  $('nobody').hidden = v.friends.length > 0 || v.gone !== null
  $('talk').hidden = !f
  document.querySelector('footer')!.hidden = !f
  renderCats()
  renderGone()
  if (!f) return
  const switched = shown !== f.id
  if (switched) {
    if (shown !== null) drafts.set(shown, text.value)
    shown = f.id
    text.value = drafts.get(f.id) ?? ''
    $('moreBox').hidden = true
    $('more').setAttribute('aria-expanded', 'false')
  }
  $('who').textContent = f.label
  $('where').textContent = f.online ? 'online' : 'offline'
  $('where').classList.toggle('on', f.online)

  const lastMine = v.entries.filter((e) => e.state !== 'in').at(-1)
  const talk = JSON.stringify([f.id, f.label, v.entries])
  const news = talk !== drawn
  drawn = talk
  // reading further up: a new message does not pull the page away
  const stay = !switched && list.scrollHeight - list.scrollTop - list.clientHeight > 40 && lastMine?.state !== 'sending'
  if (news)
    list.replaceChildren(
      ...(v.entries.length
        ? v.entries.map((e, i) => entry(e, v.entries[i - 1], e === lastMine, f.name))
        : [make('li', 'empty', `Nothing here yet. If ${f.name}'s PC is off, a message waits for up to 7 days.`)])
    )
  if (news && !stay) list.scrollTop = list.scrollHeight

  $('aboutBox').hidden = !v.about
  if (v.about) $('aboutText').textContent = `Answering "${SIGN_TEXT[v.about]}"`
  $('state').hidden = v.state === 'ok'
  $('stateText').textContent = BLOCKED_BY[v.state]
  $('turnOn').hidden = v.state !== 'off'
  $('form').hidden = v.state === 'off' || v.state === 'unavailable'
  measure()
}

// ---------- writing ----------
/** Grows with the text, up to the height the CSS allows, and counts down near the limit. */
function measure(): void {
  text.rows = 1
  while (text.rows < 4 && text.scrollHeight > text.clientHeight + 1) text.rows++
  const left = CHAT_MAX - [...text.value.replace(/\s+/g, ' ').trim()].length
  $('left').textContent = left < 0 ? `${-left} too many` : left <= 40 ? `${left} left` : ''
  $('left').classList.toggle('over', left < 0)
  $<HTMLButtonElement>('send').disabled = v.state !== 'ok' || cleanChatText(text.value) === null
}

async function submit(): Promise<void> {
  if (!v.open || $<HTMLButtonElement>('send').disabled) return
  const typed = text.value
  text.value = ''
  measure()
  // refused: the words stay in the box
  if (!(await api.send(v.open, typed, v.about))) text.value = typed
  measure()
  text.focus()
}

async function main(): Promise<void> {
  v = await api.get()
  const m = await loadManifests()
  art = new Art(m.cat, m.fx)
  art.onLoad = drawCats
  api.onView((next) => {
    v = next
    render()
  })
  for (const [value, label] of Object.entries(REASON_LABEL))
    $('report').append(Object.assign(document.createElement('option'), { value, textContent: label }))

  text.addEventListener('input', measure)
  text.addEventListener('keydown', (e) => {
    // Enter while an input method is composing picks a word, it does not send
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
    e.preventDefault()
    void submit()
  })
  $('form').addEventListener('submit', (e) => {
    e.preventDefault()
    void submit()
  })
  $('aboutDrop').addEventListener('click', () => {
    if (v.open) void api.open(v.open)
    text.focus()
  })
  $('turnOn').addEventListener('click', () => void api.turnOn())
  $('more').addEventListener('click', () => {
    const open = $('moreBox').hidden
    $('moreBox').hidden = !open
    $('more').setAttribute('aria-expanded', String(open))
  })
  askTwice($('clear'), 'Delete them all?', () => void (v.open && api.clear(v.open)))
  askTwice($('block'), 'Block?', () => void (v.open && api.block(v.open)))
  $<HTMLSelectElement>('report').addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement
    if (sel.value && v.open) void api.report(v.open, sel.value as ReportReason)
    sel.value = ''
  })
  window.addEventListener('resize', () => (list.scrollTop = list.scrollHeight))
  render()
  text.focus()
  if (!reduceMotion) setInterval(() => document.visibilityState === 'visible' && drawCats(), 125)
}

void main()
