// Quitting and closing, over the real parts, in a realm that records what a tab would do: the events and their order as
// Electron 44 recorded them (`scripts/data/electron-facts.json`, case `lifecycle`), what a page that goes runs, and what
// the end of the app does to the tab.

import { describe, expect, it, vi } from 'vitest'
import facts from '../../../scripts/data/electron-facts.json' with { type: 'json' }
import { keepQuit, takeQuit } from '../quit-screen.js'
import type { RealmGlobal } from '../seams.js'
import { createAppCore } from '../app.js'
import { createAppQuit, type QuitWindow } from '../app-quit.js'
import { EventEmitter } from '../emitter.js'
import { realPage } from './support/real-page.js'
import { fakeEnv, manualTasks } from './support/seam-fakes.js'

interface Tab {
  readonly global: Partial<RealmGlobal>
  readonly reload: ReturnType<typeof vi.fn>
  readonly storage: Map<string, string>
  dispatch (type: string, init?: object): Event & { returnValue?: unknown }
}

function tab (): Tab {
  const target = new EventTarget()
  const storage = new Map<string, string>()
  const reload = vi.fn()
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) }
  }
  return {
    reload,
    storage,
    global: {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
      location: { reload },
      sessionStorage
    } as unknown as Partial<RealmGlobal>,
    dispatch: (type, init = {}) => {
      const event = Object.assign(new Event(type, { cancelable: true }), init) as Event & { returnValue?: unknown }
      target.dispatchEvent(event)
      return event
    }
  }
}

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

async function start (): Promise<{ app: any, BrowserWindow: any, page: Tab, log: string[], watch: (window: any) => void }> {
  const page = tab()
  const { electron } = realPage(page.global)
  const { app, BrowserWindow } = electron as any
  await app.whenReady()
  const log: string[] = []
  const note = (name: string) => () => { log.push(name) }
  app.on('before-quit', note('before-quit')).on('will-quit', note('will-quit')).on('quit', note('quit'))
  return { app, BrowserWindow, page, log, watch: (window) => { window.on('close', note('close')); window.on('closed', note('closed')) } }
}

describe('closing the window', () => {
  it('asks close, then closed and window-all-closed, as Electron does, and isDestroyed is true', async () => {
    const { app, BrowserWindow, log, watch } = await start()
    app.on('window-all-closed', () => { log.push('window-all-closed') })
    const window = new BrowserWindow()
    watch(window)
    window.close()
    expect(log).toEqual(['close', 'closed', 'window-all-closed'])
    // Electron emits `closed` and `window-all-closed` a task later, and `close` within the call.
    expect((facts.facts.lifecycle.windowClosed as string[]).filter((name) => name !== 'close() returned')).toEqual(log)
    expect([window.isDestroyed(), BrowserWindow.getAllWindows(), BrowserWindow.fromId(1)]).toEqual([true, [], null])
  })

  it('a close that is prevented leaves the window', async () => {
    const { BrowserWindow } = await start()
    const window = new BrowserWindow()
    window.on('close', (event: { preventDefault: () => void }) => { event.preventDefault() })
    window.close()
    expect([window.isDestroyed(), BrowserWindow.getAllWindows()]).toEqual([false, [window]])
  })

  it('quits where nothing listens for window-all-closed', async () => {
    const { BrowserWindow, log, page } = await start()
    new BrowserWindow().close()
    await wait(250)
    expect(log).toEqual(['before-quit', 'will-quit', 'quit'])
    expect(page.reload).not.toHaveBeenCalled()
  })
})

