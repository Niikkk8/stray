// Settings, Friends: the house your friends' cats live in. A lit window is somebody who is there, a dark one with
// the blind half down is not. Open a window and what you can do stands in the room: the letterbox, a sign, a bed
// for your cat, and a chest with the rest. Below is the street, with whoever asks to be let in and your own cat,
// which you can pick up and put in a window.
// Everybody keeps their window: the order is the order you became friends, not who is online.
import { SIGNS, type SignId } from '@stray/protocol'
import { SIGN_TEXT } from '../behaviour/notes'
import { frameAt, type AnimName, type Dir } from '../core/manifest'
import { NAME_MAX, REPORT_REASONS, allowsVisits, type ReportReason, type Settings } from '../settings/schema'
import type { RelayFriend, RelayView, SettingsApi } from '../shared'
import { ASSETS, type Art, type CatLook } from './art'
import { REASON_LABEL } from './messages'
import { signIcon } from './signboard'
import { askTwice } from './twice'

const COLUMNS = 4
/** Height of one floor, CSS px (house.css). */
const FLOOR = 140
/** Windows there are before you have friends to fill them. */
const FEWEST = 12
const CAT = 96
const CALM = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const EASE = 'cubic-bezier(.23, 1, .32, 1)'

interface Host {
  art: Art
  api: SettingsApi
  settings(): Settings
  relay(): RelayView
  /** the main process answered with new settings */
  took(s: Settings): void
  /** one line about what just happened */
  say(text: string): void
  /** go to where the person's own name is set */
  nameYourself(): void
}
export interface House {
  render(): void
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
  ...kids: Node[]
): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), { className, textContent: text })
  e.append(...kids)
  return e
}
function key(text: string, go: () => unknown, className = ''): HTMLButtonElement {
  const b = make('button', className, text)
  b.type = 'button'
  b.addEventListener('click', () => void go())
  return b
}

// ---------- cats ----------
/** A cat on the page, 1 art px per CSS px. It draws itself only when its frame changes. */
class Actor {
  readonly el = Object.assign(document.createElement('canvas'), { width: CAT, height: CAT, className: 'actor' })
  x = 0
  private start = performance.now()
  /** each cat blinks in its own time */
  private readonly offset = Math.random() * 9000
  private readonly rest = 2000 + Math.random() * 6000
  private drawn = ''
  private walking = 0

  constructor(
    private art: Art,
    private look: CatLook,
    private anim: AnimName = 'idle',
    private dir: Dir = 'right',
    /** only its shape: nobody has let you in yet */
    private shape = false
  ) {
    actors.add(this)
  }
  is(look: CatLook, anim: AnimName): boolean {
    return this.look.coat === look.coat && this.look.accessory === look.accessory && this.anim === anim
  }
  set(anim: AnimName, dir = this.dir): this {
    this.anim = anim
    this.dir = dir
    this.start = performance.now()
    return this
  }
  at(x: number): this {
    this.x = x
    this.el.style.transform = `translateX(${Math.round(x)}px)`
    return this
  }
  async walk(to: number): Promise<void> {
    const from = this.x
    const run = ++this.walking
    this.set('walk', to > from ? 'right' : 'left')
    if (!CALM) {
      const ms = (Math.abs(to - from) / 190) * 1000
      const t0 = performance.now()
      for (let p = 0; p < 1 && run === this.walking && this.el.isConnected;) {
        const now = await new Promise<number>((r) => requestAnimationFrame(r))
        p = Math.min(1, Math.max(0, (now - t0) / ms))
        this.at(from + (to - from) * p)
      }
    }
    if (run === this.walking) this.at(to)
  }
  draw(now: number): void {
    const a = this.art.cat.animations[this.anim]
    let frame = 0
    if (this.anim === 'idle') {
      const t = (now + this.offset) % this.rest
      frame = CALM || t >= (a.frameCount / a.fps) * 1000 ? 0 : frameAt(a, t)
    } else if (!CALM) frame = frameAt(a, now - this.start)
    const is = `${this.anim} ${this.dir} ${frame}`
    if (is === this.drawn) return
    const paths = [this.art.catStrip(this.look.coat, this.anim, this.dir)]
    if (this.look.accessory !== 'none') paths.push(this.art.overlayStrip(this.look.accessory, this.anim, this.dir))
    // ask for all of them before giving up on this turn, so they load together
    if (paths.map((p) => this.art.ready(p)).includes(false)) return
    const ctx = this.el.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(0, 0, CAT, CAT)
    this.art.drawCat(ctx, this.look, this.anim, this.dir, frame, 0, 0, CAT, 1)
    if (this.shape) {
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = '#41506a'
      ctx.fillRect(0, 0, CAT, CAT)
    }
    this.drawn = is
  }
  gone(): void {
    this.walking++
    actors.delete(this)
    this.el.remove()
  }
}
const actors = new Set<Actor>()

