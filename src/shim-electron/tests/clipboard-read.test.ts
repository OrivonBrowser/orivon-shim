import { describe, expect, it, vi } from 'vitest'
import { createClipboard, type ClipboardDeps } from '../clipboard.js'
import { inFocusOrder, holdFocus, FOCUS_WAIT_MS } from '../focus-order.js'
import { createNativeImage } from '../native-image.js'

const images = createNativeImage({ readFile: () => undefined })

/**
 * A page with the system's clipboard behind `read`, as Orivon's behaves: an undecided permission reads `denied`, the
 * answer to `query` never changes and fires no `change`, and `read` asks the person unless the site is blocked.
 */
function page (start: 'undecided' | 'granted' | 'blocked' | undefined, answer: 'allow' | 'allowUnfocused' | 'refuse' | 'dismiss' | 'never' = 'allow') {
  const view = new EventTarget()
  const state = { permission: start, click: false, asks: 0, system: { 'text/plain': 'theirs' } as Record<string, string> }
  const refused = (): DOMException => new DOMException('Read permission denied.', 'NotAllowedError')
  const read = vi.fn(async () => {
    if (state.permission !== 'granted') {
      if (state.permission === 'blocked') throw refused()
      state.asks++
      if (answer === 'never') return await new Promise<never>(() => {})
      if (answer === 'refuse') state.permission = 'blocked'
      if (answer === 'refuse' || answer === 'dismiss') throw refused()
      await null
      state.permission = 'granted'
      // The browser's question had the focus, so the read that asked fails for want of it.
      if (answer === 'allowUnfocused') throw new DOMException('Document is not focused.', 'NotAllowedError')
    }
    return [{ types: Object.keys(state.system), getType: async (type: string) => new Blob([state.system[type]!], { type }) }]
  })
  const navigator = {
    userActivation: { get isActive () { return state.click } },
    permissions: {
      query: async () => {
        if (state.permission === undefined) throw new TypeError('unknown name')
        return { state: state.permission === 'granted' ? 'granted' : 'denied' }
      }
    },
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
  const realm = {}
  const of = (electron: number): any => createClipboard({ document, navigator: navigator as unknown as ClipboardDeps['navigator'], images, electron, warn: () => {} },
    (_mirror, atFocus) => { holdFocus(realm, atFocus) })
  return { state, read, view, document, realm, of }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 5)) }

describe('clipboard reads where the person allows them', () => {
  it('reads nothing before the app reads, and asks only at a call that follows a click', async () => {
    const { state, read, view, of } = page('undecided')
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
    const { state, read, of } = page('undecided', answer)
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

  it.each(['allow', 'allowUnfocused'] as const)('has another copy ready for the press after the one that asked: %s', async (answer) => {
    const { state, of } = page('undecided', answer)
    const clipboard = of(44)
    state.click = true
    await expect(clipboard.readText()).resolves.toBe('')
    await settle()
    state.click = false
    await expect(clipboard.readText()).resolves.toBe('theirs')
    expect(state.asks).toBe(1)
  })

  it('answers what another program copied when the person comes back and presses Paste', async () => {
    const { state, view, document, of } = page('granted')
    const clipboard = of(44)
    await expect(clipboard.readText()).resolves.toBe('theirs')
    state.system = { 'text/plain': 'copied while away' }
    Object.assign(document, { visibilityState: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    state.system = { 'text/plain': 'and again' }
    view.dispatchEvent(new Event('focus'))
    await settle()
    state.click = true
    await expect(clipboard.readText()).resolves.toBe('and again')
  })

  it('puts no question for a blocked site, and reads once it is allowed', async () => {
    const { state, of } = page('blocked')
    const clipboard = of(44)
    state.click = true
    await expect(clipboard.readText()).resolves.toBe('')
    await settle()
    expect(state.asks).toBe(0)
    state.permission = 'granted'
    await expect(clipboard.readText()).resolves.toBe('theirs')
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

  it('has the new copy when a focus handler reads', async () => {
    const { state, realm, of } = page('granted')
    const clipboard = of(40)
    clipboard.readText()
    await settle()
    state.system = { 'text/plain': 'a link' }
    const found = await new Promise<string>((resolve) => { inFocusOrder(realm, 'focus', () => { resolve(clipboard.readText()) }) })
    expect(found).toBe('a link')
  })

  it.each(['never read', 'blocked'] as const)('holds no focus where the app %s', async (why) => {
    const { realm, of } = page(why === 'blocked' ? 'blocked' : 'granted')
    const clipboard = of(40)
    if (why === 'blocked') clipboard.readText()
    await settle()
    let delivered = false
    inFocusOrder(realm, 'focus', () => { delivered = true })
    expect(delivered).toBe(true)
  })

  it('holds a focus no longer than the wait for a read that does not answer', async () => {
    const { read, realm, of } = page('granted')
    const clipboard = of(40)
    clipboard.readText()
    await settle()
    read.mockImplementation(async () => await new Promise<never>(() => {}))
    const started = Date.now()
    await new Promise<void>((resolve) => { inFocusOrder(realm, 'focus', resolve) })
    expect(Date.now() - started).toBeGreaterThanOrEqual(FOCUS_WAIT_MS - 5)
  })
})
