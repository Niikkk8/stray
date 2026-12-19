// "Add <code> as a friend?" The only thing an invite link can do is ask this question.
import { inviteApi as api } from './bridge'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

async function main(): Promise<void> {
  const st = await api.get()
  $('q').textContent = `Add ${st.code} as a friend?`
  $('note').textContent = st.relay
    ? 'They will get a request and need to accept before their cat can visit you.'
    : 'Their cat will be able to visit your screen. You can remove them any time in Settings.'
  const yes = $<HTMLButtonElement>('yes')
  const no = $<HTMLButtonElement>('no')
  let answered = false
  const close = (): Promise<unknown> => api.answer(false)
  no.addEventListener('click', () => void close())
  yes.addEventListener('click', async () => {
    if (answered) return
    answered = true
    yes.hidden = true
    const r = await api.answer(true)
    $('result').textContent = r.message
    $('note').hidden = true
    no.textContent = 'Close'
    no.focus()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      void close()
    }
  })
  // the safe answer has the focus: a stray Enter must not add anyone
  no.focus()
}

void main()
