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
  private async cdp(page: string, method: string, params: object): Promise<Record<string, unknown>> {
    const list = (await (await fetch(`http://127.0.0.1:${this.port}/json`)).json()) as {
      url: string
      webSocketDebuggerUrl: string
    }[]
    const t = list.find((x) => x.url === `app://stray/static/${page}.html`)
    if (!t) throw new Error(`no ${page} window`)
    const ws = new WebSocket(t.webSocketDebuggerUrl)
    try {
      await new Promise((r, j) => ws.once('open', r).once('error', j))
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
    const r = await this.cdp(page, 'Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data as string, 'base64'))
  }
  text(id: string, page = 'settings'): Promise<string> {
    return this.js(page, `document.getElementById(${JSON.stringify(id)}).textContent`)
  }
  click(sel: string, page = 'settings'): Promise<void> {
    return this.js(page, `document.querySelector(${JSON.stringify(sel)}).click()`)
  }
  /** a button by its words, inside a friend's row */
  rowClick(label: string): Promise<void> {
    return this.js(
      'settings',
      `[...document.querySelectorAll('#friendList li button')].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click()`
    )
  }
  type(id: string, value: string, page = 'settings'): Promise<void> {
    return this.js(
      page,
      `(() => { const t = document.getElementById('${id}'); t.value = ${JSON.stringify(value)}; t.dispatchEvent(new Event('input')) })()`
    )
  }
  row(): Promise<string> {
    return this.js('settings', `document.getElementById('friendList').innerText.replace(/\\s+/g, ' ')`)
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
  const server = await FakeSupabase.start(2, PORT)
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
    await a.js('settings', `document.getElementById('addForm').requestSubmit()`)
    await until('B sees the request', async () => (await b.row()).includes('Alma wants to be friends'))
    await b.rowClick('Accept')
    await until('A sees B online', async () => (await a.row()).includes('Bean online'))
    await until('B sees A online', async () => (await b.row()).includes('Alma online'))

    console.log('--- A loses its connection, as after sleep')
    server.cut(await uidOf(server, codeA))
    await until('B sees A go', async () => (await b.row()).includes('Alma offline'))
    await until('B sees A online again', async () => (await b.row()).includes('Alma online'))
    await b.rowClick('Send cat')
    await until("B's cat is on A's screen", () => a.js('overlay', '!!__strayReport().visitor'))
    await until("B's cat is home", () =>
      b.js('overlay', `__strayReport().cat.mode !== 'away' && !__strayReport().visitor`)
    )
    await until('A is alone again', () => a.js('overlay', '!__strayReport().visitor'), 60_000)
    await wait(6000)

    console.log('--- a sign answered in own words')
    await b.rowClick('Sign')
    await b.rowClick('lunch?')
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
    await until('B: counted in the list', async () => (await b.row()).includes('Message (1)'))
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
    await until('A: a new cat without friends', async () => (await a.row()).startsWith('No friends yet'))
    await a.type('keyInput', key.toUpperCase().replace(/-/g, ' '))
    await a.js('settings', `document.getElementById('keyForm').requestSubmit()`)
    await until('A: friends are back', async () => (await a.row()).includes('Bean online'))
    if ((await a.text('myCode')) !== codeA) throw new Error('another friend code')
    await until('B sees A online', async () => (await b.row()).includes('Alma online'))
    if (!(await a.js<string>('settings', `document.getElementById('name').value`)).includes('Alma'))
      throw new Error('the cat did not get its name back')

    console.log('--- the same key on another computer')
    c.start({ ...quiet })
    await wait(4000)
    await c.settings()
    await until('C connects', async () => (await c.text('connTitle')) === 'Connected')
    await c.type('keyInput', key)
    await c.js('settings', `document.getElementById('keyForm').requestSubmit()`)
    await until('C has the cat and the friend', async () => (await c.row()).includes('Bean online'))
    await until(
      'A says where its cat is',
      async () => (await a.text('connTitle')) === 'Your cat is on another computer',
      40_000
    )
    await a.shot('settings', 'moved-A')
    await a.click('#bringBack')
    await until('A has it back', async () => (await a.row()).includes('Bean'), 40_000)
    await until(
      'C says where its cat is',
      async () => (await c.text('connTitle')) === 'Your cat is on another computer',
      40_000
    )
    await c.click('#startNew')
    await until(
      'C has a new cat',
      async () => (await c.text('connTitle')) === 'Connected' && (await c.text('myCode')) !== codeA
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

    console.log('--- delete all my data')
    const uid = await uidOf(server, codeA)
    await a.click('#deleteAll')
    await a.click('#confirmYes')
    await until(
      'nothing about A on the server',
      async () =>
        (await count(`select (select count(*) from stray.pets where user_id = '${uid}' and friend_code = '${codeA}')
        + (select count(*) from stray.friendships where '${uid}' in (requester, addressee)) n`)) === 0
    )
    await until('B has no friend left', async () => (await b.row()).startsWith('No friends yet'), 40_000)
    await until('A shows the intro', () => a.js('intro', 'true'))
    console.log('ALL OK')
  } catch (e) {
    console.log(`FAIL ${(e as Error).message}`)
    for (const x of apps) console.log(`--- log ${x.name}\n${x.log().split('\n').slice(-25).join('\n')}`)
    process.exitCode = 1
  } finally {
    for (const x of apps) await x.stop()
    await server.stop()
    execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' })
    rmSync(TMP, { recursive: true, force: true })
  }
}
const uidOf = async (s: FakeSupabase, code: string): Promise<string> =>
  ((await s.db.pg.query(`select user_id from stray.pets where friend_code = '${code}'`)).rows[0] as { user_id: string })
    .user_id
void main()
