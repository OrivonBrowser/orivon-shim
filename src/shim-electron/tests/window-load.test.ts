// One load, driven through a fake page host: the order of its events, what a second load does, and the addresses.

import { describe, expect, it } from 'vitest'
import { EventEmitter } from '../emitter.js'
import { LOAD_EVENTS, type PageHost } from '../seams.js'
import { APP_ADDRESS, arrivedAddress, createPageLoad, fileAddress, matchPage, type PageLoad, type PageSeat } from '../window-load.js'
import { fakePageHost, manualTasks, type ManualTasks } from './support/seam-fakes.js'
import { fakeWindow, type FakeWindow } from './support/fake-window.js'

const APP = '/orivon/app/.orivon/install/app'

interface Rig {
  tasks: ManualTasks
  log: string[]
  reported: unknown[]
  realm: FakeWindow
  contents: EventEmitter
  window: EventEmitter
  load: PageLoad
  /** Hands a later window its page, as a frame's boot does. */
  arrive: (host: PageHost) => void
}

/** A load over a held page, or over `host`. `foreign` makes it a later window's: its page host arrives when the test says. */
function rig (given: { foreign?: boolean, host?: PageHost, accept?: (address: string) => void, before?: () => Promise<void> | undefined, renew?: (address: string) => void, flush?: () => void, route?: PageSeat['route'], onShown?: PageSeat['onShown'] } = {}): Rig {
  const tasks = manualTasks()
  const log: string[] = []
  const reported: unknown[] = []
  const realm = fakeWindow()
  const contents = new EventEmitter()
  const window = new EventEmitter()
  const tabHost = given.host ?? fakePageHost(tasks, log)
  let host: PageHost | undefined = given.foreign === true ? undefined : tabHost
  let arrive = (_host: PageHost): void => {}
  const whenHost = new Promise<PageHost>((resolve) => { arrive = (arrived) => { host = arrived; resolve(arrived) } })
  if (host !== undefined) arrive(host)
  const seat: PageSeat = {
    foreign: given.foreign === true,
    realm: () => realm,
    host: () => host,
    whenHost: async () => await whenHost,
    window: () => window,
    accept: given.accept ?? (() => {}),
    ...(given.route === undefined ? {} : { route: given.route, renew: given.renew ?? (() => {}) }),
    ...(given.onShown === undefined ? {} : { onShown: given.onShown })
  }
  const env = { task: tasks.task, report: (error: unknown) => { reported.push(error) } }
  const load = createPageLoad(env, { contents, seat, frame: { routingId: 7, processId: 9 }, open: () => { log.push('ipc: open') }, before: given.before, flush: given.flush })
  for (const { on, event } of LOAD_EVENTS) (on === 'window' ? window : contents).on(event, () => { log.push(`${on}: ${event}`) })
  return { tasks, log, reported, realm, contents, window, load, arrive }
}

describe('fileAddress', () => {
  it('is the file address of a path under the app path, with . and .. resolved', () => {
    expect(fileAddress(APP, 'index.html')).toBe(`file://${APP}/index.html`)
    expect(fileAddress(APP, './dist/../static/main.html')).toBe(`file://${APP}/static/main.html`)
    expect(fileAddress(APP, '../outside.html')).toBe('file:///orivon/app/.orivon/install/outside.html')
  })

  it('keeps an absolute path, and escapes what would start a query or a hash', () => {
    expect(fileAddress(APP, '/elsewhere/a.html')).toBe('file:///elsewhere/a.html')
    expect(fileAddress(APP, 'odd#name?.html')).toBe(`file://${APP}/odd%23name%3F.html`)
  })

  it('adds the query, search and hash of loadFile, search winning over query', () => {
    expect(fileAddress(APP, 'a.html', { query: { id: '3', name: 'x y' } })).toBe(`file://${APP}/a.html?id=3&name=x%20y`)
    expect(fileAddress(APP, 'a.html', { query: { id: '3' }, search: 'q=1', hash: 'top' })).toBe(`file://${APP}/a.html?q=1#top`)
    expect(fileAddress(APP, 'a.html', { search: '?q=1', hash: '#top' })).toBe(`file://${APP}/a.html?q=1#top`)
  })
})

