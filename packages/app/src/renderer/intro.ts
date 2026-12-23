// First-run window: three short steps. What Stray is, make your cat, friends.
import { inviteLink } from '../friends/invite'
import type { Settings } from '../settings/schema'
import type { IntroState } from '../shared'
import { introApi as api } from './bridge'
import { mountCustomise, type Customise } from './customise'
import { normalizeRecoveryKey } from '@stray/protocol'
import { addFriendMessage, restoreMessage } from './messages'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const STEPS = 3
let step = 1
let st: IntroState
let s: Settings
let customise: Customise | null = null

async function save(patch: Partial<Settings>): Promise<void> {
  try {
    s = await api.set(patch)
  } catch {
    /* refused by the validator: keep what is shown */
  }
}

function show(n: number): void {
  step = Math.min(STEPS, Math.max(1, n))
  for (let i = 1; i <= STEPS; i++) $(`step${i}`).hidden = i !== step
  document.body.dataset.step = String(step)
  $('stepLabel').textContent = `Step ${step} of ${STEPS}`
  $('back').hidden = step === 1
  $('next').textContent = step === STEPS ? 'Done' : 'Next'
  $(`h${step}`).focus()
}

/** Adds the friend typed in the box, if any. False means the box holds something that did not work. */
async function addTyped(): Promise<boolean> {
  const input = $<HTMLInputElement>('addCode')
  if (input.value.trim() === '') return true
  const res = await api.addFriend(input.value)
  $('addMsg').textContent = addFriendMessage(res, true)
  if (res.ok) {
    input.value = ''
    return true
  }
  return false
}

async function finish(): Promise<void> {
  if (!(await addTyped())) {
    $('addCode').focus()
    return
  }
  $<HTMLButtonElement>('next').disabled = true
  await api.done()
}

function copy(id: string, text: () => string | null, label: string, said: string): void {
  $(id).addEventListener('click', async () => {
    const v = text()
    if (!v) return
    try {
      await navigator.clipboard.writeText(v)
    } catch {
      $('copyMsg').textContent = `Could not copy. Type it instead: ${v}`
      return
    }
    $(id).textContent = 'Copied'
    $('copyMsg').textContent = said
    setTimeout(() => {
      $(id).textContent = label
    }, 1500)
  })
}

/** The code arrives from the server a moment after the window opens. */
function showCode(): void {
  $('myCode').textContent = st.code ?? 'Getting your code...'
  $('myCode').classList.toggle('pending', !st.code)
  $<HTMLButtonElement>('copy').disabled = !st.code
  $<HTMLButtonElement>('copyLink').disabled = !st.code
}

async function waitForCode(): Promise<void> {
  for (let i = 0; i < 60 && !st.code; i++) {
    await new Promise((r) => setTimeout(r, 500))
    st = await api.get()
  }
  showCode()
}

async function main(): Promise<void> {
  st = await api.get()
  s = st.settings
  $('appName').textContent = `Welcome to ${st.appName}`
  document.title = `Welcome to ${st.appName}`
  customise = await mountCustomise($('customiseRoot'), { settings: () => s, save })
  // the live cat stays on its ledge through every step
  $('scene').append(customise.stage)

  showCode()
  copy('copy', () => st.code, 'Copy code', 'Code copied. Send it to a friend.')
  copy(
    'copyLink',
    () => st.link ?? (st.code ? inviteLink(st.code) : null),
    'Copy invite link',
    'Link copied. Your friend opens it and is asked to add you.'
  )
  void waitForCode()
  const login = $<HTMLInputElement>('login')
  login.checked = s.startWithWindows
  login.addEventListener('change', () => void save({ startWithWindows: login.checked }))
  $('addForm').addEventListener('submit', (e) => {
    e.preventDefault()
    void addTyped()
  })

  $('keyForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const key = normalizeRecoveryKey($<HTMLInputElement>('keyInput').value)
    $('keyMsg').textContent = key ? 'Looking for your cat...' : restoreMessage('bad')
    if (!key) return
    const r = await api.restore(key).catch(() => 'offline' as const)
    $('keyMsg').textContent = restoreMessage(r)
    if (r !== 'ok') return
    st = await api.get()
    s = st.settings
    showCode()
    customise?.render()
  })

  $('back').addEventListener('click', () => show(step - 1))
  $('next').addEventListener('click', () => {
    if (step === STEPS) void finish()
    else show(step + 1)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && step > 1) {
      e.preventDefault()
      show(step - 1)
      return
    }
    // Enter moves on, except where Enter already means something (a button, a field, a list)
    const t = e.target as HTMLElement
    if (e.key === 'Enter' && !t.closest('button, input, select, textarea, summary, a')) {
      e.preventDefault()
      if (step === STEPS) void finish()
      else show(step + 1)
    }
  })
  show(1)
}

void main()
