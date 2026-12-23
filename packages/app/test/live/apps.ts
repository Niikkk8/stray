// Two (then three) real Stray apps on this computer, driven through their own windows, against the
// stand-in server of the tests (the real SQL, no internet). Run by hand: it shows cats on your screen
// for a few minutes and rebuilds dist/ for the real server when it is done.
//   npm run try-apps -w @stray/app
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { FakeSupabase } from '../fakeSupabase'

const PORT = 54399
const electron = join('..', '..', 'node_modules', 'electron', 'dist', 'electron.exe')
const TMP = mkdtempSync(join(tmpdir(), 'stray-apps-'))
const SHOTS = join('captures', 'apps')
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function until(what: string, ok: () => Promise<unknown> | unknown, ms = 30_000): Promise<void> {
  const t0 = Date.now()
  let got: unknown
  while (Date.now() - t0 < ms) {
    try {
      got = await ok()
      if (got) return console.log(`ok   ${what} (${((Date.now() - t0) / 1000).toFixed(1)} s)`)
    } catch (e) {
      got = (e as Error).message
    }
    await wait(250)
  }
  throw new Error(`${what}: ${JSON.stringify(got)}`)
}

/** runs in the page: controls that are shown but have something else under the pointer */
const SETTLE =
  'await Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 1500))])'
const SWEEP = `(async () => {
  ${SETTLE}
  const out = []
  const kept = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth).map((e) => [e, e.scrollTop, e.scrollLeft])
  for (const el of document.querySelectorAll('button, input, select, textarea, a[href], summary')) {
    if (el.disabled || el.closest('[hidden], [inert]') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    const c = el.getBoundingClientRect()
    if (c.width < 2 || c.height < 2) continue
    const t = document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2)
    if (el.matches('button.home') && t && t.closest('.room')) continue
    if (el.contains(t) || (t && t.closest('label')?.control === el)) continue
    const say = (e) => e ? e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ').join('.') : '') : 'nothing'
    out.push(say(el) + ' "' + (el.textContent || el.ariaLabel || '').trim().slice(0, 30) + '" under ' + say(t))
  }
  for (const [e, top, left] of kept) { e.scrollTop = top; e.scrollLeft = left }
  return out
})()`
const covered = new Set<string>()

