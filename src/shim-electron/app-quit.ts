// Quitting, as Electron orders it, in a tab. `app.quit()` asks (`before-quit`), asks each window (`close`), and ends:
// `closed`, `will-quit`, `quit`, then the tab reloads into a screen that starts nothing (or into the app again, after
// `app.relaunch()`). The last window the app closes gives `window-all-closed`, which quits where nothing listens.
//
// A page that goes by itself (a reload, a navigation that unloads it) is the person closing the app: its `pagehide` runs
// the events in one task, and `beforeunload` asks first, as `quit` does, where a `before-quit` or `close` listener would refuse. A tab,
// window or browser that is closed runs no script at all, so none of these fire then.

import type { EventEmitter } from './emitter.js'
import { clearQuit, drawQuit, keepQuit } from './quit-screen.js'
import type { BrowserWindowLike, RealmGlobal } from './seams.js'
import { ASK_PAGE, askedByShim } from './unload-ask.js'
import { electronEvent } from './window-load.js'

/** A window as quitting needs it. */
export type QuitWindow = BrowserWindowLike & { isDestroyed?: () => boolean, destroy?: () => void, [ASK_PAGE]?: () => boolean }

export interface AppQuitDeps {
  readonly global: RealmGlobal
  readonly app: () => EventEmitter
  /** Every window made, the destroyed ones among them. */
  readonly windows: () => readonly QuitWindow[]
  /** The single instance lock as quitting needs it: `refused` where the app asked for it and did not get it. */
  readonly lock: { refused (): boolean, takeOver (): void, release (): void }
  readonly name: () => string
  /** `true` where a boot starts the page, which reads the word a quit leaves for the reload after it. */
  readonly boots: boolean
  readonly isReady: () => boolean
  readonly report: (error: unknown) => void
}

export interface AppQuit {
  quit (): void
  exit (code?: number): void
  relaunch (): void
  /** A window was made: one opened after the last closed takes the place of the screen that said so. */
  windowOpened (): void
  /** A window was destroyed. */
  windowClosed (): void
}

/** How long after `quit` the page ends: what the app started in its last listeners gets to leave. */
const END_AFTER_MS = 100
/** A relaunch that relaunches again within this long is stopped, after this many. */
const LOOP_MS = 10_000
const LOOP_COUNT = 3
const RELAUNCHES = 'orivon-electron-relaunches'

interface View {
  readonly location?: { reload?: () => void }
  readonly sessionStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  readonly document?: Document
  addEventListener?: (type: string, listener: (event: any) => void, options?: unknown) => void
  setTimeout?: (run: () => void, ms: number) => unknown
}

