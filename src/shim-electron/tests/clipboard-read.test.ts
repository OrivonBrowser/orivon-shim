import { describe, expect, it, vi } from 'vitest'
import { createClipboard, type ClipboardDeps } from '../clipboard.js'
import { createNativeImage } from '../native-image.js'

const images = createNativeImage({ readFile: () => undefined })

/** A page with the system's clipboard behind `read`, which asks the person as Chromium does. */
function page (start: 'prompt' | 'granted' | 'denied' | undefined, answer: 'allow' | 'refuse' | 'dismiss' | 'never' = 'allow') {
  const view = new EventTarget()
  const state = { permission: start, click: false, system: { 'text/plain': 'theirs' } as Record<string, string> }
  const status = { get state () { return state.permission ?? 'prompt' }, onchange: null as (() => void) | null }
  const read = vi.fn(async () => {
    if (state.permission !== 'granted') {
      if (state.permission === 'denied' || answer === 'refuse' || answer === 'dismiss') {
        if (answer === 'refuse') state.permission = 'denied'
        throw new DOMException('Read permission denied.', 'NotAllowedError')
      }
      if (answer === 'never') return await new Promise<never>(() => {})
      state.permission = 'granted'
    }
    return [{ types: Object.keys(state.system), getType: async (type: string) => new Blob([state.system[type]!], { type }) }]
  })
  const navigator = {
    userActivation: { get isActive () { return state.click } },
    permissions: { query: async () => { if (state.permission === undefined) throw new TypeError('unknown name'); return status } },
    clipboard: { read, write: async () => {}, writeText: async () => {} }
  }
  const document = Object.assign(new EventTarget(), {
    defaultView: view,
    getSelection: () => null,
    execCommand: (): boolean => {
      const data: Record<string, string> = {}
      document.dispatchEvent(Object.assign(new Event('copy', { cancelable: true }), { clipboardData: { setData: (type: string, value: string) => { data[type] = value } } }))
      state.system = data
      return true
    }
  })
  const of = (electron: number): any => createClipboard({ document, navigator: navigator as unknown as ClipboardDeps['navigator'], images, electron, warn: () => {} })
  return { state, read, view, of }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 5)) }

describe('clipboard reads where the person allows them', () => {
  it('reads nothing before the app reads, and asks only at a call that follows a click', async () => {
    const { state, read, view, of } = page('prompt')
    const clipboard = of(40)
    clipboard.writeText('mine')
    view.dispatchEvent(new Event('focus'))
    await settle()
    expect(read).not.toHaveBeenCalled()
    expect(clipboard.readText()).toBe('mine')
    await settle()
    expect(read).not.toHaveBeenCalled()
    state.click = true
    state.system = { 'text/plain': 'theirs' }
    clipboard.readText()
    await settle()
    expect(clipboard.readText()).toBe('theirs')
  })

  it('reads again when the window gets the focus, the call answering what it holds', async () => {
    const { state, view, of } = page('granted')
    const clipboard = of(40)
    expect(clipboard.readText()).toBe('')
    await settle()
    expect(clipboard.readText()).toBe('theirs')
    state.system = { 'text/plain': 'newer', 'text/html': '<b>newer</b>' }
    view.dispatchEvent(new Event('focus'))
    await settle()
    expect(clipboard.readHTML()).toBe('<b>newer</b>')
    expect(clipboard.availableFormats()).toEqual(['text/plain', 'text/html'])
    expect(clipboard.has('text/plain')).toBe(true)
  })

  it('waits for an allowed read where the call answers a promise', async () => {
    const { of } = page('granted')
    await expect(of(44).readText()).resolves.toBe('theirs')
  })

  it.each(['refuse', 'dismiss', 'never'] as const)('keeps what the page knows when the question is answered: %s', async (answer) => {
    const { state, read, of } = page('prompt', answer)
    const clipboard = of(44)
    await clipboard.writeText('mine')
    state.click = true
    await expect(clipboard.readText()).resolves.toBe('mine')
    await settle()
    await expect(clipboard.readText()).resolves.toBe('mine')
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('does not read where the browser has no name for the permission', async () => {
    const { state, read, of } = page(undefined)
    state.click = true
    await of(44).readText()
    await settle()
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps the formats a page cannot read while the text is the same copy', async () => {
    const { state, view, of } = page('granted')
    const clipboard = of(40)
    clipboard.write({ text: 'mine', rtf: '{rtf}' })
    clipboard.readText()
    await settle()
    expect(clipboard.readRTF()).toBe('{rtf}')
    state.system = { 'text/plain': 'theirs' }
    view.dispatchEvent(new Event('focus'))
    await settle()
    expect(clipboard.readRTF()).toBe('')
    expect(clipboard.readText()).toBe('theirs')
  })
})
