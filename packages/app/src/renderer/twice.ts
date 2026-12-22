// A second click in the same place, for things that cannot be undone. No dialog, no timer to beat:
// leaving the button (blur) puts it back as it was.
export function askTwice(b: HTMLElement, question: string, fn: () => void | Promise<void>): void {
  const text = b.textContent
  const reset = (): void => {
    b.textContent = text
    b.classList.remove('warn')
    delete b.dataset.asked
  }
  b.addEventListener('blur', reset)
  b.addEventListener('click', () => {
    if (b.dataset.asked) {
      reset()
      void fn()
      return
    }
    b.dataset.asked = 'yes'
    b.textContent = question
    b.classList.add('warn')
  })
}
