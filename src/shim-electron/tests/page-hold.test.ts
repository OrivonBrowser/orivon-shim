// The page host, in a document: what a held page reads, the order in which a release runs the preload, the held
// scripts and the replayed events, and what is left of the hold afterwards. `support/held-page.ts` is the page and
// the browser around it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { createPageHost, loadBundle, siteUrl } from '../page-hold.js'
import { LOAD_EVENTS, type IpcMainEvent, type PageHost, type RuntimeSeed } from '../seams.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { openPage, until, type HeldPage, type PageOptions } from './support/held-page.js'
import { composeParts, fakeEnv } from './support/seam-fakes.js'

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.js', format: 'iife' },
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: '/orivon/app/.orivon/install/app',
  mainDirname: '/orivon/app/.orivon/install/app'
}

/** A page as a build leaves it: every script held, of every kind a page has. */
const PAGE = `<!doctype html>
<html>
<head>
  <title>Held</title>
  <script type="orivon/held" data-orivon-type="classic" src="async.js" async></script>
  <script type="orivon/held" data-orivon-type="classic" src="classic-1.js" crossorigin="anonymous" data-kept="yes"></script>
  <script type="orivon/held" data-orivon-type="classic">log('inline:' + document.readyState)</script>
  <script type="orivon/held" data-orivon-type="classic" src="deferred.js" defer></script>
  <script type="orivon/held" data-orivon-type="module" src="module.js"></script>
  <script type="orivon/held" data-orivon-type="classic" src="classic-2.js"></script>
  <script type="orivon/held" data-orivon-type="module">log('inline-module:' + document.readyState)</script>
</head>
<body><p id="below">below the scripts</p></body>
</html>`

/** The files arrive in the wrong order on purpose: the order that is run is the document's, not the network's. */
const FILES: PageOptions['files'] = {
  'orivon-electron/preload.js': `
    log('preload:' + document.readyState + ' scripts-run=' + (typeof window.pageStarted))
    document.addEventListener('DOMContentLoaded', () => { log('preload heard DOMContentLoaded') })`,
  'async.js': "log('async:' + document.readyState)",
  'classic-1.js': {
    after: 20,
    source: `
    window.pageStarted = true
    log('classic-1:' + document.readyState + ' below=' + (document.getElementById('below') !== null))
    document.addEventListener('readystatechange', () => { log('readystatechange:' + document.readyState) })
    document.onreadystatechange = () => { log('onreadystatechange:' + document.readyState) }
    document.addEventListener('DOMContentLoaded', (event) => { log('DOMContentLoaded:' + document.readyState + ' bubbles=' + event.bubbles) })
    window.addEventListener('load', (event) => { log('load:' + document.readyState + ' target=' + (event.target === document ? 'document' : 'other')) })
    window.onload = () => { log('onload') }
    window.addEventListener('pageshow', (event) => { log('pageshow:persisted=' + event.persisted) })`
  },
  'classic-2.js': "log('classic-2:' + document.readyState)",
  'deferred.js': { after: 20, source: "log('deferred:' + document.readyState)" },
  'module.js': "log('module:' + document.readyState)"
}

const ORDER = [
  'preload:loading scripts-run=undefined',
  'async:loading',
  'classic-1:loading below=true',
  'inline:loading',
  'classic-2:loading',
  'readystatechange:interactive',
  'onreadystatechange:interactive',
  'deferred:interactive',
  'module:interactive',
  'inline-module:interactive',
  'preload heard DOMContentLoaded',
  'DOMContentLoaded:interactive bubbles=true',
  'host: whenDomReady',
  'host: whenPainted',
  'readystatechange:complete',
  'onreadystatechange:complete',
  'load:complete target=document',
  'onload',
  'pageshow:persisted=false',
  'host: whenLoaded'
]

type HostEnv = Omit<RuntimeSeed, 'page'> & { reported: unknown[] }

const pages: HeldPage[] = []

