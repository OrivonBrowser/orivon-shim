// The events of a `webContents`: what the page does, heard from the first listener to the last.

import { Window as DomWindow } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import facts from '../../../scripts/data/electron-facts.json' with { type: 'json' }
import { EventEmitter } from '../emitter.js'
import type { PageHost, RealmGlobal } from '../seams.js'
import { WebContents } from '../web-contents.js'
import type { PageSeat } from '../window-load.js'
import { fakeAppCore, fakeEnv, fakeIpcBus, manualTasks } from './support/seam-fakes.js'

const tick = async (): Promise<void> => { await new Promise<void>((resolve) => { setTimeout(resolve, 10) }) }

/** A `navigation` whose events the test fires. */
function navigationFake () {
  const listeners = new Map<string, Set<(event: any) => void>>()
  return {
    listeners,
    addEventListener: (type: string, listener: (event: any) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type))?.add(listener) },
    removeEventListener: (type: string, listener: (event: any) => void) => { listeners.get(type)?.delete(listener) },
    fire: (type: string, event: object) => { for (const listener of [...listeners.get(type) ?? []]) listener(event) }
  }
}

function make () {
  const view = new DomWindow({ url: 'https://app.example/index.html' }) as unknown as RealmGlobal & Record<string, any>
  const navigation = navigationFake()
  Object.defineProperty(view, 'navigation', { configurable: true, value: navigation })
  view.console = { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
  const tasks = manualTasks()
  const env = fakeEnv(tasks, [], { global: view, config: null })
  const host: PageHost = {
    held: false, release: () => {}, whenDomReady: async () => {}, whenPainted: async () => {}, whenLoaded: async () => {}, paint: () => {}, showError: () => {}
  }
  const window = new EventEmitter()
  const seat: PageSeat = { foreign: false, realm: () => view, host: () => host, whenHost: async () => host, window: () => window, accept: () => {} }
  const contents = new WebContents({ ...env, page: host, ipc: fakeIpcBus(env), app: fakeAppCore(env) }, 1, seat)
  const document = view.document as unknown as Document
  return { view, document, navigation, tasks, env, contents }
}

describe('webContents events: nothing is done to a page nobody listens to', () => {
  it('puts a listener in the page with the first listener of an event and takes it off with the last', () => {
    const { navigation, contents, view } = make()
    const own = view.console.log
    const listener = (): void => {}
    contents.on('will-navigate', listener).on('console-message', listener)
    expect([navigation.listeners.get('navigate')?.size, view.console.log === own]).toEqual([1, false])
    contents.off('will-navigate', listener)
    contents.removeAllListeners('console-message')
    expect([navigation.listeners.get('navigate')?.size, view.console.log === own]).toEqual([0, true])
  })
})

describe('webContents events: navigation', () => {
  it('asks will-navigate for a page the page itself wants, and keeps it where a listener prevents it', () => {
    const { navigation, contents } = make()
    const heard: unknown[] = []
    contents.on('will-navigate', (event: any, url: string) => { heard.push([event.url, url, event.isMainFrame]); event.preventDefault() })
    contents.on('did-start-navigation', (_event: unknown, url: string, inPlace: boolean) => { heard.push([url, inPlace]) })
    const prevented = vi.fn()
    const go = (url: string, more: object = {}): void => { navigation.fire('navigate', { destination: { url, sameDocument: false }, navigationType: 'push', preventDefault: prevented, ...more }) }
    go('https://elsewhere.example/')
    go('https://app.example/index.html#a', { hashChange: true })
    expect(heard).toEqual([
      ['https://elsewhere.example/', false],
      ['https://elsewhere.example/', 'https://elsewhere.example/', true],
      ['https://app.example/index.html#a', true]
    ])
    expect(prevented).toHaveBeenCalledTimes(1)
  })

  it('tells a move within the document', () => {
    const { navigation, contents } = make()
    const heard = vi.fn()
    contents.on('did-navigate-in-page', heard)
    navigation.fire('currententrychange', { navigationType: 'push' })
    navigation.fire('currententrychange', { navigationType: null })
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('emits the events of a first load in the order Electron does', async () => {
    const { tasks, contents, document } = make()
    document.title = 'first'
    const recorded = facts.facts['contents-events'].load.map(([name]) => name as string)
    const heard: string[] = []
    for (const name of recorded) contents.on(name, () => { heard.push(name) })
    await Promise.all([contents.loadURL('https://app.example/index.html'), tasks.drain()])
    await tick()
    expect(heard).toEqual(recorded)
  })

  it('fires the navigation events of a load, and of a load that fails', async () => {
    const { tasks, contents, document } = make()
    document.title = 'Home'
    const heard: unknown[] = []
    for (const name of ['did-start-navigation', 'did-navigate', 'dom-ready', 'page-title-updated', 'did-fail-load']) {
      contents.on(name, (_event: unknown, ...args: unknown[]) => { heard.push([name, ...args.slice(0, 2)]) })
    }
    await Promise.all([contents.loadURL('https://app.example/index.html'), tasks.drain()])
    expect(heard).toEqual([
      ['did-start-navigation', 'https://app.example/index.html', false],
      ['did-navigate', 'https://app.example/index.html', 200],
      ['page-title-updated', 'Home', true],
      ['dom-ready']
    ])
    heard.length = 0
    const refused = contents.loadURL('https://elsewhere.example/')
    await expect(Promise.all([refused, tasks.drain()])).rejects.toMatchObject({ name: 'ElectronShimError' })
    await tasks.drain()
    expect(heard).toEqual([['did-fail-load', -2, 'ERR_FAILED']])
  })
})

describe('webContents events: what the page does', () => {
  it('reports a right click with what was under it, and keeps the browser\'s menu shut', () => {
    const { document, contents } = make()
    document.body.innerHTML = '<a href="/there" title="go">There</a>'
    const link = document.querySelector('a') as HTMLElement
    const click = (): boolean => {
      const event = new (document.defaultView as any).MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 6, button: 2 })
      link.dispatchEvent(event)
      return event.defaultPrevented as boolean
    }
    expect(click()).toBe(false)
    const heard = vi.fn()
    contents.on('context-menu', heard)
    expect(click()).toBe(true)
    expect(heard.mock.calls[0]?.[1]).toMatchObject({
      x: 5, y: 6, linkURL: 'https://app.example/there', linkText: 'There', titleText: 'go', mediaType: 'none', isEditable: false, menuSourceType: 'mouse'
    })
  })

  it('stops a key from the page where before-input-event is prevented', () => {
    const { document, contents } = make()
    const page = vi.fn()
    contents.on('before-input-event', (event: any, input: any) => { if (input.control === true && input.key === 'r') event.preventDefault() })
    document.body.addEventListener('keydown', page)
    const press = (ctrlKey: boolean): void => {
      document.body.dispatchEvent(new (document.defaultView as any).KeyboardEvent('keydown', { key: 'r', ctrlKey, bubbles: true, cancelable: true }))
    }
    press(true)
    press(false)
    expect(page).toHaveBeenCalledTimes(1)
  })

  it('tells each console line once, with its level, and not what the listener itself logs', () => {
    const { view, contents } = make()
    const heard: unknown[] = []
    contents.on('console-message', (_event: unknown, level: number, message: string) => { heard.push([level, message]); view.console.log('again') })
    view.console.warn('careful', 2)
    expect(heard).toEqual([[2, 'careful 2']])
  })

  it('tells a title, an icon and a theme colour as they change', async () => {
    const { document, contents } = make()
    const heard: unknown[] = []
    contents.on('page-title-updated', (_event: unknown, title: string) => { heard.push(title) })
    contents.on('page-favicon-updated', (_event: unknown, icons: string[]) => { heard.push(icons) })
    contents.on('did-change-theme-color', (_event: unknown, colour: string) => { heard.push(colour) })
    document.title = 'Changed'
    await tick()
    document.head.insertAdjacentHTML('beforeend', '<link rel="icon" href="/i.png"><meta name="theme-color" content="#ff0000">')
    await tick()
    expect(heard).toEqual(['Changed', ['https://app.example/i.png'], '#ff0000'])
  })

  it('takes a webview away where will-attach-webview is prevented', async () => {
    const { document, contents } = make()
    contents.on('will-attach-webview', (event: any) => { event.preventDefault() })
    document.body.appendChild(document.createElement('webview'))
    await tick()
    expect(document.querySelector('webview')).toBeNull()
  })

  it('says nothing more once a view\'s page is gone', () => {
    const { contents, view } = make()
    const own = view.console.log
    contents.on('console-message', () => {})
    contents.removeAllListeners()
    expect(view.console.log).toBe(own)
  })
})

describe('webContents events: a logged value with no text', () => {
  it('lets the page\'s console.log go through, and reports [object Object]', () => {
    const { view, contents } = make()
    const heard: string[] = []
    contents.on('console-message', (_event: unknown, _level: number, message: string) => { heard.push(message) })
    const thrower = { toString: () => { throw new Error('no') } }
    expect(() => { view.console.log(Object.create(null), 1); view.console.log(thrower) }).not.toThrow()
    expect(heard).toEqual(['[object Object] 1', '[object Object]'])
  })
})

describe('webContents events: input inside the page\'s frames', () => {
  const frameIn = (document: Document): { frame: HTMLIFrameElement, inner: Document } => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const inner = frame.contentDocument as Document
    inner.body.innerHTML = '<textarea>words</textarea>'
    return { frame, inner }
  }
  const press = (inner: Document): boolean => {
    const event = new (inner.defaultView as any).KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true })
    inner.querySelector('textarea')?.dispatchEvent(event)
    return event.defaultPrevented as boolean
  }

  it('hears a key and a right click in a frame there before the listener and in one added later, until the listener goes', async () => {
    const { document, contents } = make()
    const first = frameIn(document)
    const keys = vi.fn((event: any) => { event.preventDefault() })
    const clicks = vi.fn()
    contents.on('before-input-event', keys).on('context-menu', clicks)
    expect(press(first.inner)).toBe(true)
    const later = frameIn(document)
    await tick()
    expect(press(later.inner)).toBe(true)
    later.frame.getBoundingClientRect = () => ({ left: 50, top: 100, width: 0, height: 0 }) as DOMRect
    later.inner.querySelector('textarea')?.dispatchEvent(new (later.inner.defaultView as any).MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30, button: 2 }))
    expect(clicks.mock.calls[0]?.[1]).toMatchObject({ x: 80, y: 130, isEditable: true, frameURL: later.inner.defaultView?.location.href })
    contents.removeAllListeners('before-input-event')
    expect(press(first.inner)).toBe(false)
  })

  it('does not take the frame of a view or of another window', async () => {
    const { document, contents } = make()
    const keys = vi.fn()
    contents.on('before-input-event', keys)
    const { frame, inner } = frameIn(document)
    frame.setAttribute('data-orivon-electron-view', '2')
    contents.removeAllListeners('before-input-event')
    contents.on('before-input-event', keys)
    press(inner)
    expect(keys).not.toHaveBeenCalled()
  })
})
