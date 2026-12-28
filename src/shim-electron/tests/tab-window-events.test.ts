// The first window's events, over a page that says what a browser would.

import { describe, expect, it } from 'vitest'
import { EventEmitter } from '../emitter.js'
import { holdFocus } from '../focus-order.js'
import type { RealmGlobal } from '../seams.js'
import { watchTabWindow, type TabWindow } from '../tab-window-events.js'

interface Page {
  readonly global: RealmGlobal
  readonly state: { focused: boolean, hidden: boolean, full: unknown, maximized: boolean, position: number[], title: string }
  readonly view: EventTarget
  readonly document: EventTarget
  readonly listeners: string[]
}

function page (): Page {
  const state = { focused: true, hidden: false, full: null as unknown, maximized: false, position: [0, 0], title: 'first' }
  const listeners: string[] = []
  const view = new EventTarget()
  const documentElement = { tagName: 'HTML' }
  // orivon:locked-global -- a test's own document
  const document = Object.defineProperties(Object.assign(new EventTarget(), { documentElement, hasFocus: () => state.focused }), {
    visibilityState: { get: () => state.hidden ? 'hidden' : 'visible' },
    fullscreenElement: { get: () => state.full },
    title: { get: () => state.title, set: (value: string) => { state.title = value } }
  })
  const add = view.addEventListener.bind(view)
  const global = { document, addEventListener: (type: string, listener: () => void) => { listeners.push(type); add(type, listener) } } as unknown as RealmGlobal
  return { global, state, view, document, listeners }
}

function window (made: Page): TabWindow & EventEmitter {
  return Object.assign(new EventEmitter(), {
    id: 1,
    isMaximized: () => made.state.maximized,
    isFullScreen: () => made.state.full !== null,
    getPosition: () => made.state.position
  }) as unknown as TabWindow & EventEmitter
}

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

function watched (made = page()): { made: Page, win: TabWindow & EventEmitter, app: EventEmitter, seen: string[] } {
  const win = window(made)
  const app = new EventEmitter()
  watchTabWindow(made.global, app, win, (error) => { throw error })
  const seen: string[] = []
  return { made, win, app, seen }
}

describe('the tab\'s window events', () => {
  it('adds no listener to the page until one is wanted', () => {
    const { made, win } = watched()
    expect(made.listeners).toEqual([])
    win.on('resize', () => {})
    expect(made.listeners).toEqual(['resize'])
  })

  it('a focus that waits keeps its place before the blur that follows, on the window and on app', async () => {
    const { made, win, app, seen } = watched()
    let answer: () => void = () => {}
    holdFocus(made.global, async () => await new Promise<void>((resolve) => { answer = resolve }))
    win.on('focus', () => { seen.push('focus') })
    win.on('blur', () => { seen.push('blur') })
    app.on('browser-window-focus', () => { seen.push('app focus') })
    app.on('browser-window-blur', () => { seen.push('app blur') })
    for (const focused of [false, true, false]) {
      made.state.focused = focused
      made.view.dispatchEvent(new Event(focused ? 'focus' : 'blur'))
      await wait(5)
    }
    expect(seen).toEqual(['blur', 'app blur'])
    answer()
    await wait(5)
    expect(seen).toEqual(['blur', 'app blur', 'focus', 'app focus', 'blur', 'app blur'])
  })

  it('a tab the person leaves blurs its window and coming back focuses it, where the browser leaves the page its focus', async () => {
    const { made, win, seen } = watched()
    win.on('focus', () => { seen.push('focus') })
    win.on('blur', () => { seen.push('blur') })
    for (const hidden of [true, false]) {
      made.state.hidden = hidden
      made.document.dispatchEvent(new Event('visibilitychange'))
      await wait(5)
    }
    expect(seen).toEqual(['blur', 'focus'])
  })

  it('focus and blur, and browser-window-focus and -blur of app, read a task later', async () => {
    const { made, win, app, seen } = watched()
    win.on('blur', () => seen.push('blur'))
    app.on('browser-window-focus', (_event: unknown, of: unknown) => seen.push(`app focus ${String(of === win)}`))
    // A frame of the tab takes the focus: the page blurs, the window does not.
    made.view.dispatchEvent(new Event('blur'))
    await wait(5)
    expect(seen).toEqual([])
    made.state.focused = false
    made.view.dispatchEvent(new Event('blur'))
    await wait(5)
    made.state.focused = true
    made.view.dispatchEvent(new Event('focus'))
    await wait(5)
    expect(seen).toEqual(['blur', 'app focus true'])
  })

  it('resize, then resized once it settles, and maximize as the window fills the screen', async () => {
    const { made, win, seen } = watched()
    for (const name of ['resize', 'resized', 'maximize', 'unmaximize']) win.on(name, () => seen.push(name))
    made.view.dispatchEvent(new Event('resize'))
    made.state.maximized = true
    made.view.dispatchEvent(new Event('resize'))
    await wait(250)
    made.state.maximized = false
    made.view.dispatchEvent(new Event('resize'))
    expect(seen).toEqual(['resize', 'resize', 'maximize', 'resized', 'resize', 'unmaximize'])
  })

  it('full screen of the window and of an element, and hide and show', () => {
    const { made, win, seen } = watched()
    for (const name of ['enter-full-screen', 'leave-full-screen', 'enter-html-full-screen', 'leave-html-full-screen', 'show', 'hide']) win.on(name, () => seen.push(name))
    made.state.full = { tagName: 'VIDEO' }
    made.document.dispatchEvent(new Event('fullscreenchange'))
    made.state.full = null
    made.document.dispatchEvent(new Event('fullscreenchange'))
    made.state.hidden = true
    made.document.dispatchEvent(new Event('visibilitychange'))
    made.state.hidden = false
    made.document.dispatchEvent(new Event('visibilitychange'))
    expect(seen).toEqual(['enter-html-full-screen', 'enter-full-screen', 'leave-html-full-screen', 'leave-full-screen', 'hide', 'show'])
  })

  it('move and moved, read while somebody listens', async () => {
    const { made, win, seen } = watched()
    win.on('move', () => seen.push('move'))
    win.on('moved', () => seen.push('moved'))
    made.state.position = [10, 20]
    await wait(600)
    expect(seen).toEqual(['move', 'moved'])
    win.removeAllListeners('move')
    win.removeAllListeners('moved')
    await wait(300)
  })

  it('removeAllListeners leaves the window and app able to tell the listeners added later', async () => {
    const { made, win, app, seen } = watched()
    win.removeAllListeners()
    app.removeAllListeners()
    win.on('resize', () => seen.push('resize'))
    app.on('browser-window-blur', () => seen.push('app blur'))
    made.view.dispatchEvent(new Event('resize'))
    made.state.focused = false
    made.view.dispatchEvent(new Event('blur'))
    await wait(5)
    expect(seen).toEqual(['resize', 'app blur'])
  })

  it('move is read again for a listener added after removeAllListeners', async () => {
    const { made, win, seen } = watched()
    win.on('move', () => {})
    win.removeAllListeners()
    await wait(300)
    win.on('move', () => seen.push('move'))
    made.state.position = [10, 20]
    await wait(300)
    expect(seen).toEqual(['move'])
    win.removeAllListeners()
    await wait(300)
  })
})