describe('matchPage', () => {
  const pages = [{ path: 'static/webtorrent.html' }, { path: 'about.html' }, { path: 'static/about.html' }]

  it('answers the page whose path the address ends with, whatever comes before, and ignores query and hash', () => {
    expect(matchPage(`file://${APP}/static/webtorrent.html?x=1#y`, pages)).toBe(pages[0])
    expect(matchPage('app://bundle/about.html', pages)).toBe(pages[1])
    expect(matchPage('https://app.example/deep/about.html', pages)).toBe(pages[1])
  })

  it('prefers the longest path, matches whole segments only, and answers undefined for no match', () => {
    expect(matchPage(`file://${APP}/static/about.html`, pages)).toBe(pages[2])
    expect(matchPage('app://bundle/not-about.html', pages)).toBeUndefined()
    expect(matchPage('about:blank', pages)).toBeUndefined()
    expect(matchPage('https://example.com/', pages)).toBeUndefined()
  })

  it('reads a page path that starts with ./ or / as the same page, and an escaped address as its path', () => {
    expect(matchPage('app://bundle/my%20page.html', [{ path: './my page.html' }])).toEqual({ path: './my page.html' })
    expect(matchPage('app://bundle/a.html', [{ path: '/a.html' }])).toEqual({ path: '/a.html' })
  })
})

describe('a page of another site the window shows', () => {
  it('moves the address the window answers with its own moves, and not with a frame\'s inside it', () => {
    let hear: (name: string, args: unknown[]) => void = () => {}
    const { load, contents } = rig({ onShown: (listener) => { hear = listener } })
    const heard: unknown[] = []
    contents.on('did-navigate-in-page', (_event: unknown, url: unknown) => { heard.push(url) })
    hear('did-navigate', ['https://other.test/a', 200, 'OK'])
    hear('did-navigate-in-page', ['https://other.test/a#b', true])
    hear('did-navigate-in-page', ['about:blank#inner', false])
    expect(load.address).toBe('https://other.test/a#b')
    expect(heard).toEqual(['https://other.test/a#b', 'about:blank#inner'])
  })
})

