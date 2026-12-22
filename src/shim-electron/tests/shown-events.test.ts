// What a window shows of a page of another site: its moves, as `webContents` events, with the address they reach.

import { describe, expect, it } from 'vitest'
import { EventEmitter } from '../emitter.js'
import type { RealmGlobal } from '../seams.js'
import { openShownPage } from '../shown-page.js'
import { createPageLoad, type PageSeat } from '../window-load.js'
import type { ShownListener } from '../shown-events.js'
import { manualTasks } from './support/seam-fakes.js'

const AUTH = 'https://login.example/authorize'
const DONE = 'https://app.example/callback?code=1'

/** A `<webview>` element as much as a shown page reads it. */
function shown (): { element: EventTarget, page: ReturnType<typeof openShownPage>, say: (type: string, detail?: object) => void, at: { url: string } } {
  const at = { url: AUTH }
  const element = Object.assign(new EventTarget(), { setAttribute: () => {}, getURL: () => at.url, getTitle: () => '', loadURL: async () => {} })
  const tab = { document: { createElement: () => element, documentElement: { appendChild: () => {} } } } as unknown as RealmGlobal
  const page = openShownPage(tab, AUTH, () => {})
  return { element, page, at, say: (type, detail = {}) => { element.dispatchEvent(Object.assign(new Event(type), detail)) } }
}

describe('a page of another site in a window', () => {
  it('tells of its redirects and its moves once the load that opened it is over', async () => {
    const { page, say, at } = shown()
    const tasks = manualTasks()
    const contents = new EventEmitter()
    const log: string[] = []
    for (const name of ['will-redirect', 'did-redirect-navigation', 'will-navigate', 'did-navigate', 'did-finish-load', 'did-stop-loading', 'page-title-updated']) {
      contents.on(name, (_event: unknown, ...args: unknown[]) => { log.push([name, ...args.slice(0, 1)].join(' ').trim()) })
    }
    const heard: ShownListener[] = []
    const seat: PageSeat = { foreign: true, realm: () => page.global, host: () => page.host, whenHost: async () => page.host, window: () => new EventEmitter(), accept: () => {}, onShown: (listener) => { heard.push(listener) } }
    const load = createPageLoad({ task: tasks.task, report: (error) => { throw error } }, { contents, seat, frame: { routingId: 1, processId: 1 }, open: () => {} })
    page.listen?.((name, args) => { for (const listener of heard) listener(name, args) })

    const loaded = load.load(AUTH)
    await tasks.drain()
    say('dom-ready')
    say('did-finish-load')
    await tasks.drain()
    say('did-stop-loading')
    await loaded
    expect(log).toEqual(['did-navigate ' + AUTH, 'did-finish-load', 'did-stop-loading'])

    log.length = 0
    say('will-navigate', { url: AUTH + '/submit' })
    at.url = DONE
    say('did-redirect-navigation', { url: DONE, isMainFrame: true })
    say('did-navigate', { url: DONE, httpResponseCode: 200, httpStatusText: 'OK' })
    say('did-finish-load')
    expect(log).toEqual([`will-navigate ${AUTH}/submit`, `will-redirect ${DONE}`, `did-redirect-navigation ${DONE}`, `did-navigate ${DONE}`, 'did-finish-load'])
    expect([load.address, page.global.location?.href]).toEqual([DONE, DONE])
  })
})