describe('app.quit, exit and relaunch', () => {
  it('quit asks before-quit and close within the call, then closed, will-quit and quit, and reloads into the screen', async () => {
    const { app, BrowserWindow, log, page, watch } = await start()
    watch(new BrowserWindow())
    app.quit()
    log.push('quit() returned')
    await wait(250)
    expect(log).toEqual(['before-quit', 'close', 'quit() returned', 'closed', 'will-quit', 'quit'])
    expect(log).toEqual((facts.facts.lifecycle.appQuit as string[]).filter((name, at, all) => name !== 'close' || at === all.indexOf('close')).filter((name, at, all) => name !== 'closed' || at === all.indexOf('closed')).concat('quit'))
    // This page has no boot to read the word after a reload, so it draws the screen over itself, where it has a document.
    expect([takeQuit(page.global as never), page.reload.mock.calls.length]).toEqual([undefined, 0])
  })

  it('a close or a before-quit that is prevented stops the quit', async () => {
    const { app, BrowserWindow, log, page, watch } = await start()
    const window = new BrowserWindow()
    watch(window)
    const refuse = (event: { preventDefault: () => void }): void => { log.push('refused'); event.preventDefault() }
    window.on('close', refuse)
    app.quit()
    await wait(200)
    expect(log).toEqual(facts.facts.lifecycle.quitWithCloseRefused)
    log.length = 0
    window.removeListener('close', refuse)
    app.once('before-quit', (event: { preventDefault: () => void }) => { event.preventDefault() })
    app.quit()
    await wait(200)
    expect(log).toEqual(facts.facts.lifecycle.quitRefused)
    expect([window.isDestroyed(), page.reload.mock.calls.length]).toEqual([false, 0])
  })

  it('exit asks nothing: closed, then quit with its code', async () => {
    const { app, BrowserWindow, log, watch } = await start()
    watch(new BrowserWindow())
    const codes: number[] = []
    app.on('quit', (_event: unknown, code: number) => { codes.push(code) })
    app.exit(3)
    expect(log).toEqual(['closed', 'quit'])
    expect(codes).toEqual([3])
  })

  it('relaunch then exit reloads the tab into the app, and a relaunch loop stops at the screen', async () => {
    const first = await start()
    first.app.relaunch()
    expect(first.page.reload).not.toHaveBeenCalled()
    first.app.exit()
    await wait(200)
    expect(first.page.reload).toHaveBeenCalledTimes(1)
    expect(takeQuit(first.page.global as never)).toBeUndefined()

    const again = await start()
    again.page.storage.set('orivon-electron-relaunches', `${String(Date.now())} 3`)
    again.app.relaunch()
    again.app.quit()
    await wait(250)
    expect(again.page.reload).not.toHaveBeenCalled()
  })
})

describe('with a boot', () => {
  it('a quit leaves its word and reloads, for the boot to show the screen', async () => {
    const page = tab()
    const env = fakeEnv(manualTasks(), [], { global: page.global as RealmGlobal, config: { appPath: '/orivon/app/.orivon/install/app' } as never, orivon: {} as never })
    const core = createAppCore(env)
    ;(core.app as any).quit()
    await wait(250)
    expect([takeQuit(page.global as never), page.reload.mock.calls.length]).toEqual(['The app has quit.', 1])
  })
})

describe('a page that goes', () => {
  it('runs close, closed, window-all-closed, before-quit, will-quit and quit in one task', async () => {
    const { app, BrowserWindow, log, page, watch } = await start()
    app.on('window-all-closed', () => { log.push('window-all-closed') })
    watch(new BrowserWindow())
    page.dispatch('pagehide', { persisted: false })
    expect(log).toEqual(['close', 'closed', 'window-all-closed', 'before-quit', 'will-quit', 'quit'])
    await wait(200)
    expect(page.reload).not.toHaveBeenCalled()
  })

  it('kept for later (persisted), it runs nothing', async () => {
    const { BrowserWindow, log, page, watch } = await start()
    watch(new BrowserWindow())
    page.dispatch('pagehide', { persisted: true })
    expect(log).toEqual([])
  })

  it('beforeunload asks where a listener prevents, and pagehide does not ask again', async () => {
    const { app, BrowserWindow, log, page, watch } = await start()
    const window = new BrowserWindow()
    watch(window)
    app.on('before-quit', (event: { preventDefault: () => void }) => { event.preventDefault() })
    const asked = page.dispatch('beforeunload')
    expect(asked.defaultPrevented).toBe(true)
    log.length = 0
    page.dispatch('pagehide', { persisted: false })
    expect(log).toEqual(['closed', 'will-quit', 'quit'])
  })

  it('beforeunload asks as a quit does, so an app that hides its window on close unless it quits is left without a question', async () => {
    const { app, BrowserWindow, log, page, watch } = await start()
    const window = new BrowserWindow()
    let quitting = false
    app.on('before-quit', () => { quitting = true })
    window.on('close', (event: { preventDefault: () => void }) => { if (!quitting) event.preventDefault() })
    watch(window)
    expect(page.dispatch('beforeunload').defaultPrevented).toBe(false)
    expect(log).toEqual(['before-quit', 'close'])
    page.dispatch('pagehide', { persisted: false })
    expect(log).toEqual(['before-quit', 'close', 'closed', 'will-quit', 'quit'])
  })

  it('beforeunload asks nothing of an app with no listener to ask', async () => {
    const { BrowserWindow, page } = await start()
    new BrowserWindow()
    expect(page.dispatch('beforeunload').defaultPrevented).toBe(false)
  })
})