export function createAppQuit (deps: AppQuitDeps): AppQuit {
  const view = deps.global as unknown as View
  const later = (run: () => void, ms = 0): void => { setTimeout(run, ms) }
  let quitting = false
  let ended = false
  let relaunching = false
  /** `close` and `before-quit` were asked at `beforeunload`, and `pagehide` does not ask again. */
  let asked = false

  const live = (): QuitWindow[] => deps.windows().filter((window) => window.isDestroyed?.() !== true)
  const emit = (event: string, ...args: unknown[]): boolean => {
    const app = deps.app()
    const given = electronEvent()
    try {
      app.emit(event, given, ...args)
    } catch (error) {
      deps.report(error)
    }
    return !given.defaultPrevented
  }
  /** `false` when a `close` listener of the window refused. */
  const askClose = (window: QuitWindow): boolean => {
    const given = electronEvent()
    try {
      window.emit('close', given)
    } catch (error) {
      deps.report(error)
    }
    return !given.defaultPrevented
  }
  const destroy = (window: QuitWindow): void => {
    try { window.destroy?.() } catch (error) { deps.report(error) }
  }

  const reload = (): void => { view.location?.reload?.() }
  const looping = (): boolean => {
    try {
      const [first, count] = (view.sessionStorage?.getItem(RELAUNCHES) ?? '0 0').split(' ').map(Number) as [number, number]
      const recent = Date.now() - first < LOOP_MS
      view.sessionStorage?.setItem(RELAUNCHES, recent ? `${String(first)} ${String(count + 1)}` : `${String(Date.now())} 1`)
      return recent && count >= LOOP_COUNT
    } catch {
      return false
    }
  }

  /** The end of the process: the lock goes, and the tab reloads into the app again or into the screen. */
  const end = (): void => {
    if (ended) return
    ended = true
    const second = deps.lock.refused()
    deps.lock.release()
    later(() => {
      if (relaunching && !looping()) { reload(); return }
      const title = second ? `${deps.name()} is already open in another tab.` : `${deps.name()} has quit.`
      if (second) {
        if (view.document !== undefined) {
          drawQuit(view.document, {
            title,
            button: 'Use it here instead',
            press: () => { deps.lock.takeOver(); later(reload, 500) }
          })
        }
        return
      }
      if (deps.boots && keepQuit(view, title)) reload()
      else if (view.document !== undefined) drawQuit(view.document, { title, button: 'Reopen', press: reload })
    }, END_AFTER_MS)
  }

  /** `quit` is said once, whoever ends the app, a listener of it among them. */
  let saidQuit = false
  const sayQuit = (code: number): void => {
    if (saidQuit) return
    saidQuit = true
    emit('quit', code)
  }
  /** `exit` was called: it ends the app, and whatever quit was under way goes no further. */
  let exited = false
  /** `false` when the window's page asked to stay and nothing overruled it. */
  const askPage = (window: QuitWindow): boolean => {
    try {
      return window[ASK_PAGE]?.() ?? true
    } catch (error) {
      deps.report(error)
      return true
    }
  }
  let saidClosed = false
  const sayClosed = (): void => {
    saidClosed = true
    if (view.document !== undefined) drawQuit(view.document, { title: `${deps.name()} closed its window.`, button: 'Reload', press: reload })
  }

  /** `closed`, `will-quit`, `quit`, then the end; `will-quit` may stop it. An `exit` inside any of them ends it there. */
  const finish = (code: number): void => {
    if (exited) return
    for (const window of live()) destroy(window)
    if (exited) return
    if (!emit('will-quit')) { quitting = false; return }
    if (exited) return
    sayQuit(code)
    end()
  }

  /**
   * Each window is asked in turn, `close` and then its page. When one refuses, those that had agreed still go, as
   * Electron does; they go after the quit is called off, so the app hears them as windows it closed.
   */
  const closeAll = (): boolean => {
    const agreed: QuitWindow[] = []
    for (const window of live()) {
      if (window.isDestroyed?.() === true) continue
      if (!askClose(window) || !askPage(window)) {
        later(() => { for (const each of agreed) destroy(each) })
        return false
      }
      if (exited) return false
      agreed.push(window)
    }
    return true
  }

  const quit = (): void => {
    if (quitting || ended) return
    quitting = true
    if (!emit('before-quit')) { quitting = false; return }
    if (exited) return
    if (!closeAll()) { if (!exited) quitting = false; return }
    later(() => { finish(0) })
  }

  const exit = (code = 0): void => {
    if (ended || exited) return
    exited = true
    quitting = true
    for (const window of live()) destroy(window)
    sayQuit(code)
    end()
  }

  /** The page goes: every event Electron would give a person who closes the app, in one task. */
  const gone = (persisted: boolean): void => {
    if (persisted || ended || quitting || !deps.isReady()) return
    quitting = true
    if (!asked) for (const window of live()) askClose(window)
    for (const window of live()) destroy(window)
    // Nothing can stop a page that has begun to go.
    emit('window-all-closed')
    if (!asked) emit('before-quit')
    emit('will-quit')
    sayQuit(0)
    ended = true
  }

  view.addEventListener?.('pagehide', (event: { persisted?: boolean }) => { gone(event.persisted === true) })
  view.addEventListener?.('beforeunload', (event: { preventDefault: () => void, returnValue?: unknown }) => {
    if (askedByShim(event)) return
    if (ended || quitting || !deps.isReady()) return
    const listens = deps.app().listenerCount('before-quit') > 0 || live().some((window) => window.listenerCount('close') > 0)
    if (!listens) return
    asked = true
    // As `quit` asks: an app that hides its window on `close` lets it go once it has heard that it quits.
    const allowed = emit('before-quit') && live().every(askClose)
    if (allowed) return
    event.preventDefault()
    event.returnValue = ''
  })
  // The person chose to stay: the next leaving asks again.
  for (const type of ['pointerdown', 'keydown']) view.addEventListener?.(type, () => { asked = false }, true)

  return {
    quit,
    exit,
    relaunch: () => { relaunching = true },
    windowOpened: () => {
      if (!saidClosed || ended) return
      saidClosed = false
      if (view.document !== undefined) clearQuit(view.document)
    },
    windowClosed: () => {
      if (quitting || ended || live().length > 0) return
      // The tab stays: it shows that the app has no window left.
      sayClosed()
      if (deps.app().listenerCount('window-all-closed') > 0) emit('window-all-closed')
      else quit()
    }
  }
}