describe('the first load of a window', () => {
  it('keeps the address at once, waits one task, then fires the load events around the steps of the page host', async () => {
    const { tasks, log, load } = rig()
    const done = load.load('app://bundle/index.html').then(() => { log.push('resolved') })
    expect([load.address, load.loading, log]).toEqual(['app://bundle/index.html', true, []])
    await tasks.drain()
    await done
    expect(log).toEqual([
      'webContents: did-start-loading',
      'page: preload',
      'page: scripts',
      'page: DOMContentLoaded',
      'ipc: open',
      'webContents: dom-ready',
      'window: ready-to-show',
      'page: load',
      'webContents: did-frame-finish-load',
      'webContents: did-finish-load',
      'webContents: did-stop-loading',
      'resolved'
    ])
    expect(load.loading).toBe(false)
  })

  it('hands each listener an event, and did-frame-finish-load the frame it was', async () => {
    const { tasks, contents, load } = rig()
    const seen: unknown[][] = []
    contents.on('did-frame-finish-load', (...args: unknown[]) => { seen.push(args) })
    contents.on('dom-ready', (...args: unknown[]) => { seen.push(args) })
    void load.load('app://bundle/index.html')
    await tasks.drain()
    expect(seen).toHaveLength(2)
    expect(seen[0]).toEqual([expect.objectContaining({ defaultPrevented: false })])
    expect(seen[1]).toEqual([expect.objectContaining({ defaultPrevented: false }), true, 9, 7])
  })

  it('names the address of a bare host with the root\'s slash, and a file as answered with 200', async () => {
    for (const [given, address, ...status] of [['app://-', 'app://-/', -1, ''], ['mem://h?a=1#b', 'mem://h/?a=1#b', -1, ''], ['file:///orivon/app/a.html', 'file:///orivon/app/a.html', 200, 'OK']]) {
      const { load, contents, tasks } = rig()
      const heard: unknown[] = []
      contents.on('did-navigate', (_event: unknown, ...args: unknown[]) => { heard.push(args) })
      const loading = load.load(String(given))
      expect(load.address).toBe(address)
      await tasks.drain()
      await loading
      expect(heard).toEqual([[address, ...status]])
    }
  })

  it('that fails once begun tells did-fail-load, then dom-ready, did-finish-load and did-stop-loading, as the page Electron shows for it does', async () => {
    const error = Object.assign(new Error('ERR_UNEXPECTED (-9) loading \'app://-/throws\''), { errno: -9, code: 'ERR_UNEXPECTED' })
    const tasks = manualTasks()
    const { load, contents, tasks: own } = rig({ host: { ...fakePageHost(tasks, []), whenDomReady: async () => { throw error } } })
    const heard: unknown[] = []
    for (const name of ['did-fail-load', 'dom-ready', 'did-finish-load', 'did-stop-loading']) contents.on(name, (_event: unknown, ...args: unknown[]) => { heard.push([name, ...args.slice(0, 3)]) })
    const loading = load.load('app://-/throws')
    loading.catch(() => {})
    await own.drain()
    await expect(loading).rejects.toBe(error)
    await own.drain()
    expect(heard.map((each) => (each as unknown[]).slice(0, 3))).toEqual([['did-fail-load', -9, 'ERR_UNEXPECTED'], ['dom-ready'], ['did-finish-load'], ['did-stop-loading']])
    expect([load.loading, load.address]).toEqual([false, 'app://-/throws'])
  })

  it('is still loading inside a did-finish-load listener and no longer inside did-stop-loading', async () => {
    const { tasks, contents, load } = rig()
    const seen: boolean[] = []
    contents.on('did-finish-load', () => { seen.push(load.loading) })
    contents.on('did-stop-loading', () => { seen.push(load.loading) })
    void load.load('app://bundle/index.html')
    await tasks.drain()
    expect(seen).toEqual([true, false])
  })

  it('reports a listener that throws and goes on with the next event', async () => {
    const { tasks, log, reported, contents, load } = rig()
    contents.prependListener('dom-ready', () => { throw new Error('listener failed') })
    await Promise.all([load.load('app://bundle/index.html'), tasks.drain()])
    expect(reported.map(String)).toEqual(['Error: listener failed'])
    expect(log).not.toContain('webContents: dom-ready')
    expect(log.slice(-3)).toEqual(['webContents: did-frame-finish-load', 'webContents: did-finish-load', 'webContents: did-stop-loading'])
  })

  it('gives the page the query and hash of the address before any of its code runs, and keeps the page\'s own where the address has none', async () => {
    const first = rig()
    first.contents.on('did-start-loading', () => { first.log.push(`history: ${first.realm.historyCalls.join()}`) })
    void first.load.load('app://bundle/index.html?window=2#/settings')
    await first.tasks.drain()
    expect(first.realm.historyCalls).toEqual(['replace /index.html?window=2#/settings'])
    expect(first.log.slice(0, 3)).toEqual(['webContents: did-start-loading', 'history: ', 'page: preload'])

    const second = rig()
    second.realm.go('/index.html?kept=1#/deep/link')
    void second.load.load('app://bundle/index.html')
    await second.tasks.drain()
    expect(second.realm.historyCalls).toEqual([])
    expect(second.realm.location?.hash).toBe('#/deep/link')
  })

  it('leaves the address of a page nothing holds as it is: its code has read it already', async () => {
    const ready = Promise.resolve()
    const host: PageHost = { held: false, release: () => {}, whenDomReady: () => ready, whenPainted: () => ready, whenLoaded: () => ready, paint: () => {}, showError: () => {} }
    const { tasks, log, realm, load } = rig({ host })
    await Promise.all([load.load('app://bundle/index.html?window=2#/settings'), tasks.drain()])
    expect(realm.historyCalls).toEqual([])
    expect(log).toEqual(['webContents: did-start-loading', 'ipc: open', 'webContents: dom-ready', 'window: ready-to-show', 'webContents: did-frame-finish-load', 'webContents: did-finish-load', 'webContents: did-stop-loading'])
    await Promise.all([load.load('app://bundle/index.html#/next'), tasks.drain()])
    expect(realm.historyCalls).toEqual(['push /index.html#/next'])
  })

  it('refuses an address the window cannot take, and keeps nothing of it', async () => {
    const refusal = new Error('no such page')
    const { tasks, log, load } = rig({ accept: () => { throw refusal } })
    await expect(load.load('app://bundle/unknown.html')).rejects.toBe(refusal)
    await tasks.drain()
    expect([load.address, load.loading, log]).toEqual(['', false, []])
  })

  it('of a later window starts at once and lets its page go when the frame has joined', async () => {
    const { tasks, log, load, arrive } = rig({ foreign: true })
    const done = load.load('app://bundle/worker.html')
    await tasks.drain()
    expect(log).toEqual(['webContents: did-start-loading'])
    arrive(fakePageHost(tasks, log))
    await tasks.drain()
    await done
    expect(log.slice(1, 3)).toEqual(['page: preload', 'page: scripts'])
    expect(log.at(-1)).toBe('webContents: did-stop-loading')
  })
})

