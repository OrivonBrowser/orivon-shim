// The events of the first window, which is the tab's: what the browser tells the page of its own window, turned into
// Electron's. A listener on the page is added when the first listener of an event that needs it is, and the window's
// place on the screen, which nothing reports, is read only while somebody listens for `move` or `moved`. A browser
// window is moved, sized and minimized by the person, so there is no `always-on-top-changed`, and a `will-resize` or a
// `will-move` comes too late to be asked. `focus` and `blur` of the window are `browser-window-focus` and `-blur` of
// `app`, and a window painted over the tab takes the focus from the first one (`tabFocusMoved`).

import { watchListeners, type EventEmitter } from './emitter.js'
import { inFocusOrder, pageFocused } from './focus-order.js'
import type { BrowserWindowLike, RealmGlobal } from './seams.js'
import { electronEvent } from './window-load.js'

/** What the window answers about the screen. */
export type TabWindow = BrowserWindowLike & {
  isMaximized?: () => boolean
  isFullScreen?: () => boolean
  isDestroyed?: () => boolean
  isFocused?: () => boolean
  getPosition?: () => number[]
  getTitle?: () => string
  setTitle?: (title: string) => void
}

/** What reads the focus of a first window whose `focus` and `blur` somebody listens for. */
const focusChecks = new WeakMap<object, () => void>()

/** A painted window took the focus from the first window `window`, or gave it back: its `blur` or `focus` fires at once. */
export function tabFocusMoved (window: object): void { focusChecks.get(window)?.() }

const SETTLE_MS = 200
const POLL_MS = 250

export function watchTabWindow (global: RealmGlobal, app: EventEmitter, window: TabWindow, report: (error: unknown) => void): void {
  const view = global as unknown as Window
  const document = global.document
  if (typeof view.addEventListener !== 'function' || document === undefined) return
  const done = new Set<string>()
  const say = (event: string, ...args: unknown[]): boolean => {
    const given = electronEvent()
    try {
      if (window.isDestroyed?.() !== true) window.emit(event, given, ...args)
    } catch (error) {
      report(error)
    }
    return !given.defaultPrevented
  }
  const tell = (event: 'focus' | 'blur'): void => { inFocusOrder(global, event, () => { deliver(event) }) }
  const deliver = (event: 'focus' | 'blur'): void => {
    say(event)
    if (window.isDestroyed?.() === true) return
    try { app.emit(`browser-window-${event}`, electronEvent(), window) } catch (error) { report(error) }
  }

  const focus = (): void => {
    const read = (): boolean => window.isFocused?.() ?? pageFocused(document)
    let focused = read()
    const compare = (): void => {
      const now = read()
      if (now === focused) return
      focused = now
      tell(now ? 'focus' : 'blur')
    }
    focusChecks.set(window, compare)
    // A frame of the tab taking the focus blurs the page, but the window keeps it: read a task later.
    const check = (): void => { setTimeout(compare, 0) }
    view.addEventListener('focus', check)
    view.addEventListener('blur', check)
    // The person switches the tab: the browser may tell the page neither.
    document.addEventListener('visibilitychange', check)
  }

  const resize = (): void => {
    let settle: ReturnType<typeof setTimeout> | undefined
    let maximized = window.isMaximized?.() === true
    view.addEventListener('resize', () => {
      say('resize')
      const now = window.isMaximized?.() === true
      if (now !== maximized) {
        maximized = now
        say(now ? 'maximize' : 'unmaximize')
      }
      clearTimeout(settle)
      settle = setTimeout(() => { say('resized') }, SETTLE_MS)
    })
  }

  const fullScreen = (): void => {
    let full = window.isFullScreen?.() === true
    let html = false
    document.addEventListener('fullscreenchange', () => {
      const element = document.fullscreenElement
      // The window's own full screen is the whole document, or the frame that holds its page.
      const inHtml = element !== null && element !== document.documentElement && element.tagName !== 'IFRAME'
      const now = element !== null || window.isFullScreen?.() === true
      if (inHtml !== html) {
        html = inHtml
        say(inHtml ? 'enter-html-full-screen' : 'leave-html-full-screen')
      }
      if (now !== full) {
        full = now
        say(now ? 'enter-full-screen' : 'leave-full-screen')
      }
    })
  }

  const visibility = (): void => {
    document.addEventListener('visibilitychange', () => { say(document.visibilityState === 'hidden' ? 'hide' : 'show') })
  }

  const title = (): void => {
    const Observer = (global as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver
    if (Observer === undefined) return
    let last = document.title
    new Observer(() => {
      const now = document.title
      if (now === last) return
      if (say('page-title-updated', now, true)) last = now
      else document.title = last
    }).observe(document.head ?? document.documentElement, { subtree: true, childList: true, characterData: true })
  }

  const move = (): void => {
    let timer: ReturnType<typeof setInterval> | undefined
    let settle: ReturnType<typeof setTimeout> | undefined
    let at = String(window.getPosition?.())
    const listened = (): boolean => window.listenerCount('move') + window.listenerCount('moved') > 0
    timer = setInterval(() => {
      if (!listened()) { clearInterval(timer); done.delete('move'); return }
      const now = String(window.getPosition?.())
      if (now === at) return
      at = now
      say('move')
      clearTimeout(settle)
      settle = setTimeout(() => { say('moved') }, SETTLE_MS)
    }, POLL_MS)
  }

  const groups: ReadonlyArray<readonly [string, readonly string[], () => void]> = [
    ['focus', ['focus', 'blur'], focus],
    ['resize', ['resize', 'resized', 'maximize', 'unmaximize'], resize],
    ['fullscreen', ['enter-full-screen', 'leave-full-screen', 'enter-html-full-screen', 'leave-html-full-screen'], fullScreen],
    ['visibility', ['show', 'hide'], visibility],
    ['title', ['page-title-updated'], title],
    ['move', ['move', 'moved'], move]
  ]
  const want = (event: unknown): void => {
    for (const [name, events, start] of groups) {
      if (done.has(name) || !events.includes(String(event))) continue
      done.add(name)
      // After the listener that asked is added, so that a count of listeners is right.
      start()
    }
  }
  watchListeners(window, { adding: want })
  watchListeners(app, { adding: (event) => { if (event === 'browser-window-focus' || event === 'browser-window-blur') want('focus') } })
  for (const [, events] of groups) for (const event of events) if (window.listenerCount(event) > 0) want(event)
  if (app.listenerCount('browser-window-focus') + app.listenerCount('browser-window-blur') > 0) want('focus')
}