describe('the word kept for the next boot', () => {
  it('is taken once, and nothing is kept where storage refuses', () => {
    const storage = new Map<string, string>()
    const view = { sessionStorage: { setItem: (k: string, v: string) => { storage.set(k, v) }, getItem: (k: string) => storage.get(k) ?? null, removeItem: (k: string) => { storage.delete(k) } } }
    expect(keepQuit(view, 'A has quit.')).toBe(true)
    expect([takeQuit(view), takeQuit(view)]).toEqual(['A has quit.', undefined])
    expect(keepQuit({ sessionStorage: { setItem: () => { throw new Error('full') } } }, 'A')).toBe(false)
  })
})

/** A page's `beforeunload` that refuses, on the tab's own page as the window's listeners see it. */
const refusing = (page: Tab): { asked: () => number } => {
  let asked = 0
  ;(page.global as unknown as EventTarget).addEventListener('beforeunload', (event) => { asked += 1; event.preventDefault() })
  return { asked: () => asked }
}

describe('a page that asks to stay', () => {
  it('keeps its window at close(), which says will-prevent-unload', async () => {
    const { BrowserWindow, page, log, watch } = await start()
    const window = new BrowserWindow()
    watch(window)
    window.webContents.on('will-prevent-unload', () => { log.push('will-prevent-unload') })
    const { asked } = refusing(page)
    window.close()
    expect([log, window.isDestroyed(), asked()]).toEqual([['close', 'will-prevent-unload'], false, 1])
  })

  it('goes where preventDefault() on will-prevent-unload overrules it', async () => {
    const { BrowserWindow, page, watch, log } = await start()
    const window = new BrowserWindow()
    watch(window)
    window.webContents.on('will-prevent-unload', (event: { preventDefault: () => void }) => { event.preventDefault() })
    refusing(page)
    window.close()
    expect([log.slice(0, 2), window.isDestroyed()]).toEqual([['close', 'closed'], true])
  })

  it('stops app.quit(), with no will-quit and no quit', async () => {
    const { app, BrowserWindow, page, log, watch } = await start()
    const window = new BrowserWindow()
    watch(window)
    refusing(page)
    app.quit()
    await wait(200)
    expect([log, window.isDestroyed(), page.reload.mock.calls.length]).toEqual([['before-quit', 'close'], false, 0])
  })
})

describe('two windows where one refuses', () => {
  it('closes the one that agreed and keeps the one that refused', async () => {
    const log: string[] = []
    const app = new EventEmitter()
    const made = [1, 2].map((id) => {
      let destroyed = false
      const window = Object.assign(new EventEmitter(), { id, isDestroyed: () => destroyed, destroy: () => { destroyed = true; log.push(`closed ${id}`) } })
      window.on('close', (event: { preventDefault: () => void }) => { log.push(`close ${id}`); if (id === 2) event.preventDefault() })
      return window
    })
    const quitter = createAppQuit({
      global: {} as unknown as RealmGlobal,
      app: () => app,
      windows: () => made as unknown as QuitWindow[],
      lock: { refused: () => false, takeOver: () => {}, release: () => {} },
      name: () => 'App',
      boots: false,
      isReady: () => true,
      report: () => {}
    })
    app.on('before-quit', () => { log.push('before-quit') }).on('will-quit', () => { log.push('will-quit') })
    quitter.quit()
    await wait(50)
    expect([made.map((window) => window.isDestroyed()), log]).toEqual([[true, false], ['before-quit', 'close 1', 'close 2', 'closed 1']])
  })
})

describe('app.exit() inside a quit event', () => {
  for (const inside of ['quit', 'will-quit', 'closed'] as const) {
    it(`emits quit once from ${inside}`, async () => {
      const { app, BrowserWindow, log, watch } = await start()
      const window = new BrowserWindow()
      watch(window)
      if (inside === 'closed') window.on('closed', () => { app.exit(0) })
      else app.on(inside, () => { app.exit(0) })
      app.quit()
      await wait(200)
      expect(log.filter((name) => name === 'quit')).toHaveLength(1)
      expect(log.indexOf('will-quit')).toBeLessThan(inside === 'closed' ? 0 : log.indexOf('quit'))
    })
  }
})