async function page (options: PageOptions): Promise<HeldPage> {
  const opened = await openPage(options)
  pages.push(opened)
  return opened
}

function envOf (held: Pick<HeldPage, 'global'>, config: BootConfig | null = CONFIG): HostEnv {
  const reported: unknown[] = []
  return { orivon: {} as Orivon, config, global: held.global, task: (run) => { setImmediate(run) }, report: (error) => { reported.push(error) }, reported }
}

/** Writes the host's three promises into the page's log as each resolves. */
function logPromises (host: PageHost, log: string[]): Promise<void> {
  void host.whenDomReady().then(() => { log.push('host: whenDomReady') })
  void host.whenPainted().then(() => { log.push('host: whenPainted') })
  return host.whenLoaded().then(() => { log.push('host: whenLoaded') })
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const opened of pages.splice(0)) await opened.close()
})

describe('a held page, released', () => {
  it('runs the preloads and none of the page\'s scripts where the host says so', async () => {
    const held = await page({ html: PAGE, files: FILES })
    const host = createPageHost(envOf(held))
    held.parsed()
    held.loaded()
    host.noScripts = true
    const loaded = logPromises(host, held.log)
    host.release()
    await loaded
    expect(held.log.filter((line) => !line.startsWith('preload') && !line.startsWith('host'))).toEqual([])
    expect(held.log[0]).toBe('preload:loading scripts-run=undefined')
    expect(held.requested).toEqual(['orivon-electron/preload.js'])
  })

  it('runs the preload, then every kind of script, then the replayed events, in the order a parser gives', async () => {
    const held = await page({ html: PAGE, files: FILES })
    const env = envOf(held)
    const host = createPageHost(env)

    // The document goes its own way while main runs: none of it reaches the page.
    held.parsed()
    held.loaded()
    expect(held.document.readyState).toBe('loading')
    expect(host.held).toBe(true)
    expect(held.log).toEqual([])
    expect(held.requested).toEqual([])

    const loaded = logPromises(host, held.log)
    host.release()
    expect(host.held).toBe(false)
    expect(held.log).toEqual([])
    await loaded

    expect(held.log).toEqual(ORDER)
    expect(env.reported).toEqual([])
  })

  it('gives the same order when the document finishes loading only after the scripts are out, and hides the real events', async () => {
    const held = await page({ html: PAGE, files: FILES })
    const early: string[] = []
    const plain: string[] = []
    const late: string[] = []
    const kind = (event: Event): string => `${event.type}:${event.isTrusted ? 'real' : 'replayed'}`
    // Added at the window's capture phase before the host exists: it hears both, whenever the real one comes.
    for (const type of ['DOMContentLoaded', 'load']) held.view.addEventListener(type, (event) => { early.push(kind(event)) }, true)
    // Added before the host where the event is dispatched: once the page is being released it hears the replay only.
    held.document.addEventListener('DOMContentLoaded', (event) => { plain.push(kind(event)) })
    held.view.addEventListener('load', (event) => { plain.push(kind(event)) })
    const host = createPageHost(envOf(held))
    const loaded = logPromises(host, held.log)

    host.release()
    // Released before the parser is done: the preload runs, and no script until every held one is in the document.
    await until('the preload', () => held.log.length === 1)
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(held.log).toEqual(ORDER.slice(0, 1))
    held.parsed()
    // The replayed load waits for the browser's own, however long the document takes.
    await host.whenPainted()
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(held.log).toEqual(ORDER.slice(0, 14))
    expect(held.document.readyState).toBe('interactive')
    // The page's listeners exist by now, and the real load must pass them by: also one at the capture phase, which
    // an event reaches first.
    held.view.addEventListener('load', (event) => { late.push(kind(event)) }, true)
    held.document.addEventListener('readystatechange', (event) => { late.push(kind(event)) }, true)
    held.loaded()
    expect(held.document.readyState).toBe('interactive')
    expect(held.log).toEqual(ORDER.slice(0, 14))
    await loaded

    expect(held.log).toEqual(ORDER)
    expect(early).toEqual(['DOMContentLoaded:real', 'DOMContentLoaded:replayed', 'load:real', 'load:replayed'])
    expect(plain).toEqual(['DOMContentLoaded:replayed', 'load:replayed'])
    expect(late).toEqual(['readystatechange:replayed', 'load:replayed'])
  })

  it("while it holds, the browser's own events reach the listeners that were there before it and no later one", async () => {
    const held = await page({ html: '<html><head></head><body></body></html>' })
    const { document, view } = held
    const heard: string[] = []
    const listen = (who: string): void => {
      const note = (event: Event): void => { heard.push(`${who}: ${event.type} ${event.isTrusted ? 'real' : 'replayed'}`) }
      for (const type of ['readystatechange', 'DOMContentLoaded']) document.addEventListener(type, note)
      for (const type of ['load', 'pageshow']) view.addEventListener(type, note)
    }
    // As the browser's own code and a build's early file listen, before the boot.
    listen('before')
    const host = createPageHost(envOf(held, { ...CONFIG, preload: null }))
    // What runs behind a held page may listen too, and the parser sets the handler of a `<body onload>` after the boot.
    listen('after')
    view.onload = () => { heard.push('after: onload') }
    document.onreadystatechange = () => { heard.push('after: onreadystatechange') }
    held.parsed()
    held.loaded()
    expect(heard).toEqual([
      'before: readystatechange real', 'before: DOMContentLoaded real', 'before: readystatechange real', 'before: load real', 'before: pageshow real'
    ])
    expect(document.readyState).toBe('loading')

    heard.length = 0
    host.release()
    await host.whenLoaded()
    expect(heard).toEqual([
      'before: readystatechange replayed', 'after: readystatechange replayed', 'after: onreadystatechange',
      'before: DOMContentLoaded replayed', 'after: DOMContentLoaded replayed',
      'before: readystatechange replayed', 'after: readystatechange replayed', 'after: onreadystatechange',
      'before: load replayed', 'after: load replayed', 'after: onload',
      'before: pageshow replayed', 'after: pageshow replayed'
    ])
  })

  it.each([['before its document is parsed', false], ['once its document has loaded', true]])('discarded %s, the browser\'s own listener hears the document at the state it has', async (_when, late) => {
    const held = await page({ html: '<html><head></head><body></body></html>' })
    const { document, view } = held
    const heard: string[] = []
    // Electron defines `<webview>` from such a listener.
    view.addEventListener('readystatechange', () => { heard.push(document.readyState) }, true)
    const host = createPageHost(envOf(held, { ...CONFIG, preload: null }))
    const load = (): void => { held.parsed(); held.loaded() }
    if (late) load()
    expect(heard).toEqual(late ? ['loading', 'loading'] : [])
    heard.length = 0
    host.discard?.()
    if (!late) load()
    expect(heard).toEqual(late ? ['complete'] : ['interactive', 'complete'])
  })

  it('leaves the document as the page wrote it, and lets the browser answer again', async () => {
    const held = await page({ html: PAGE, files: FILES })
    const { document } = held
    const host = createPageHost(envOf(held))
    expect(Object.getOwnPropertyDescriptor(document, 'readyState')).toBeDefined()
    held.parsed()
    held.loaded()
    host.release()
    await host.whenLoaded()

    const scripts = Array.from(document.querySelectorAll('script'))
    expect(scripts.map((script) => [script.getAttribute('type'), script.getAttribute('src'), script.hasAttribute('data-orivon-type')])).toEqual([
      [null, 'async.js', false], [null, 'classic-1.js', false], [null, null, false], [null, 'deferred.js', false], ['module', 'module.js', false],
      [null, 'classic-2.js', false], ['module', null, false]
    ])
    // Every other attribute is kept, in the place the held script was, and the preload's element is gone.
    expect(scripts[1]?.outerHTML).toBe('<script src="classic-1.js" crossorigin="anonymous" data-kept="yes"></script>')
    expect(scripts.map((script) => script.hasAttribute('async'))).toEqual([true, false, false, false, false, false, false])
    expect(scripts[3]?.hasAttribute('defer')).toBe(true)
    expect(scripts[2]?.textContent).toBe("log('inline:' + document.readyState)")
    expect(held.requested).toEqual(['orivon-electron/preload.js', 'async.js', 'classic-1.js', 'classic-2.js', 'deferred.js', 'module.js'])

    expect(Object.getOwnPropertyDescriptor(document, 'readyState')).toBeUndefined()
    expect(document.readyState).toBe('complete')
    // A later event of the browser's, a page shown again from the back-forward cache, reaches the page.
    held.fire(held.view, new held.view.PageTransitionEvent('pageshow', { persisted: true }))
    expect(held.log.at(-1)).toBe('pageshow:persisted=true')
  })

  it('a script that does not load fires its own error, and the scripts after it run', async () => {
    const html = `<html><head>
      <script type="orivon/held" data-orivon-type="classic" src="gone.js" onerror="log('gone.js: error')"></script>
      <script type="orivon/held" data-orivon-type="classic" src="next.js"></script>
      <script type="orivon/held" data-orivon-type="module" src="gone.mjs"></script>
      <script type="orivon/held" data-orivon-type="module" src="last.js"></script>
    </head></html>`
    const held = await page({ html, files: { 'next.js': "log('next:' + document.readyState)", 'last.js': "log('last:' + document.readyState)" } })
    held.document.addEventListener('error', (event) => { held.log.push(`error at ${(event.target as Element).getAttribute('src') ?? ''}`) }, true)
    const env = envOf(held, { ...CONFIG, preload: null })
    const host = createPageHost(env)
    held.parsed()
    held.loaded()
    host.release()
    await host.whenLoaded()
    expect(held.log).toEqual(['error at gone.js', 'next:loading', 'error at gone.mjs', 'last:interactive'])
    expect(env.reported).toEqual([])
  })

  it('an async script runs when it arrives, and the replayed load waits for it', async () => {
    const html = `<html><head>
      <script type="orivon/held" data-orivon-type="module" src="slow.js" async></script>
      <script type="orivon/held" data-orivon-type="classic" src="page.js"></script>
    </head></html>`
    const files = {
      'slow.js': { after: 60, source: "log('async:' + document.readyState)" },
      'page.js': "document.addEventListener('DOMContentLoaded', () => { log('DOMContentLoaded') }); window.addEventListener('load', () => { log('load') })"
    }
    const held = await page({ html, files })
    const host = createPageHost(envOf(held, { ...CONFIG, preload: null }))
    held.parsed()
    held.loaded()
    host.release()
    await host.whenLoaded()
    expect(held.log).toEqual(['DOMContentLoaded', 'async:interactive', 'load'])
  })

  it('a listener that throws does not stop the replay, and a preload that does not load is reported', async () => {
    const html = '<html><head><script type="orivon/held" data-orivon-type="classic" src="page.js"></script></head></html>'
    const files = {
      'page.js': `
        document.addEventListener('DOMContentLoaded', () => { throw new Error('listener failed') })
        window.addEventListener('error', (event) => { log('window error: ' + event.error.message) })
        window.addEventListener('load', (event) => { log('load trusted=' + (event.isTrusted === true)) })`
    }
    const held = await page({ html, files })
    const env = envOf(held)
    const host = createPageHost(env)
    held.parsed()
    held.loaded()
    host.release()
    await host.whenLoaded()
    expect(held.log).toEqual(['window error: listener failed', 'load trusted=false'])
    expect(env.reported.map(String)).toEqual(['Error: http://site.test/orivon-electron/preload.js did not load'])
  })

  it('a last step that fails is reported, and the hold ends all the same', async () => {
    const held = await page({ html: '<html><head></head><body></body></html>' })
    const env = envOf(held, { ...CONFIG, preload: null })
    const host = createPageHost(env)
    held.parsed()
    held.loaded()
    // No event of this class can be made from here on, so the step that replays `pageshow` throws.
    Object.assign(held.view, { PageTransitionEvent: undefined })
    host.release()
    await host.whenLoaded()

    expect(env.reported).toHaveLength(1)
    expect(Object.getOwnPropertyDescriptor(held.document, 'readyState')).toBeUndefined()
    expect(held.document.readyState).toBe('complete')
    const heard: string[] = []
    held.view.addEventListener('pageshow', () => { heard.push('pageshow') })
    held.fire(held.view, new held.view.Event('pageshow'))
    expect(heard).toEqual(['pageshow'])
  })

  it('an inline module script that is the last of its group has run before DOMContentLoaded', async () => {
    const html = `<html><head>
      <script type="orivon/held" data-orivon-type="module" src="first.js"></script>
      <script type="orivon/held" data-orivon-type="module" nonce="abc">log('inline module')</script>
    </head></html>`
    const held = await page({ html, files: { 'first.js': "document.addEventListener('DOMContentLoaded', () => { log('DOMContentLoaded') })" }, inlineModuleAfter: 30 })
    const host = createPageHost(envOf(held, { ...CONFIG, preload: null }))
    held.parsed()
    held.loaded()
    host.release()
    await host.whenLoaded()
    expect(held.log).toEqual(['inline module', 'DOMContentLoaded'])
    // The host's own script is gone again.
    expect(held.document.querySelectorAll('script')).toHaveLength(2)
  })

  it('scripts a browser never runs are put back and not waited for', async () => {
    const html = `<html><head>
      <script type="orivon/held" data-orivon-type="classic" src="legacy.js" nomodule></script>
      <script type="orivon/held" data-orivon-type="classic" src="ie.js" for="document" event="onclick"></script>
      <script type="orivon/held" data-orivon-type="classic">log('inline')</script>
      <script type="orivon/held" data-orivon-type="module">log('inline module')</script>
    </head></html>`
    // A served site's policy refuses inline scripts: neither runs, and nothing waits for them.
    const held = await page({ html, files: { 'legacy.js': "log('legacy')" }, inlineScripts: false })
    const host = createPageHost(envOf(held, { ...CONFIG, preload: null }))
    held.parsed()
    held.loaded()
    host.release()
    await host.whenLoaded()
    expect(held.log).toEqual([])
    expect(Array.from(held.document.querySelectorAll('script')).map((script) => script.getAttribute('type'))).toEqual([null, null, null, 'module'])
  })

  it('a page script may dispatch a load event of its own while the page is being released', async () => {
    const html = '<html><head><script type="orivon/held" data-orivon-type="classic" src="page.js"></script></head></html>'
    const files = { 'page.js': "window.addEventListener('load', () => { log('load') }); window.dispatchEvent(new Event('load'))" }
    const held = await page({ html, files })
    const host = createPageHost(envOf(held, { ...CONFIG, preload: null }))
    held.parsed()
    host.release()
    await host.whenDomReady()
    expect(held.log).toEqual(['load'])
    held.loaded()
    await host.whenLoaded()
    expect(held.log).toEqual(['load', 'load'])
  })
})