describe('a later load of a loaded window', () => {
  async function loaded (): Promise<Rig> {
    const made = rig()
    await Promise.all([made.load.load('app://bundle/index.html'), made.tasks.drain()])
    made.log.length = 0
    made.realm.fire = ((fire) => (type: string, event: object) => { made.log.push(`page: ${type} at ${made.realm.location?.href ?? ''}`); fire(type, event) })(made.realm.fire)
    return made
  }

  it('on the same origin moves the page without a reload, tells it with popstate, and fires the load events again', async () => {
    const { tasks, log, realm, load } = await loaded()
    const done = load.load('app://bundle/index.html?tab=2#/settings').then(() => { log.push('resolved') })
    expect([load.address, load.loading]).toEqual(['app://bundle/index.html', true])
    await tasks.drain()
    await done
    expect(log).toEqual([
      'webContents: did-start-loading',
      'page: popstate at https://app.example/index.html?tab=2#/settings',
      'webContents: dom-ready',
      'webContents: did-frame-finish-load',
      'webContents: did-finish-load',
      'webContents: did-stop-loading',
      'resolved'
    ])
    expect(realm.historyCalls).toEqual(['push /index.html?tab=2#/settings'])
    expect([load.address, load.loading, realm.counts.reload]).toEqual(['app://bundle/index.html?tab=2#/settings', false, 0])
  })

  it('maps a path beside the first address onto the page\'s own folder, and drops the query and hash the new address lacks', async () => {
    const { tasks, realm, load } = await loaded()
    await Promise.all([load.load('app://bundle/views/about.html#top'), tasks.drain()])
    await Promise.all([load.load('app://bundle/index.html'), tasks.drain()])
    expect(realm.historyCalls).toEqual(['push /views/about.html#top', 'push /index.html'])
  })

  it('on another origin, or with an address that is none, rejects by name and changes nothing', async () => {
    const { tasks, log, realm, load } = await loaded()
    for (const address of ['https://example.com/index.html', 'app://other/index.html', 'not an address']) {
      await expect(load.load(address)).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'webContents.loadURL' })
      await expect(load.load(address)).rejects.toThrow(address)
    }
    await tasks.drain()
    expect([log, realm.historyCalls, load.address, load.loading]).toEqual([[], [], 'app://bundle/index.html', false])
  })

  it('asked while a load is in progress waits for it', async () => {
    const { tasks, log, realm, load } = rig()
    const first = load.load('app://bundle/index.html').then(() => { log.push('first resolved') })
    const second = load.load('app://bundle/index.html#/next').then(() => { log.push('second resolved') })
    await tasks.drain()
    await Promise.all([first, second])
    expect(log.indexOf('first resolved')).toBeLessThan(log.lastIndexOf('webContents: did-start-loading'))
    expect(log.filter((line) => line === 'window: ready-to-show')).toHaveLength(1)
    expect(log.at(-1)).toBe('second resolved')
    expect(realm.historyCalls).toEqual(['push /index.html#/next'])
  })
})

describe('a load of another document', () => {
  it('has what the page sent heard before the address moves, so main reads the address it was sent from', async () => {
    const heard: string[] = []
    const held: { load?: PageLoad } = {}
    const { load, tasks } = rig({ route: () => 'document', flush: () => { heard.push(held.load?.address ?? '') } })
    held.load = load
    await Promise.all([load.load('app://bundle/index.html'), tasks.drain()])
    await Promise.all([load.load('app://bundle/other.html'), tasks.drain()])
    expect(heard).toEqual(['app://bundle/index.html'])
  })
})

describe('what a held page waits for', () => {
  it('is there before the page is let go', async () => {
    let done = (): void => {}
    const wanted = new Promise<void>((resolve) => { done = resolve })
    const { tasks, log, load } = rig({ before: () => wanted })
    const loaded = load.load('app://bundle/index.html')
    await tasks.drain()
    expect(log).toEqual(['webContents: did-start-loading'])
    done()
    await tasks.drain()
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    await tasks.drain()
    await loaded
    expect(log.slice(1, 3)).toEqual(['page: preload', 'page: scripts'])
  })
})