export function mountHouse(h: Host): House {
  const { art, api } = h
  const house = $('house')
  const floors = $('floors')
  const door = $<HTMLButtonElement>('door')
  const ask = $('ask')
  const mine = $<HTMLButtonElement>('me')
  // the wall comes up whole, not window by window
  for (const part of ['frame', 'door', 'door-open', 'bricks']) sprite(`house-${part}`)

  setInterval(() => {
    if (document.visibilityState !== 'visible' || $('friends').hidden) return
    const now = performance.now()
    for (const a of actors) if (a.el.isConnected) a.draw(now)
  }, 60)

  /** A picture from packages/art, `k` CSS px per art px. */
  function sprite(name: string, k = 2, className = ''): HTMLImageElement {
    const s = art.ui(name)!
    const i = Object.assign(document.createElement('img'), {
      src: `${ASSETS}fx/${s.file}`,
      width: s.width * k,
      height: s.height * k,
      alt: '',
      draggable: false,
      className
    })
    return i
  }
  /** A sign on a stake with its picture. */
  function signpost(sign: SignId): HTMLElement {
    return make('span', 'post', '', sprite('house-sign'), signIcon(sign))
  }
  /** A small picture that rises and goes. */
  function pop(parent: HTMLElement, picture: HTMLElement, x: number, y: number): void {
    picture.classList.add('pop')
    picture.style.left = `${x}px`
    picture.style.top = `${y}px`
    parent.append(picture)
    if (CALM) return void setTimeout(() => picture.remove(), 700)
    picture.animate(
      [
        { transform: 'translateY(6px)', opacity: 0 },
        { transform: 'none', opacity: 1, offset: 0.2 },
        { transform: 'translateY(-26px)', opacity: 1, offset: 0.7 },
        { transform: 'translateY(-34px)', opacity: 0 }
      ],
      { duration: 900, easing: EASE }
    ).onfinish = () => picture.remove()
  }

  // ---------- the windows ----------
  const STATE: Record<RelayFriend['kind'], string> = {
    friend: '',
    incoming: 'wants to be friends',
    outgoing: 'has not answered yet',
    blocked: 'blocked'
  }
  const state = (f: RelayFriend): string => STATE[f.kind] || (f.online ? 'online' : 'offline')

  interface Home {
    el: HTMLButtonElement
    drawn: string
    cats: Actor[]
  }
  const homes = new Map<number, Home>()
  let order = ''

  /** Friends first, then who has not answered, then who is blocked; each in the order they came. */
  function living(): RelayFriend[] {
    const rank = { friend: 0, outgoing: 1, blocked: 2, incoming: 3 }
    return h
      .relay()
      .friends.filter((f) => f.kind !== 'incoming')
      .sort((a, b) => rank[a.kind] - rank[b.kind] || a.id - b.id)
  }

  function drawHome(f: RelayFriend, home: Home): void {
    const { el } = home
    const visiting = h.relay().trip === f.code
    const look = h.settings()
    const lit = f.kind === 'friend' && f.online
    const drawn = JSON.stringify([f, visiting && [look.coat, look.accessory]])
    if (drawn === home.drawn) return
    home.drawn = drawn
    for (const c of home.cats) c.gone()
    home.cats = []
    const cat = (...a: ConstructorParameters<typeof Actor>): HTMLElement => {
      const c = new Actor(...a)
      home.cats.push(c)
      return c.el
    }
    el.className = `home ${f.kind}${lit ? ' on' : ''}${visiting ? ' two' : ''}`
    el.dataset.code = f.code
    el.dataset.name = `${f.who}\n${f.name}`.toLowerCase()
    el.title = f.label
    el.setAttribute(
      'aria-label',
      `${f.label}, ${state(f)}${f.unread ? `, ${f.unread} new ${f.unread > 1 ? 'messages' : 'message'}` : ''}${visiting ? ', your cat is there' : ''}`
    )
    const glass = make('span', 'glass')
    if (f.kind === 'blocked') glass.append(sprite('house-boards'))
    else if (f.kind === 'outgoing') glass.append(cat(art, f, 'idle', 'right', true), sprite('house-curtain'))
    else {
      glass.append(cat(art, f, lit ? 'idle' : 'sleep'))
      if (visiting) {
        glass.append(cat(art, look, 'idle', 'left'))
        home.cats[1]!.el.classList.add('guest')
      }
      if (lit) glass.append(sprite('house-curtain'))
      else glass.append(sprite('house-blind', 2, 'blind'), sprite('fx-zzz', 1, 'zz'))
    }
    // the person large, their cat under them; without a person the cat has the plate to itself
    const plate = make('span', 'plate', '', make('b', '', f.who || f.name))
    if (f.who && f.who.toLowerCase() !== f.name.toLowerCase()) plate.append(make('span', '', f.name))
    el.replaceChildren(glass, make('span', 'frame'), plate)
    if (f.unread) el.append(sprite('house-letter', 1, 'mail'))
  }

  function drawFloors(): void {
    const list = living()
    const now = list.map((f) => f.id).join()
    const focused = document.activeElement?.closest<HTMLElement>('.home')
    const at = focused ? [...floors.children].indexOf(focused) : -1
    for (const f of list) {
      let home = homes.get(f.id)
      if (!home) {
        const el = key('', () => toggle(f.id), 'home')
        el.tabIndex = -1
        el.setAttribute('aria-expanded', 'false')
        home = { el, drawn: '', cats: [] }
        homes.set(f.id, home)
      }
      drawHome(f, home)
    }
    for (const [id, home] of homes)
      if (!list.some((f) => f.id === id)) {
        for (const c of home.cats) c.gone()
        homes.delete(id)
      }
    if (now !== order || !floors.children.length) {
      order = now
      const empty = Math.max(FEWEST, Math.ceil(list.length / COLUMNS) * COLUMNS) - list.length
      const shut = Array.from({ length: empty }, () => {
        const e = make(
          'span',
          'home empty',
          '',
          make('span', 'glass', '', sprite('house-shutters')),
          make('span', 'frame')
        )
        e.ariaHidden = 'true'
        return e
      })
      floors.replaceChildren(...list.map((f) => homes.get(f.id)!.el), ...shut, ...(room ? [room.el] : []))
      if (focused) {
        const next = focused.isConnected
          ? focused
          : list.length
            ? homes.get(list[Math.min(at, list.length - 1)]!.id)!.el
            : null
        ;(next ?? $('addCode')).focus()
      }
    }
    const all = tenants()
    if (all.length && !all.some((e) => e.tabIndex === 0)) all[0]!.tabIndex = 0
    // while it is not connected the strip above the house says why
    $('nobodyHome').hidden = list.length > 0 || h.relay().status.state !== 'connected'
    $('nobodyHome').textContent = 'Nobody lives here yet. Send your invite link, or ask a friend for their code.'
  }

  // one stop for Tab, arrows inside, and letters find a name
  const tenants = (): HTMLElement[] => [...floors.querySelectorAll<HTMLElement>('button.home')]
  floors.addEventListener('focusin', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('button.home')
    if (t) for (const b of tenants()) b.tabIndex = b === t ? 0 : -1
  })
  let typed = ''
  let typing: ReturnType<typeof setTimeout> | undefined
  floors.addEventListener('keydown', (e) => {
    const all = tenants()
    const i = all.indexOf(e.target as HTMLElement)
    if (i < 0) return
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[e.key]
    let to = step ? all[i + step] : e.key === 'Home' ? all[0] : e.key === 'End' ? all.at(-1) : undefined
    if (!to && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      typed += e.key.toLowerCase()
      clearTimeout(typing)
      typing = setTimeout(() => (typed = ''), 700)
      to = all.find((a) => a.dataset.name!.split('\n').some((n) => n.startsWith(typed)))
    }
    if (step || to) e.preventDefault()
    if (e.key === 'Escape' && room) leave(true)
    to?.focus()
    to?.scrollIntoView({ block: 'nearest' })
  })

  // ---------- a room ----------
  type What = 'things' | 'signs' | 'more'
  interface Room {
    id: number
    what: What
    el: HTMLElement
    cat: Actor
    drawn: string
  }
  let room: Room | null = null
  const friend = (id: number): RelayFriend | undefined => living().find((f) => f.id === id)

  function leave(focus: boolean): void {
    if (!room) return
    const home = homes.get(room.id)?.el
    room.cat.gone()
    room.el.remove()
    room = null
    home?.setAttribute('aria-expanded', 'false')
    if (focus) home?.focus()
  }
  function toggle(id: number): void {
    if (room?.id === id) leave(true)
    else enter(id, 'things')
  }

  /** What of a friend this view shows; it is only built again when that changes. */
  function roomKey(f: RelayFriend, what: What): string {
    const s = h.settings()
    return JSON.stringify(
      what === 'more'
        ? [f.label, f.kind, allowsVisits(s, f.code)]
        : [f.label, f.kind, f.online, f.unread, f.coat, f.accessory, s.chat]
    )
  }

  function enter(id: number, what: What, focus: string | boolean = true): void {
    const f = friend(id)
    const home = homes.get(id)?.el
    if (!f || !home) return leave(false)
    const fresh = room?.id !== id
    leave(false)
    home.setAttribute('aria-expanded', 'true')
    const cat = new Actor(art, f, f.kind === 'friend' && !f.online ? 'sleep' : 'idle', 'right', f.kind === 'outgoing')
    const who = key('', () => leave(true), 'who')
    who.title = 'Close'
    who.setAttribute('aria-label', `Close ${f.label}`)
    who.append(cat.el, make('span', '', f.who || f.name))
    const stuff = make('div', 'stuff', '', who)
    const el = make(
      'div',
      `room ${what}${f.online || f.kind !== 'friend' ? '' : ' off'}`,
      '',
      make('div', 'inside'),
      make('div', 'floor'),
      make('div', 'base'),
      stuff
    )
    el.setAttribute('role', 'group')
    el.setAttribute('aria-label', f.label)
    room = { id, what, el, cat, drawn: roomKey(f, what) }
    fill(f, what, el, stuff)
    floors.append(el)
    const top = Math.floor(home.offsetTop / FLOOR) * FLOOR - 6
    el.style.top = `${Math.max(-6, Math.min(top, floors.offsetHeight - el.offsetHeight))}px`
    el.addEventListener('keydown', onRoomKey)
    cat.draw(performance.now())
    if (fresh && !CALM) {
      const x = home.offsetLeft
      el.animate(
        [
          { clipPath: `inset(8px ${el.offsetWidth - x - 120}px 60px ${x + 8}px)` },
          { clipPath: 'inset(-2px -2px -10px -2px)' }
        ],
        { duration: 240, easing: EASE }
      )
    }
    el.scrollIntoView({ block: 'nearest' })
    if (!focus) return
    const first = typeof focus === 'string' ? el.querySelector<HTMLElement>(`[data-k="${focus}"]`) : null
    ;(first ?? stuff.querySelector<HTMLElement>('button:not(.who), input'))?.focus()
  }

  function onRoomKey(e: KeyboardEvent): void {
    if (!room) return
    const t = e.target as HTMLElement
    if (e.key === 'Escape') {
      const { id, what } = room
      if (what === 'things') leave(true)
      else enter(id, 'things', what)
      e.preventDefault()
    } else if (!t.matches('input, select') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      const all = [...room.el.querySelectorAll<HTMLElement>('button, input, select')]
      const d = e.key === 'ArrowRight' ? 1 : -1
      all[(all.indexOf(t) + d + all.length) % all.length]?.focus()
      e.preventDefault()
    }
    e.stopPropagation()
  }

  /** Something in the room you can pick. Its word stands under it. */
  function prop(k: string, picture: HTMLElement, text: string, label: string, go: () => unknown): HTMLButtonElement {
    const b = key('', go, 'prop')
    b.dataset.k = k
    b.setAttribute('aria-label', label)
    b.append(picture)
    if (text) b.append(make('span', '', text))
    return b
  }

  function fill(f: RelayFriend, what: What, el: HTMLElement, stuff: HTMLElement): void {
    if (f.kind !== 'friend') {
      const blocked = f.kind === 'blocked'
      const undo = blocked
        ? key('Unblock', async () => {
            h.took(await api.unblock(f.code))
            h.say(`Unblocked ${f.label}. You can ask to be friends again.`)
          })
        : key('Cancel the request', async () => {
            const ok = (await api.respond(f.id, 'cancel')) === 'ok'
            h.say(ok ? `Took back the request to ${f.label}.` : 'That did not work.')
          })
      stuff.append(
        make('div', 'once', '', make('p', '', blocked ? 'Blocked. They are not told.' : 'Asked. No answer yet.'), undo)
      )
      return
    }
    if (what === 'signs') {
      const caption = make('span', 'caption', `Hold up a sign to ${f.who || f.name}`)
      caption.ariaHidden = 'true'
      const signs = make('div', 'signs')
      for (const sign of SIGNS) {
        const b = prop(sign, signpost(sign), '', SIGN_TEXT[sign], () => holdUp(f, sign))
        const tell = (): void => void (caption.textContent = SIGN_TEXT[sign])
        b.addEventListener('focus', tell)
        b.addEventListener('mouseenter', tell)
        signs.append(b)
      }
      stuff.append(signs)
      el.append(caption)
      return
    }
    if (what === 'more') return void stuff.append(more(f))
    if (h.settings().chat)
      stuff.append(
        prop(
          'letters',
          sprite(f.unread ? 'house-letterbox-full' : 'house-letterbox'),
          f.unread ? `${f.unread} new` : 'Message',
          f.unread ? `Read ${f.unread} new from ${f.label}` : `Message ${f.label}`,
          () => api.message(f.code)
        )
      )
    const send = prop('bed', sprite('house-bed'), 'Send cat', `Send your cat to ${f.label}`, () => sendCat(f, true))
    // still a button: it says why nobody is there
    if (!f.online) send.setAttribute('aria-disabled', 'true')
    stuff.append(
      prop('signs', signpost('heart'), 'Sign', `Send ${f.label} a sign`, () => enter(f.id, 'signs')),
      send,
      prop('more', sprite('house-chest'), 'More', `More about ${f.label}`, () => enter(f.id, 'more'))
    )
  }

  /** Once in a while: what you call them, whether they may visit, and how to be rid of them. Words, on purpose. */
  function more(f: RelayFriend): HTMLElement {
    const box = make('div', 'once')
    const name = Object.assign(document.createElement('input'), {
      id: 'nickname',
      className: 'pix',
      maxLength: NAME_MAX,
      spellcheck: false,
      autocomplete: 'off',
      value: f.nick,
      placeholder: f.who || 'Who is this?'
    })
    name.dataset.k = 'nickname'
    name.setAttribute('aria-describedby', 'nickHint')
    const hint = make('p', '', 'Only you see this name.')
    hint.id = 'nickHint'
    const label = make('label', 'lbl', 'You call them')
    label.htmlFor = 'nickname'
    const save = async (): Promise<void> => {
      if (name.value.trim() !== f.nick) h.took(await api.nickname(f.code, name.value))
    }
    name.addEventListener('change', () => void save())
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void save()
    })

    const allowed = allowsVisits(h.settings(), f.code)
    const visits = key(allowed ? 'Stop their visits' : 'Allow their visits', async () =>
      h.took(await api.allowVisits(f.code, !allowed))
    )
    visits.dataset.k = 'visits'
    const remove = key('Remove', () => undefined)
    askTwice(remove, 'Remove?', async () => {
      h.say((await api.respond(f.id, 'remove')) === 'ok' ? `Removed ${f.label}.` : 'That did not work.')
    })
    const block = key('Block', () => undefined)
    askTwice(block, 'Block?', async () => {
      h.took(await api.block(f.code))
      h.say(`Blocked ${f.label}. Your messages with them are deleted here.`)
    })
    // a report blocks this friend and keeps a note on this computer; nothing is sent anywhere but the block
    const report = make('select')
    report.setAttribute('aria-label', `Report ${f.label}`)
    report.title = 'Blocks this friend and keeps a note on this computer. No text is uploaded.'
    report.append(new Option('Report and block...', ''), ...REPORT_REASONS.map((r) => new Option(REASON_LABEL[r], r)))
    report.addEventListener('change', async () => {
      if (!report.value) return
      h.took(await api.report(f.code, report.value as ReportReason))
      h.say(`Reported and blocked ${f.label}.`)
    })
    box.append(make('div', 'nick', '', label, name, hint), make('div', 'row', '', visits, remove, block, report))
    return box
  }

  async function holdUp(f: RelayFriend, sign: SignId): Promise<void> {
    const r = await api.sign(f.code, sign)
    h.say(
      r === 'sent'
        ? sign === 'heart'
          ? `Sent a heart to ${f.label}.`
          : `Sent "${SIGN_TEXT[sign]}" to ${f.label}.`
        : r === 'maybe'
          ? `Sent, but ${f.label} looks offline. A sign is not kept for later, a message is.`
          : r === 'offline'
            ? `${f.label} is offline.`
            : 'Not a friend yet.'
    )
    if (room?.id !== f.id) return
    if (r === 'sent') {
      room.cat.set('stare')
      pop(room.el, signpost(sign), 66, 20)
      await wait(700)
    }
    if (room?.id === f.id && room.what === 'signs') leave(true)
  }

  async function sendCat(f: RelayFriend, focus: boolean): Promise<void> {
    const r = await api.visit(f.code)
    // busy and offline come back as a notice from the main process
    if (r !== 'sent') return
    h.say(`Asking ${f.label}...`)
    leave(focus)
    const home = homes.get(f.id)?.el
    if (home) pop(home, sprite('fx-heart', 1), 56, -4)
  }

  // ---------- the street ----------
  let visitor: Actor | null = null
  let asker = ''
  let answering = false
  let me: Actor | null = null
  let out = false

  function drawStreet(): void {
    if (answering) return
    const waiting = h.relay().friends.filter((f) => f.kind === 'incoming')
    const f = waiting[0]
    const now = f ? JSON.stringify([f, waiting.length]) : ''
    if (now !== asker) {
      const had = ask.contains(document.activeElement)
      asker = now
      visitor?.gone()
      visitor = null
      ask.replaceChildren()
      door.classList.remove('open')
      door.disabled = !f
      door.setAttribute('aria-label', f ? `Let ${f.label} in` : 'Front door')
      if (f) {
        visitor = new Actor(art, f, 'idle', 'left').at(108)
        $('step').append(visitor.el)
        const yes = key('Let in', () => answer(f, true), 'primary')
        yes.setAttribute('aria-label', `Let ${f.label} in: accept the friend request`)
        const no = key('Decline', () => answer(f, false))
        no.setAttribute('aria-label', `Decline ${f.label}`)
        const row = make('div', 'row', '', yes, no)
        if (waiting.length > 1) row.append(make('span', '', `${waiting.length - 1} more waiting`))
        // the code is how a friend can prove it is them, for whoever wants to compare it
        const line = make('b', '', `${f.label} is at the door`)
        line.title = `${f.label} wants to be friends. Their code: ${f.code}`
        ask.append(line, row)
        if (had) yes.focus()
      }
    }
    $('ask').hidden = !f
    drawHint(!!f)
  }
  door.addEventListener('click', () => {
    const f = h.relay().friends.find((x) => x.kind === 'incoming')
    if (f && !answering) void answer(f, true)
  })

  /** One line next to your cat, about what there is to do. */
  function drawHint(asked: boolean): void {
    const { friends, trip, status } = h.relay()
    const canName = h.relay().canName && status.state === 'connected'
    const s = h.settings()
    const at = friends.find((f) => f.code === trip)
    const text = asked
      ? ''
      : at
        ? `${s.catName} is at ${at.who || at.name}'s`
        : !s.personName && canName
          ? `Friends only see "${s.catName}"`
          : friends.some((f) => f.kind === 'friend' && f.online)
            ? `Drag ${s.catName} to a window to visit`
            : ''
    $('hintText').textContent = text
    $('nameMe').hidden = asked || !!at || !!s.personName || !canName
  }
  $('nameMe').addEventListener('click', () => h.nameYourself())

  async function answer(f: RelayFriend, yes: boolean): Promise<void> {
    answering = true
    const v = visitor
    const reply = api.respond(f.id, yes ? 'accept' : 'decline').catch(() => 'error')
    door.disabled = true
    ask.replaceChildren()
    if (yes) {
      door.classList.add('open')
      await v?.walk(16)
      v?.gone()
    } else {
      v?.set('shoo', 'right')
      await wait(CALM ? 0 : 300)
      void v?.walk(640)
      await wait(CALM ? 0 : 900)
    }
    const ok = (await reply) === 'ok'
    answering = false
    asker = 'answered'
    h.say(!ok ? 'That did not work.' : yes ? `${f.label} moved in.` : `Declined ${f.label}.`)
    drawFloors()
    drawStreet()
    const home = homes.get(f.id)?.el
    if (ok && yes && home) {
      home.focus()
      home.scrollIntoView({ block: 'nearest', behavior: CALM ? 'auto' : 'smooth' })
      pop(home, sprite('fx-heart', 1), 56, 0)
    } else if (ask.childElementCount) ask.querySelector('button')!.focus()
    else (tenants().find((t) => t.tabIndex === 0) ?? $('addCode')).focus()
  }

  function drawMe(): void {
    const s = h.settings()
    const { trip, status } = h.relay()
    const anim: AnimName = status.state === 'connected' ? 'idle' : 'sleep'
    mine.setAttribute(
      'aria-label',
      `${s.catName}, your cat. To send it to a friend, open their window and pick the bed.`
    )
    if (trip) {
      out = true
      mine.classList.add('out')
      return
    }
    if (held) return
    mine.classList.remove('out')
    if (me && !out && me.is(s, anim)) return
    me?.gone()
    me = new Actor(art, s, anim, 'left')
    mine.append(me.el)
    if (!out) return
    // back from a visit: it comes along the street, as it does on the desktop
    out = false
    const cat = me.at(-420)
    void cat.walk(0).then(() => cat.set('idle', 'left'))
  }

  // ---------- your cat, picked up ----------
  let held = false
  mine.addEventListener('click', () => {
    if (!mine.dataset.dragged) pop(mine, sprite('fx-heart', 1), 38, -8)
  })
  mine.addEventListener('pointerdown', (e) => {
    if (e.button || mine.classList.contains('out')) return
    const from = { x: e.clientX, y: e.clientY }
    const box = mine.getBoundingClientRect()
    const grip = { x: e.clientX - box.left, y: e.clientY - box.top }
    let at = from
    let cat: Actor | null = null
    let over: HTMLElement | null = null
    let frame = 0
    const move = (p: { x: number; y: number }): void => {
      at = p
      cat!.el.style.transform = `translate(${p.x - grip.x}px, ${p.y - grip.y}px)`
      const hit = document.elementsFromPoint(p.x, p.y).find((n) => n.matches('button.home.friend')) as
        HTMLElement | undefined
      if (hit === (over ?? undefined)) return
      over?.classList.remove('over')
      over = hit ?? null
      over?.classList.add('over')
    }
    /** near the edge the house scrolls along */
    const crawl = (): void => {
      const r = house.getBoundingClientRect()
      const d = at.y < r.top + 36 ? -7 : at.y > r.bottom - 28 && at.y < r.bottom + 14 ? 7 : 0
      if (d) {
        house.scrollTop += d
        move(at)
      }
      frame = requestAnimationFrame(crawl)
    }
    const onMove = (m: PointerEvent): void => {
      if (!cat) {
        if (Math.hypot(m.clientX - from.x, m.clientY - from.y) < 5) return
        leave(false)
        held = true
        cat = new Actor(art, h.settings(), 'walk', 'left')
        cat.el.classList.add('held')
        document.body.append(cat.el)
        document.body.classList.add('dragging')
        mine.classList.add('out')
        crawl()
      }
      move({ x: m.clientX, y: m.clientY })
    }
    const onUp = async (u: PointerEvent): Promise<void> => {
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
      cancelAnimationFrame(frame)
      document.body.classList.remove('dragging')
      over?.classList.remove('over')
      if (!cat) return
      mine.dataset.dragged = 'yes'
      setTimeout(() => delete mine.dataset.dragged)
      const f =
        u.type === 'pointerup' && over ? h.relay().friends.find((x) => x.code === over!.dataset.code) : undefined
      if (f) void sendCat(f, false)
      // asked or not, it waits at home until they answer
      const home = mine.getBoundingClientRect()
      if (!CALM)
        await cat.el.animate(
          [{ transform: cat.el.style.transform }, { transform: `translate(${home.left}px, ${home.top}px)` }],
          { duration: 220, easing: EASE, fill: 'forwards' }
        ).finished
      cat.gone()
      held = false
      drawMe()
    }
    addEventListener('pointermove', onMove)
    addEventListener('pointerup', onUp)
    addEventListener('pointercancel', onUp)
  })
  house.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('.room, .home')) leave(false)
  })

  return {
    render(): void {
      drawFloors()
      if (room) {
        const { id, what, drawn, el } = room
        const f = friend(id)
        if (!f) {
          const had = el.contains(document.activeElement)
          leave(false)
          if (had) (tenants().find((t) => t.tabIndex === 0) ?? $('addCode')).focus()
        } else if (roomKey(f, what) !== drawn) {
          const had = el.contains(document.activeElement)
          enter(
            id,
            f.kind === 'friend' ? what : 'things',
            had && ((document.activeElement as HTMLElement).dataset.k ?? true)
          )
        }
      }
      drawStreet()
      drawMe()
    }
  }
}