describe('the page host, held', () => {
  it('is released once, and each promise is the same on every call', async () => {
    const held = await page({ html: '<html><head></head><body></body></html>', files: { 'orivon-electron/preload.js': "log('preload')" } })
    const host = createPageHost(envOf(held))
    expect([host.whenDomReady(), host.whenPainted(), host.whenLoaded()]).toEqual([host.whenDomReady(), host.whenPainted(), host.whenLoaded()])
    expect(host.whenDomReady()).toBe(host.whenDomReady())
    held.parsed()
    held.loaded()
    host.release()
    host.release()
    await host.whenLoaded()
    host.release()
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(held.log).toEqual(['preload'])
  })

  it('lets what waited on a promise, and the task it asked for, run before the next step', async () => {
    const html = '<html><head><script type="orivon/held" data-orivon-type="classic" src="page.js"></script></head></html>'
    const files = { 'page.js': "document.addEventListener('DOMContentLoaded', () => { log('DOMContentLoaded') }); window.addEventListener('load', () => { log('load') })" }
    const held = await page({ html, files })
    const env = envOf(held, { ...CONFIG, preload: null })
    const host = createPageHost(env)
    held.parsed()
    held.loaded()
    // As a window model does: it emits at each promise, and a listener of that event asks for a task.
    void host.whenDomReady().then(() => { held.log.push('dom-ready'); env.task(() => { held.log.push('a task asked for at dom-ready') }) })
    void host.whenPainted().then(() => { held.log.push('ready-to-show'); env.task(() => { held.log.push('a task asked for at ready-to-show') }) })
    host.release()
    await host.whenLoaded()
    expect(held.log).toEqual(['DOMContentLoaded', 'dom-ready', 'a task asked for at dom-ready', 'ready-to-show', 'a task asked for at ready-to-show', 'load'])
  })

  it('shows an error over the page while it is held, paints the window colour, and clears both as it is released', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const held = await page({ html: '<html><head></head><body><p>page</p></body></html>' })
    const { document } = held
    const host = createPageHost(envOf(held, { ...CONFIG, preload: null }))
    host.paint('#80112233')
    host.showError(new Error('main threw'))
    expect(host.held).toBe(true)
    expect(document.querySelector('[data-orivon-electron-overlay]')?.textContent).toContain('Error: main threw')
    expect(document.querySelector('style[data-orivon-electron-background]')?.textContent).toBe(':where(html) { background-color: #11223380; }')
    expect(error).toHaveBeenCalledTimes(1)

    held.parsed()
    held.loaded()
    host.release()
    await host.whenLoaded()
    expect(document.querySelector('[data-orivon-electron-overlay], [data-orivon-electron-background]')).toBeNull()
    host.paint('#000')
    host.showError(new Error('late'))
    expect(document.querySelector('[data-orivon-electron-overlay], [data-orivon-electron-background]')).toBeNull()
    expect(error).toHaveBeenCalledTimes(2)
  })

  it('with no boot config it holds nothing, and its promises follow the document', async () => {
    const held = await page({ html: '<html><head></head><body></body></html>' })
    const host = createPageHost(envOf(held, null))
    expect(host.held).toBe(false)
    expect(Object.getOwnPropertyDescriptor(held.document, 'readyState')).toBeUndefined()
    const loaded = logPromises(host, held.log)
    host.release()
    host.paint('#fff')
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(held.log).toEqual([])
    held.view.addEventListener('pageshow', () => { held.log.push('pageshow') })
    held.parsed()
    await host.whenPainted()
    expect(held.log).toEqual(['host: whenDomReady', 'host: whenPainted'])
    held.loaded()
    await loaded
    expect(held.log).toEqual(['host: whenDomReady', 'host: whenPainted', 'pageshow', 'host: whenLoaded'])
    expect(held.document.querySelector('[data-orivon-electron-background]')).toBeNull()
  })

  it('with no document it holds nothing and every promise is resolved', async () => {
    const host = createPageHost({ orivon: {} as Orivon, config: CONFIG, global: {}, task: (run) => { setImmediate(run) }, report: () => {} })
    expect(host.held).toBe(false)
    await expect(Promise.all([host.whenDomReady(), host.whenPainted(), host.whenLoaded()])).resolves.toBeDefined()
  })
})