/** A held page whose `load` never comes, as with an image that never answers. */
function neverLoads (tasks: ManualTasks, log: string[]): PageHost {
  const real = fakePageHost(tasks, log)
  return {
    get held () { return real.held },
    release: () => { real.release() },
    whenDomReady: async () => { await real.whenDomReady() },
    whenPainted: async () => { await real.whenPainted() },
    whenLoaded: async () => await new Promise<void>(() => {}),
    paint: () => {},
    showError: () => {}
  }
}

describe('a load asked while one is under way', () => {
  const said = (load: Promise<void>): Promise<string> => load.then(() => 'resolved', (error: { code?: string, errno?: number }) => `${String(error.code)} ${String(error.errno)}`)

  it('ends the first, whose promise rejects with ERR_ABORTED, and loads, stopping once', async () => {
    const own = manualTasks()
    const { tasks, log, contents, load } = rig({ host: neverLoads(own, []) })
    const stops: string[] = []
    contents.on('did-stop-loading', () => { stops.push('stop') })
    contents.on('did-fail-load', (_event: unknown, code: number) => { log.push(`failed ${String(code)}`) })
    const run = async (): Promise<void> => { for (let at = 0; at < 6; at++) { await tasks.drain(); await own.drain() } }
    const one = said(load.load('app://bundle/index.html'))
    await run()
    const two = said(load.load('app://bundle/two.html'))
    await run()
    expect([await one, await two, load.loading, load.address, stops.length]).toEqual(['ERR_ABORTED -3', 'resolved', false, 'app://bundle/two.html', 1])
    expect(log.filter((line) => line.startsWith('failed'))).toEqual(['failed -3'])
  })

  it('lets a held page go when the first had not', async () => {
    const { tasks, log, load } = rig({ before: () => new Promise<void>(() => {}) })
    const one = said(load.load('app://bundle/index.html'))
    await tasks.drain()
    const two = load.load('app://bundle/two.html')
    await tasks.drain()
    expect([await one, log.includes('page: scripts')]).toEqual(['ERR_ABORTED -3', false])
    void two.catch(() => {})
  })

  it('a failed load stops loading, and is failed until the next', async () => {
    const { tasks, load } = rig({ accept: () => { throw new Error('no such page') } })
    const one = said(load.load('app://bundle/index.html'))
    await tasks.drain()
    expect([(await one).startsWith('undefined'), load.loading, load.failed]).toEqual([true, false, true])
  })
})

describe('the address main knows for a page that arrived by itself', () => {
  const at = (href: string): { href: string, pathname: string, search: string, hash: string } => {
    const { pathname, search, hash } = new URL(href)
    return { href, pathname, search, hash }
  }

  it('keeps the app\'s form for a page beside the one before it, and takes another origin\'s own address', () => {
    expect(arrivedAddress('app://-/index.html', 'https://app.example/index.html', at('https://app.example/next.html?a=1'))).toBe('app://-/next.html?a=1')
    expect(arrivedAddress('app://-/index.html', 'https://app.example/index.html', at('https://other.example/next.html'))).toBe('https://other.example/next.html')
  })

  it('is the address the page itself gives, where it gives one', async () => {
    const tasks = manualTasks()
    let realm = fakeWindow()
    let leave = (_to?: string): void => {}
    const host = fakePageHost(tasks, [])
    const contents = new EventEmitter()
    const heard: string[] = []
    contents.on('did-navigate', (_event: unknown, url: string) => { heard.push(url) })
    const load = createPageLoad({ task: tasks.task, report: () => {} }, {
      contents,
      frame: { routingId: 7, processId: 9 },
      open: () => {},
      seat: { foreign: false, realm: () => realm, host: () => host, whenHost: async () => await Promise.resolve(host), window: () => new EventEmitter(), accept: () => {}, onLeave: (hear) => { leave = hear } }
    })
    await Promise.all([load.load('https://app.example/index.html'), tasks.drain()])
    realm = Object.assign(fakeWindow('https://other.example/index.html'), { [APP_ADDRESS]: (href: string) => href })
    leave()
    await tasks.drain()
    expect(load.address).toBe('https://other.example/index.html')
    expect(heard.at(-1)).toBe('https://other.example/index.html')
  })
})