class App {
  private child: ChildProcess | null = null
  readonly dir: string
  constructor(
    readonly name: string,
    private port: number
  ) {
    this.dir = join(TMP, name)
  }
  start(settings?: Record<string, unknown>): void {
    mkdirSync(this.dir, { recursive: true })
    if (settings) writeFileSync(join(this.dir, 'settings.json'), JSON.stringify({ introDone: true, ...settings }))
    this.child = spawn(electron, ['.', ...this.args()], { stdio: 'ignore' })
  }
  private args(): string[] {
    return [`--user-data-dir=${this.dir}`, `--remote-debugging-port=${this.port}`]
  }
  async stop(): Promise<void> {
    if (this.child?.pid && this.child.exitCode === null)
      execFileSync('taskkill', ['/T', '/F', '/PID', String(this.child.pid)], { stdio: 'ignore' })
    this.child = null
    await wait(1000)
  }
  /** Starting Stray a second time opens Settings. */
  async settings(): Promise<void> {
    spawn(electron, ['.', ...this.args()], { stdio: 'ignore' })
    await until(`${this.name}: Settings opens`, () =>
      this.js('settings', '!!document.querySelector("#connTitle").textContent')
    )
    await this.js('settings', '__showTab("friends")')
  }
  private async cdp(page: string, method: string, params: object, look?: string): Promise<Record<string, unknown>> {
    const list = (await (await fetch(`http://127.0.0.1:${this.port}/json`)).json()) as {
      url: string
      webSocketDebuggerUrl: string
    }[]
    const t = list.find((x) => x.url === `app://stray/static/${page}.html`)
    if (!t) throw new Error(`no ${page} window`)
    const ws = new WebSocket(t.webSocketDebuggerUrl)
    try {
      await new Promise((r, j) => ws.once('open', r).once('error', j))
      if (look) {
        const set = new Promise((r) => ws.once('message', r))
        const features = [{ name: 'prefers-color-scheme', value: look }]
        ws.send(JSON.stringify({ id: 0, method: 'Emulation.setEmulatedMedia', params: { features } }))
        await set
        await wait(300)
      }
      const answer = new Promise<Record<string, unknown>>((r) =>
        ws.once('message', (d) => r(JSON.parse(String(d)) as Record<string, unknown>))
      )
      ws.send(JSON.stringify({ id: 1, method, params }))
      return (await answer).result as Record<string, unknown>
    } finally {
      ws.close()
    }
  }
  async js<T = unknown>(page: string, expression: string): Promise<T> {
    const r = await this.cdp(page, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
    return (r.result as { value: T }).value
  }
  async shot(page: string, name: string): Promise<void> {
    await this.sweep()
    for (const look of ['dark', 'light']) {
      const r = await this.cdp(page, 'Page.captureScreenshot', { format: 'png' }, look)
      writeFileSync(join(SHOTS, `${name}-${look}.png`), Buffer.from(r.data as string, 'base64'))
    }
  }
  text(id: string, page = 'settings'): Promise<string> {
    return this.js(page, `document.getElementById(${JSON.stringify(id)}).textContent`)
  }
  /** a real mouse click: it fails like a person's would when something lies over the control */
  async click(sel: string, page = 'settings'): Promise<void> {
    const q = `document.querySelector(${JSON.stringify(sel)})`
    const r = await this.js<{ x: number; y: number; top: string }>(
      page,
      `(async () => { ${SETTLE}; const b = ${q}; const tab = b.closest('#cat, #friends, #preferences, #about'); if (tab && document.body.dataset.tab !== tab.id) { document.getElementById('tab-' + tab.id).click(); ${SETTLE} } b.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
        const c = b.getBoundingClientRect(); const x = c.x + c.width / 2; const y = c.y + c.height / 2
        const t = document.elementFromPoint(x, y)
        return { x, y, top: b.contains(t) || (t && t.closest('label')?.control === b) ? '' : t ? t.id || String(t.className) || t.tagName : 'outside the window' } })()`
    )
    if (r.top) throw new Error(`${this.name}: ${sel} on ${page} is covered by "${r.top}"`)
    for (const type of ['mousePressed', 'mouseReleased'])
      await this.cdp(page, 'Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 })
    await wait(120)
    await this.sweep()
  }
  /** every control a person can see, on every open window: is it the thing under the pointer? */
  async sweep(): Promise<void> {
    for (const page of ['settings', 'chat', 'intro', 'invite']) {
      let found: string[]
      try {
        found = await this.js<string[]>(page, SWEEP)
      } catch (e) {
        if (/no \w+ window/.test((e as Error).message)) continue
        throw e
      }
      for (const x of found) covered.add(`${page}: ${x}`)
    }
  }
  /** opens a friend's window and picks something in the room by its words; stays in the room if it is there */
  async pick(friend: string, ...words: string[]): Promise<void> {
    const find = (word: string): string =>
      `[...document.querySelectorAll('.room button')].find((b) => (b.textContent || b.ariaLabel).startsWith(${JSON.stringify(word)}))`
    await this.js(
      'settings',
      `(() => {
        const w = [...document.querySelectorAll('button.home')].find((b) => b.title === ${JSON.stringify(friend)})
        const open = w.ariaExpanded === 'true'
        if (open && ${find(words[0]!)}) return
        if (open) w.click()
        w.setAttribute('data-test', '1')
      })()`
    )
    if (await this.js('settings', `!!document.querySelector('button.home[data-test]')`)) {
      // another room may lie over this window: close it first, as a person would
      for (let i = 0; i < 4 && (await this.js('settings', `!!document.querySelector('.room')`)); i++) {
        await this.keys('Escape')
        await wait(400)
      }
      await this.click('[data-test]')
      await this.js('settings', `document.querySelector('[data-test]')?.removeAttribute('data-test')`)
    }
    for (const word of words) {
      await this.js('settings', `(${find(word)}).setAttribute('data-test', '1')`)
      await this.click('[data-test]')
      await this.js('settings', `document.querySelector('[data-test]')?.removeAttribute('data-test')`)
    }
  }
  /** real key presses, one after the other */
  async keys(...names: string[]): Promise<void> {
    const code: Record<string, number> = {
      Tab: 9,
      Enter: 13,
      Escape: 27,
      ArrowLeft: 37,
      ArrowUp: 38,
      ArrowRight: 39,
      ArrowDown: 40,
      End: 35,
      Home: 36
    }
    for (const key of names) {
      const at = { key, code: key, windowsVirtualKeyCode: code[key] ?? key.toUpperCase().charCodeAt(0) }
      const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined
      await this.cdp('settings', 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...at })
      await this.cdp('settings', 'Input.dispatchKeyEvent', { type: 'keyUp', ...at })
      await wait(60)
    }
  }
  /** what the keyboard is on */
  at(): Promise<string> {
    return this.js(
      'settings',
      `document.activeElement.ariaLabel || document.activeElement.textContent || document.activeElement.id`
    )
  }
  mouse(type: string, x: number, y: number): Promise<unknown> {
    const buttons = type === 'mouseReleased' ? 0 : 1
    return this.cdp('settings', 'Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 })
  }
  middle(sel: string): Promise<{ x: number; y: number }> {
    return this.js(
      'settings',
      `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`
    )
  }
  type(id: string, value: string, page = 'settings'): Promise<void> {
    return this.js(
      page,
      `(() => { const t = document.getElementById('${id}'); t.value = ${JSON.stringify(value)}; t.dispatchEvent(new Event('input')) })()`
    )
  }
  /** who lives in the house and who is at the door */
  row(): Promise<string> {
    return this.js(
      'settings',
      `[...document.querySelectorAll('button.home')].map((b) => b.ariaLabel).join('; ') + [...document.querySelectorAll('#ask b, #nobodyHome:not([hidden])')].map((b) => ' | ' + b.textContent).join('')`
    )
  }
  /** Presses a button on a sign on the desktop, where it was drawn. */
  async press(key: string): Promise<void> {
    await until(`${this.name}: the sign has "${key}"`, () =>
      this.js('overlay', `__strayReport().buttons.some((b) => b.key === '${key}')`)
    )
    await wait(400)
    await this.js(
      'overlay',
      `(() => { const b = __strayReport().buttons.find((b) => b.key === '${key}'); const at = { clientX: b.x + b.w / 2, clientY: b.y + b.h / 2, button: 0, bubbles: true }; window.dispatchEvent(new MouseEvent('mousedown', at)); window.dispatchEvent(new MouseEvent('mouseup', at)) })()`
    )
  }
  async send(text: string): Promise<void> {
    await this.type('text', text, 'chat')
    await this.js(
      'chat',
      `document.getElementById('text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`
    )
  }
  talk(): Promise<string> {
    return this.js('chat', `document.getElementById('list').innerText`)
  }
  log(): string {
    const f = join(this.dir, 'log.txt')
    return existsSync(f) ? readFileSync(f, 'utf8') : ''
  }
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  const server = await FakeSupabase.start(4, PORT)
  const env = { ...process.env, STRAY_SUPABASE_URL: server.url, STRAY_SUPABASE_PUBLISHABLE_KEY: 'test' }
  execFileSync(process.execPath, ['scripts/build.mjs'], { env, stdio: 'inherit' })
  const quiet = { autoVisits: false, wander: false }
  const a = new App('A', 9331)
  const b = new App('B', 9332)
  const c = new App('C', 9333)
  const apps = [a, b, c]
  const count = async (sql: string): Promise<number> =>
    Number(((await server.db.pg.query(sql)).rows[0] as { n: number | string }).n)
  try {
    a.start({ catName: 'Alma', coat: 'black', ...quiet })
    b.start({ catName: 'Bean', coat: 'cream', ...quiet })
    await wait(4000)
    await a.settings()
    await b.settings()
    await until('A connects', async () => (await a.text('connTitle')) === 'Connected')
    await until('B connects', async () => (await b.text('connTitle')) === 'Connected')
    const codeA = await a.text('myCode')
    const codeB = await b.text('myCode')

    await a.type('addCode', codeB)
    await a.click('#addForm button')
    await until('B sees the request', async () => (await b.row()).includes('Alma is at the door'))
    await b.sweep()
    await b.click('#ask .primary')
    await until('A sees B online', async () => (await a.row()).includes('Bean, online'))
    await until('B sees A online', async () => (await b.row()).includes('Alma, online'))

    for (const x of [a, b])
      for (const tab of ['cat', 'preferences', 'about', 'friends']) {
        await x.click(`#tab-${tab}`)
        await wait(400)
        await x.sweep()
      }
    await names(a, b)
    await keyboard(a)

    console.log('--- A loses its connection, as after sleep')
    server.cut(await uidOf(server, codeA))
    await until('B sees A go', async () => (await b.row()).includes('Alma, offline'))
    await until('B sees A online again', async () => (await b.row()).includes('Alma, online'))
    await b.pick('Alma', 'Send cat')
    await until("B's cat is on A's screen", () => a.js('overlay', '!!__strayReport().visitor'))
    await until("B's cat is home", () =>
      b.js('overlay', `__strayReport().cat.mode !== 'away' && !__strayReport().visitor`)
    )
    await until('A is alone again', () => a.js('overlay', '!__strayReport().visitor'), 60_000)
    await wait(6000)

    console.log('--- a sign answered in own words')
    await b.pick('Alma', 'Sign', 'lunch?')
    await a.press('write')
    await until(
      'A: Messages opens on that sign',
      async () => (await a.text('aboutText', 'chat')) === 'Answering "lunch?"'
    )
    await a.send('in 20, <b onclick=alert(1)>ramen</b> https://example.com')
    await until('A: it is on the server or already picked up', async () => /PC|Sent/.test(await a.talk()))
    await b.press('open')
    await until('B reads it as plain text, under its sign', async () => {
      const t = await b.talk()
      return t.includes('to your "lunch?"') && t.includes('in 20, <b onclick=alert(1)>ramen</b> https://example.com')
    })
    if (await b.js('chat', `!!document.querySelector('#list b, #list a')`)) throw new Error('markup came through')
    await until(
      'the server has forgotten it',
      async () => (await count('select count(*) n from stray.chat_messages')) === 0
    )
    await b.shot('chat', 'chat-B')
    await until('A sees it is no longer waiting', async () => (await a.talk()).includes('Sent'), 90_000)
    await a.shot('chat', 'chat-A')
    if (/ramen/.test(a.log() + b.log())) throw new Error('a log holds message text')
    for (const x of [a, b])
      if (readFileSync(join(x.dir, 'chats.bin')).includes('ramen')) throw new Error('chats.bin is not encrypted')

    console.log('--- do not disturb')
    await b.js('chat', 'window.close()')
    await b.click('[data-key="doNotDisturb"]')
    await wait(500)
    await a.send('are you there')
    await until('B: counted in the list', async () => (await b.row()).includes('1 new message'))
    await wait(3000)
    if (await b.js('overlay', `__strayReport().buttons.length > 0`)) throw new Error('a sign came up in Do not disturb')
    console.log('ok   B: no cat, no sign')
    await b.click('[data-key="doNotDisturb"]')

    console.log('--- messages off')
    await b.click('[data-key="chat"]')
    await wait(1000)
    await a.send('hello?')
    await until('A is told', async () => (await a.talk()).includes('They have messages switched off'))
    await b.click('[data-key="chat"]')
    await a.js('chat', 'window.close()')

    console.log('--- A changes its friend code while B is writing')
    await b.pick('Alma', '1 new')
    await until('B: Messages shows A', async () => (await b.text('who', 'chat')) === 'Alma')
    const before = await b.talk()
    await b.type('text', 'half a sentence', 'chat')
    await a.js('settings', `document.getElementById('newCode').focus()`)
    await a.click('#newCode')
    await until('A is asked first', async () => (await a.text('codeMsg')).startsWith('Your old code'))
    await a.shot('settings', 'code-asked')
    await a.click('#newCode')
    await until('A has a new code', async () => (await a.text('myCode')) !== codeA)
    await a.shot('settings', 'code-new')
    const newA = await a.text('myCode')
    await until('B still has A', async () => (await b.row()).includes('Alma, online'))
    await wait(16_000) // B reads the list
    const box = (): Promise<string> => b.js('chat', `document.getElementById('text').value`)
    if ((await b.talk()) !== before || (await box()) !== 'half a sentence')
      throw new Error('B lost the talk or the words')
    await b.send('with the new code')
    await b.js('chat', 'window.close()')

    console.log('--- a friend leaves while B is writing to them, with another friend in the row')
    c.start({ catName: 'Coco', ...quiet })
    await wait(4000)
    await c.settings()
    await until('C connects', async () => (await c.text('connTitle')) === 'Connected')
    await c.type('addCode', codeA)
    await c.click('#addForm button')
    await until('the old code is dead', async () => (await c.text('addMsg')) === 'No cat has that code.')
    await c.type('addCode', codeB)
    await c.click('#addForm button')
    await until('B sees the request', async () => (await b.row()).includes('Coco is at the door'))
    await b.sweep()
    await b.click('#ask .primary')
    await until('C sees B', async () => (await c.row()).includes('Bean, online'))
    await b.pick('Coco', 'Message')
    await until('B: Messages shows C', async () => (await b.text('who', 'chat')) === 'Coco')
    await b.type('text', 'only for Coco', 'chat')
    await c.pick('Bean', 'More', 'Remove')
    await c.pick('Bean', 'Remove?')
    await until('B is told', async () => (await b.text('goneText', 'chat')).startsWith('Coco is no longer'), 40_000)
    if (!(await b.js('chat', `document.querySelector('footer').hidden && document.getElementById('talk').hidden`)))
      throw new Error('there is still somebody to write to')
    if ((await b.text('unsent', 'chat')) !== 'Not sent: only for Coco') throw new Error('the words are gone')
    await b.shot('chat', 'friend-left')
    await b.click('#cats .cat', 'chat')
    await until('B picks A', async () => (await b.text('who', 'chat')) === 'Alma')
    if ((await box()) !== '') throw new Error('the words went to somebody else')
    await b.js('chat', 'window.close()')
    await c.stop()
    rmSync(c.dir, { recursive: true, force: true })

    console.log('--- A is uninstalled with its data, then installed again')
    await a.click('#keyShow')
    await until('A: the key shows', async () => /^(\w{4}-){6}\w{4}$/.test(await a.text('keyText')))
    const key = await a.text('keyText')
    await a.shot('settings', 'key-A')
    await a.stop()
    rmSync(a.dir, { recursive: true, force: true })
    a.start({ ...quiet })
    await wait(4000)
    await a.settings()
    await until('A: a new cat without friends', async () => (await a.row()).includes('Nobody lives here yet'))
    await a.type('keyInput', key.toUpperCase().replace(/-/g, ' '))
    await a.click('#keyForm button')
    await until('A: friends are back', async () => (await a.row()).includes('Bean, online'))
    if ((await a.text('myCode')) !== newA) throw new Error('another friend code')
    await until('B sees A online', async () => (await b.row()).includes('Alma, online'))
    if (!(await a.js<string>('settings', `document.getElementById('name').value`)).includes('Alma'))
      throw new Error('the cat did not get its name back')

    console.log('--- the same key on another computer')
    c.start({ ...quiet })
    await wait(4000)
    await c.settings()
    await until('C connects', async () => (await c.text('connTitle')) === 'Connected')
    await c.type('keyInput', key)
    await c.click('#keyForm button')
    await until('C has the cat and the friend', async () => (await c.row()).includes('Bean, online'))
    await until(
      'A says where its cat is',
      async () => (await a.text('connTitle')) === 'Your cat is on another computer',
      40_000
    )
    await a.shot('settings', 'moved-A')
    await a.click('#bringBack')
    await until('A has it back', async () => (await a.row()).includes('Bean'), 40_000)
    await until('and the line that says so goes away', () =>
      a.js('settings', `document.getElementById('friendMsg').className.includes('old')`)
    )
    await until(
      'C says where its cat is',
      async () => (await c.text('connTitle')) === 'Your cat is on another computer',
      40_000
    )
    await c.click('#startNew')
    await until(
      'C has a new cat',
      async () => (await c.text('connTitle')) === 'Connected' && (await c.text('myCode')) !== newA
    )

    console.log('--- the sign-in cannot be opened any more (Windows was reset)')
    await c.stop()
    writeFileSync(join(c.dir, 'online-session.bin'), 'not encrypted with this key')
    writeFileSync(join(c.dir, 'recovery.bin'), 'nor this')
    c.start()
    await wait(4000)
    await c.settings()
    await until('C is told', () => c.js('settings', `!document.getElementById('signInLost').hidden`))
    if (!existsSync(join(c.dir, 'online-session.bin.unreadable'))) throw new Error('the old sign-in is gone')

    await forty(server, a, newA)

    console.log('--- delete all my data')
    const uid = await uidOf(server, newA)
    await a.click('#deleteAll')
    await a.click('#confirmYes')
    await until(
      'nothing about A on the server',
      async () =>
        (await count(`select (select count(*) from stray.pets where user_id = '${uid}' and friend_code = '${newA}')
        + (select count(*) from stray.friendships where '${uid}' in (requester, addressee)) n`)) === 0
    )
    await until('B has no friend left', async () => (await b.row()).includes('Nobody lives here yet'), 40_000)
    await until('A shows the intro', () => a.js('intro', 'true'))
    await a.sweep()
    console.log('ALL OK')
  } catch (e) {
    console.log(`FAIL ${(e as Error).message}`)
    for (const x of apps) console.log(`--- log ${x.name}\n${x.log().split('\n').slice(-25).join('\n')}`)
    process.exitCode = 1
  } finally {
    console.log(`--- covered controls: ${covered.size}`)
    for (const x of covered) console.log(`COVERED ${x}`)
    for (const x of apps) await x.stop()
    await server.stop()
    execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' })
    rmSync(TMP, { recursive: true, force: true })
  }
}

/** Whose cat it is: a name you give yourself, a name you give a friend, and what Windows says. */
async function names(a: App, b: App): Promise<void> {
  console.log('--- names')
  const say = (x: App, name: string): Promise<void> =>
    x.js(
      'settings',
      `(() => { const p = document.getElementById('person'); p.value = ${JSON.stringify(name)}; p.dispatchEvent(new Event('change')) })()`
    )
  await say(b, 'Niket')
  await until('A sees whose cat Bean is', async () => (await a.row()).includes('Niket (Bean), online'), 40_000)
  await a.pick('Niket (Bean)', 'More')
  await a.shot('settings', 'more-A')
  await a.js(
    'settings',
    `(() => { const n = document.getElementById('nickname'); n.value = 'Nik'; n.dispatchEvent(new Event('change')) })()`
  )
  await until('A calls them something else', async () => (await a.row()).includes('Nik (Bean), online'))
  if (/Nik\b/.test(await b.row())) throw new Error('B can see the nickname')
  await b.pick('Alma', 'Send cat')
  await until("the cat on A's desktop says whose it is", () =>
    a.js('overlay', `__strayReport().visitor?.name === "Nik's Bean"`)
  )
  await until('A is alone again', () => a.js('overlay', '!__strayReport().visitor'), 60_000)
  await wait(5000)
  await a.pick('Nik (Bean)', 'Send cat')
  await until('the trip is told by name', () => /home from Nik \(Bean\)/.test(a.log()), 60_000)
  await wait(3000)
  await a.pick('Nik (Bean)', 'More')
  await a.js(
    'settings',
    `(() => { const n = document.getElementById('nickname'); n.value = ''; n.dispatchEvent(new Event('change')) })()`
  )
  await say(b, '')
  await until('A: back to the cat alone', async () => (await a.row()).startsWith('Bean, online'), 40_000)
  await a.keys('Escape', 'Escape')
  await wait(5000)
}

/** The friends page without a mouse. */
async function keyboard(a: App): Promise<void> {
  console.log('--- only the keyboard')
  const on = async (what: string, start: string): Promise<void> => {
    const got = await a.at()
    if (!got.startsWith(start)) throw new Error(`${what}: the keyboard is on "${got}"`)
    console.log(`ok   ${what}`)
  }
  await a.js('settings', `document.querySelector('[role=tab][aria-selected=true]').focus()`)
  await a.keys('Tab')
  await on('Tab goes from the tabs to the windows', 'Bean, online')
  await a.keys('Enter')
  await on('Enter opens the room on its first thing', 'Message Bean')
  await a.keys('ArrowRight')
  await on('arrows go from thing to thing', 'Send Bean a sign')
  await a.keys('Enter')
  await on('the signs', 'break')
  await a.shot('settings', 'keyboard-A')
  await a.keys('Escape')
  await on('Escape goes back to the sign', 'Send Bean a sign')
  await a.keys('Escape')
  await on('and then to the window', 'Bean, online')
  await a.keys('Tab')
  await on('Tab goes on to the street', 'Add your name')
  await a.keys('Tab')
  await on('and to your cat', 'Alma, your cat')
}

/** A full house, seeded on the server. The first row belongs to a real app, the rest are cats without one. */
async function forty(server: FakeSupabase, a: App, codeA: string): Promise<void> {
  console.log('--- 40 friends')
  const cats = 'Pickle Olive Tofu Mochi Pepper Waffle Sesame Biscuit Clover Nacho Pesto Maple Juniper'.split(' ')
  const me = await uidOf(server, codeA)
  const pg = server.db.pg
  for (let i = 0; i < 39; i++) {
    const { uid } = await server.db.cat(i === 6 ? 'Sir Pounce of the Long Rug'.slice(0, 24) : cats[i % cats.length]!)
    if (i % 3 === 0) await server.db.rpc(uid, 'set_person_name', { p_name: i ? `Niket ${i}` : 'Niket' })
    await pg.query(`insert into stray.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [
      uid,
      me
    ])
  }
  const n = (): Promise<number> => a.js('settings', `document.querySelectorAll('button.home').length`)
  await until('A sees all 40', async () => (await n()) === 40, 60_000)
  await a.js('settings', `document.querySelector('button.home').focus()`)
  await a.keys('End')
  if (
    !(await a.js(
      'settings',
      `(() => { const all = [...document.querySelectorAll('button.home')]; const r = all[39].getBoundingClientRect(), h = document.getElementById('house').getBoundingClientRect(); return document.activeElement === all[39] && r.bottom <= h.bottom + 1 })()`
    ))
  )
    throw new Error('End does not reach the last window')
  await a.shot('settings', 'forty-end')
  await a.keys('Enter')
  if (
    !(await a.js(
      'settings',
      `(() => { const r = document.querySelector('.room').getBoundingClientRect(), h = document.getElementById('house').getBoundingClientRect(); return r.top >= h.top - 1 && r.bottom <= h.bottom + 1 })()`
    ))
  )
    throw new Error('the last room is cut off')
  await a.keys('Escape', 'b', 'e', 'a')
  if (!(await a.at()).startsWith('Bean')) throw new Error('typing a name does not find it')
  console.log('ok   End, the last room, typing a name')
  await a.shot('settings', 'forty')
  const from = await a.middle('#me')
  const to = await a.middle('button.home')
  await a.mouse('mousePressed', from.x, from.y)
  for (let i = 1; i <= 12; i++)
    await a.mouse('mouseMoved', from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12)
  await a.shot('settings', 'drag')
  await a.mouse('mouseReleased', to.x, to.y)
  await until('dropping the cat on a window sends it there', () =>
    a.js('settings', `document.querySelector('button.home').classList.contains('two')`)
  )
  await a.shot('settings', 'visiting')
  await until('and it comes home', () => a.js('settings', `!document.querySelector('.home.two, #me.out')`), 60_000)
}

const uidOf = async (s: FakeSupabase, code: string): Promise<string> =>
  ((await s.db.pg.query(`select user_id from stray.pets where friend_code = '${code}'`)).rows[0] as { user_id: string })
    .user_id
void main()