describe('loadBundle', () => {
  it('runs an iife bundle as a classic script from the site root, and leaves no element behind', async () => {
    const held = await page({ html: '<html><head></head><body></body></html>', url: 'http://site.test/windows/about.html', files: { 'orivon-electron/main.js': "log('main ran')" } })
    expect(siteUrl(held.global, 'orivon-electron/main.js')).toBe('http://site.test/orivon-electron/main.js')
    await loadBundle(held.global, { url: 'orivon-electron/main.js', format: 'iife' })
    expect(held.log).toEqual(['main ran'])
    expect(held.requested).toEqual(['orivon-electron/main.js'])
    expect(held.document.querySelectorAll('script')).toHaveLength(0)
    await expect(loadBundle(held.global, { url: 'orivon-electron/gone.js', format: 'iife' })).rejects.toThrow('http://site.test/orivon-electron/gone.js did not load')
    expect(held.document.querySelectorAll('script')).toHaveLength(0)
  })

  it('imports an esm bundle and waits for its top-level await', async () => {
    const realm = globalThis as { esmBundle?: string[] }
    realm.esmBundle = []
    const source = "globalThis.esmBundle.push('start'); await new Promise((resolve) => setTimeout(resolve, 20)); globalThis.esmBundle.push('end')"
    await loadBundle({}, { url: `data:text/javascript,${encodeURIComponent(source)}`, format: 'esm' })
    expect(realm.esmBundle).toEqual(['start', 'end'])
    delete realm.esmBundle
    await expect(loadBundle({}, { url: `data:text/javascript,${encodeURIComponent("throw new Error('esm threw')")}`, format: 'esm' })).rejects.toThrow('esm threw')
  })
})

