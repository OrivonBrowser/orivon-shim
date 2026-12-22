// Quitting and closing, over the real parts, in a realm that records what a tab would do: the events and their order as
// Electron 44 recorded them (`scripts/data/electron-facts.json`, case `lifecycle`), what a page that goes runs, and what
// the end of the app does to the tab.

import { describe, expect, it, vi } from 'vitest'
import facts from '../../../scripts/data/electron-facts.json' with { type: 'json' }
import { keepQuit, takeQuit } from '../quit-screen.js'
import type { RealmGlobal } from '../seams.js'
import { createAppCore } from '../app.js'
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