describe('the reference run of the seams, with the real page host', () => {
  it('writes the same log as the fake one', async () => {
    const log: string[] = []
    const html = '<html><head><script type="orivon/held" data-orivon-type="classic" src="page.js"></script></head><body></body></html>'
    const files = {
      'orivon-electron/preload.js': "log('page: preload')",
      'page.js': `
        log('page: scripts')
        document.addEventListener('DOMContentLoaded', () => { log('page: DOMContentLoaded') })
        window.addEventListener('load', () => { log('page: load') })`
    }
    const held = await page({ html, files, log })
    const tasks = { task: (run: () => void) => { setImmediate(run) }, drain: async () => {} }
    const real = createPageHost(envOf(held))
    // The fake host writes a line as it paints; the real one draws, and this adds the line.
    const host = Object.create(real, { paint: { value: (color: string) => { log.push(`page: paint ${color}`); real.paint(color) } } }) as PageHost
    const parts = composeParts(fakeEnv(tasks, log, { config: CONFIG, global: held.global, page: host }))
    const { app } = parts.app
    const { ipcRenderer, BrowserWindow } = parts.windows
    held.parsed()
    held.loaded()

    let resolved = false
    app.on('browser-window-created', (_event: unknown, window: { id: number }) => { log.push(`app: browser-window-created ${String(window.id)}`) })
    app.on('ready', () => { log.push('app: ready') })
    parts.ipc.ipcMain.on('hello', (event: IpcMainEvent, name: string) => { log.push(`main: hello ${name}`); event.reply('welcome', name) })
    void app.whenReady().then(() => {
      log.push('main: whenReady')
      const window = new BrowserWindow({ backgroundColor: '#123456' })
      void window.loadURL('app://bundle/index.html').then(() => { log.push('main: loadURL resolved'); resolved = true })
      for (const { on, event } of LOAD_EVENTS) (on === 'window' ? window : window.webContents).once(event, () => { log.push(`${on}: ${event}`) })
      window.webContents.send('early', 1)
    })
    ipcRenderer.on('early', (_event: unknown, value: number) => { log.push(`renderer: early ${String(value)}`) })

    await parts.app.load()
    parts.app.ready()
    await until('loadURL', () => resolved)
    expect(log).toEqual([
      'app: ready',
      'main: whenReady',
      'page: paint #123456',
      'app: browser-window-created 1',
      'webContents: did-start-loading',
      'page: preload',
      'page: scripts',
      'page: DOMContentLoaded',
      'webContents: dom-ready',
      'renderer: early 1',
      'window: ready-to-show',
      'page: load',
      'webContents: did-frame-finish-load',
      'webContents: did-finish-load',
      'webContents: did-stop-loading',
      'main: loadURL resolved'
    ])
  })
})
