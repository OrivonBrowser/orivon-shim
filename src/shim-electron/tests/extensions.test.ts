// `session.extensions` and the `chrome` an extension sees, beside what Electron 44 does (`facts/extensions.cjs`). A
// page here is a `vm` realm, which has an `eval`, a `JSON` and no document; the files are the disk's.

import nodeCrypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterAll, describe, expect, it } from 'vitest'
import facts from '../../../scripts/data/electron-facts.json'
import { createExtensions } from '../extensions/extensions.js'
import { extensionFiles } from '../extensions/module.js'
import { readPage } from '../extensions/pages.js'
import { idOf, matchPattern } from '../extensions/manifest.js'
import { createStore } from '../extensions/storage.js'
import { createWebRequest, webRequestHooks } from '../web-request.js'
import { rewriteDynamicImports, transformModule } from '../../shim/polyfills/module-esm-transform.js'
import { contentContext, createChrome } from '../extensions/chrome-api.js'
import { end } from '../extensions/hub.js'
import type { Contents, ExtensionEnv, Loaded } from '../extensions/host.js'
import type { RealmGlobal } from '../seams.js'
import { sameWindow } from './support/same-window.js'

const recorded = facts.facts.extensions
// The app's paths are Linux's on every system. On Windows the folder is made on the working drive and named without its
// letter, which Node reads as that drive.
const posix = path.posix
const folderMade = fs.mkdtempSync(path.join(process.platform === 'win32' ? process.cwd() : os.tmpdir(), 'extensions-'))
const top = folderMade.replace(/^[A-Za-z]:/, '').split(path.sep).join('/')
afterAll(() => { fs.rmSync(top, { recursive: true, force: true }) })

let made = 0
function folder (files: Record<string, unknown>): string {
  const root = posix.join(top, `e${String(++made)}`)
  fs.mkdirSync(root, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(posix.dirname(posix.join(root, name)), { recursive: true })
    fs.writeFileSync(posix.join(root, name), typeof text === 'string' ? text : JSON.stringify(text))
  }
  return root
}

const manifest = (more: object = {}): object => ({ name: 'n', version: '1', manifest_version: 3, ...more })

function realm (): Record<string, any> {
  const events = new EventTarget()
  const sandbox: Record<string, any> = {
    Event, setTimeout, addEventListener: events.addEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events), results: []
  }
  const context = vm.createContext(sandbox)
  return vm.runInContext('this', context) as Record<string, any>
}

function host (): { model: ReturnType<typeof createExtensions>, session: object, errors: unknown[], frames: Array<Record<string, any>>, page: (address: string) => { contents: Contents, global: Record<string, any> }, other: object, second: object } {
  const errors: unknown[] = []
  const frames: Array<Record<string, any>> = []
  const pages: Array<{ contents: Contents, global: Record<string, any> }> = []
  const session = { persistent: true }
  const other = { persistent: false }
  const second = { persistent: true }
  const files = extensionFiles(() => fs, () => nodeCrypto)
  const document = {
    documentElement: { appendChild: () => {} },
    createElement: () => {
      const global = realm()
      global.self = global
      frames.push(global)
      return { contentWindow: global, style: {}, setAttribute: () => {}, remove: () => {} }
    }
  }
  const model = createExtensions({
    env: {
      tab: { document } as unknown as RealmGlobal,
      files,
      task: (run) => { setImmediate(run) },
      report: (error) => { errors.push(error) },
      language: () => 'en-US',
      modules: () => ({ transform: transformModule, rewriteDynamicImports }),
      contentsOf: (which) => pages.map((each) => each.contents).filter((contents) => contents.session === which)
    },
    realmOf: (contents) => pages.find((each) => each.contents === contents)?.global as RealmGlobal | undefined,
    folder: () => posix.join(top, `user${String(made)}`),
    write: files.write,
    own: (which) => which === second ? posix.join(top, `user${String(made)}`, 'Partitions', 'second') : undefined,
    persistent: (which) => (which as { persistent: boolean }).persistent
  })
  const page = (address: string): { contents: Contents, global: Record<string, any> } => {
    const global = realm()
    global.window = global
    const contents: Contents = { id: pages.length + 1, session, getURL: () => address, getTitle: () => 'T', reload: () => {}, loadURL: async () => {}, insertCSS: async () => '' }
    const made = { contents, global }
    pages.push(made)
    return made
  }
  return { model, session, errors, frames, page, other, second }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 30) }) }

describe('loadExtension', () => {
  const failures: Array<[keyof typeof recorded.errors, () => string]> = [
    ['missing', () => posix.join(top, 'nowhere')],
    ['noManifest', () => folder({ 'x.txt': 'x' })],
    ['notObject', () => folder({ 'manifest.json': '[]' })],
    ['noName', () => folder({ 'manifest.json': { version: '1', manifest_version: 3 } })],
    ['noVersion', () => folder({ 'manifest.json': { name: 'n', manifest_version: 3 } })],
    ['badVersion', () => folder({ 'manifest.json': manifest({ version: 'x' }) })],
    ['noManifestVersion', () => folder({ 'manifest.json': { name: 'n', version: '1' } })],
    ['missingContentScript', () => folder({ 'manifest.json': manifest({ content_scripts: [{ matches: ['<all_urls>'], js: ['gone.js'] }] }) })],
    ['badMatch', () => folder({ 'manifest.json': manifest({ content_scripts: [{ matches: ['nope'], js: ['a.js'] }] }), 'a.js': '1' })],
    ['missingWorker', () => folder({ 'manifest.json': manifest({ background: { service_worker: 'gone.js' } }) })]
  ]
  it.each(failures)('rejects %s with Electron\'s message', async (name, make) => {
    const { model, session } = host()
    const root = make()
    const message = (recorded.errors[name] as { error: string }).error
    const error = await model.of(session).loadExtension(root).then(() => 'loaded', (thrown: Error) => thrown.message)
    expect(error.split(posix.dirname(root)).join('<dir>')).toBe(message.replace('<dir>/none', `<dir>/${posix.basename(root)}`)
      .replace(/<dir>\/[a-z0-9]+(?= failed| |$)/, `<dir>/${posix.basename(root)}`))
  })

  it('rejects a relative path, a temporary session and a manifest that is not JSON', async () => {
    const { model, session, other } = host()
    await expect(model.of(session).loadExtension('nowhere')).rejects.toThrow((recorded.errors.relative as { error: string }).error)
    await expect(model.of(other).loadExtension(folder({ 'manifest.json': manifest() }))).rejects.toThrow('Extensions cannot be loaded in a temporary session')
    await expect(model.of(session).loadExtension(folder({ 'manifest.json': '{ nope' }))).rejects.toThrow(/Manifest is not valid JSON\.  /)
  })

  it('answers the Extension object, with its id from the key as Chromium makes it, and the events in Electron\'s order', async () => {
    const { model, session } = host()
    const extensions = model.of(session)
    const events: string[] = []
    for (const name of ['extension-loaded', 'extension-ready', 'extension-unloaded']) extensions.on(name, () => { events.push(name) })
    const key = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAx4a2'
    const root = folder({ 'manifest.json': manifest({ key, manifest_version: 4 }) })
    const loaded = await extensions.loadExtension(root)
    expect(loaded.id).toBe('cpbnmfmhiobbajobggekgkcnmicgjfbe')
    expect(Object.keys(loaded).sort()).toEqual(recorded.object.keys)
    expect(loaded.url).toBe(`chrome-extension://${loaded.id}/`)
    await extensions.loadExtension(root)
    expect(extensions.getExtension(loaded.id)).toBe(extensions.getAllExtensions()[0])
    extensions.removeExtension(loaded.id)
    extensions.removeExtension('a'.repeat(32))
    expect(extensions.getExtension(loaded.id)).toBeNull()
    expect(events).toEqual(['extension-loaded', 'extension-ready', 'extension-unloaded', 'extension-loaded', 'extension-ready', 'extension-unloaded'])
  })

  it('makes an id of a to p from the path, and reads localized names', async () => {
    const { model, session } = host()
    const root = folder({ 'manifest.json': manifest({ name: '__MSG_appName__', default_locale: 'en' }), '_locales/en/messages.json': { appName: { message: 'Named' } } })
    const loaded = await model.of(session).loadExtension(root)
    expect(loaded.id).toMatch(/^[a-p]{32}$/)
    expect(loaded.name).toBe('Named')
    expect(idOf(root, (data) => nodeCrypto.createHash('sha256').update(data).digest())).toBe(loaded.id)
  })
})

describe('match patterns', () => {
  it.each([
    ['<all_urls>', 'http://a.test/x', true], ['<all_urls>', 'chrome-extension://abc/x', false], ['*://*/*', 'https://a.test/', true],
    ['*://*/*', 'file:///a', false], ['https://*.example.com/*', 'https://a.example.com/p', true], ['https://*.example.com/*', 'https://example.com/', true],
    ['https://example.com/a*', 'https://example.com/abc?q=1', true], ['https://example.com/a*', 'http://example.com/abc', false],
    ['file:///*', 'file:///orivon/app/i.html', true], ['http://127.0.0.1/*', 'http://127.0.0.1:8080/', true], ['*://*/excluded*', 'http://a/excluded', true]
  ])('%s against %s', (pattern, address, matched) => {
    const test = matchPattern(pattern)
    expect(typeof test === 'function' && test(address)).toBe(matched)
  })
})

describe('content scripts and the background', () => {
  const probe = (): string => folder({
    'manifest.json': manifest({
      permissions: ['storage', 'tabs', 'scripting'],
      background: { service_worker: 'bg.js' },
      content_scripts: [
        { matches: ['<all_urls>'], js: ['start.js'], run_at: 'document_start' },
        { matches: ['<all_urls>'], js: ['idle.js', 'two.js'] },
        { matches: ['<all_urls>'], exclude_matches: ['*://*/excluded*'], js: ['excl.js'] },
        { matches: ['<all_urls>'], js: ['mainworld.js'], world: 'MAIN' }
      ]
    }),
    'bg.js': `
      const log = []
      chrome.runtime.onInstalled.addListener((d) => log.push(d.reason))
      chrome.runtime.onMessage.addListener((m, sender, respond) => {
        if (m.q === 'sender') respond({ keys: Object.keys(sender).sort(), tab: sender.tab.id, when: m.when, hasU: 'u' in m, n: m.n })
        else if (m.q === 'async') { setTimeout(() => respond('later'), 5); return true }
        else if (m.q === 'promise') return Promise.resolve('promised')
        else if (m.q === 'state') {
          (async () => {
            const toTab = await chrome.tabs.sendMessage(sender.tab.id, { to: 'content' })
            const exec = await chrome.scripting.executeScript({ target: { tabId: sender.tab.id }, func: (p) => p + typeof document, args: ['t:'] })
            const sync = await chrome.storage.sync.get().catch((e) => e.message)
            const bad = await chrome.tabs.sendMessage(99, 1).catch((e) => e.message)
            respond({ log, toTab, exec: exec[0].result, sync, bad, tabs: (await chrome.tabs.query({})).length })
          })()
          return true
        }
      })
      chrome.runtime.onConnect.addListener((port) => { port.onMessage.addListener((m) => port.postMessage({ echo: m, sender: port.sender.id === chrome.runtime.id })) })
    `,
    'start.js': 'var shared = "start"; results.push("start")',
    'idle.js': `
      results.push('idle:' + typeof shared)
      chrome.runtime.onMessage.addListener((m, s, respond) => respond({ got: m.to, sender: Object.keys(s).sort().join(' ') }))
      var out = {}
      var done = (async () => {
        out.pageVar = typeof pageVar
        out.id = chrome.runtime.id
        out.url = chrome.runtime.getURL('/p.html')
        out.reply = await chrome.runtime.sendMessage({ q: 'sender', when: new Date(0), u: undefined, n: NaN })
        out.callback = await new Promise((resolve) => chrome.runtime.sendMessage({ q: 'async' }, resolve))
        out.promised = await chrome.runtime.sendMessage({ q: 'promise' })
        out.none = await chrome.runtime.sendMessage({ q: 'none' })
        out.port = await new Promise((resolve) => { const port = chrome.runtime.connect({ name: 'p' }); port.onMessage.addListener((m) => { resolve({ m, name: port.name }); port.disconnect() }); port.postMessage({ hello: 1 }) })
        await chrome.storage.local.set({ a: 1, b: { c: [1] } })
        out.storage = await chrome.storage.local.get(null)
        out.defaults = await chrome.storage.local.get({ z: 5, a: 0 })
        out.state = await chrome.runtime.sendMessage({ q: 'state' })
        out.global = window.chrome === chrome
        window.finished = JSON.stringify(out)
      })()`,
    'two.js': 'results.push("two")',
    'excl.js': 'results.push("excl")',
    'mainworld.js': 'results.push("main:" + typeof chrome)'
  })

  it('runs them, and carries messages, ports and storage between them', async () => {
    const at = host()
    await at.model.of(at.session).loadExtension(probe())
    const { contents, global } = at.page('https://a.test/')
    at.model.starting(contents)
    for (let n = 0; n < 40 && global.finished === undefined; n++) await settle()
    expect(at.errors).toEqual([])
    expect(global.results[0]).toBe('start')
    expect([...global.results].sort()).toEqual(['excl', 'idle:string', 'main:undefined', 'start', 'two'])
    const out = JSON.parse(global.finished as string) as Record<string, any>
    const content = recorded.content.done
    expect(out.pageVar).toBe('undefined')
    expect(out.url).toBe(`chrome-extension://${out.id as string}/p.html`)
    expect(out.reply).toEqual({ keys: content.reply.sender.keys.split(' '), tab: 1, when: content.reply.when, hasU: content.reply.hasU, n: content.reply.n })
    expect(out.callback).toBe(content.callback)
    expect(out.promised).toBe(content.promised)
    expect(out.none).toBeUndefined()
    expect(out.port).toEqual(content.port)
    expect(out.storage).toEqual(content.storage)
    expect(out.defaults).toEqual(content.storageDefaults)
    expect(out.state).toEqual({ log: ['install'], toTab: { got: 'content', sender: 'id origin url' }, exec: 't:undefined', sync: '"sync" is not available in this instance of Chrome', bad: 'Could not establish connection. Receiving end does not exist.', tabs: 1 })
    expect(out.global).toBe(true)
  })

  it('leaves an excluded address alone, and injects nothing once removed or in a file page without access', async () => {
    const at = host()
    const loaded = await at.model.of(at.session).loadExtension(probe())
    const excluded = at.page('https://a.test/excluded')
    at.model.starting(excluded.contents)
    await settle()
    expect(excluded.global.results).not.toContain('excl')
    const file = at.page('file:///orivon/app/i.html')
    at.model.starting(file.contents)
    await settle()
    expect(file.global.results).toEqual([])
    at.model.of(at.session).removeExtension(loaded.id)
    const after = at.page('https://a.test/')
    at.model.starting(after.contents)
    await settle()
    expect(after.global.results).toEqual([])
  })

  it('tells a second load of the same version it started, not that it was installed', async () => {
    const at = host()
    const root = folder({ 'manifest.json': manifest({ background: { scripts: ['b.js'] } }), 'b.js': 'var log = []; chrome.runtime.onInstalled.addListener(() => log.push("installed")); chrome.runtime.onStartup.addListener(() => log.push("startup"))' })
    await at.model.of(at.session).loadExtension(root)
    await settle()
    await at.model.of(at.session).loadExtension(root)
    await settle()
    expect(at.frames.map((frame) => [...frame.log as string[]])).toEqual([['installed'], ['startup']])
  })
})

describe('content scripts after a window loads another page', () => {
  it('run in the new page, whose window object is the one the page before had', async () => {
    const at = host()
    await at.model.of(at.session).loadExtension(folder({
      'manifest.json': manifest({ content_scripts: [{ matches: ['<all_urls>'], js: ['a.js'], run_at: 'document_start' }] }),
      'a.js': 'results.push(document.title)'
    }))
    const page = at.page('https://app.example/')
    const first = page.global
    first['document'] = { title: 'first', readyState: 'complete' }
    const frame = sameWindow(first)
    page.global = frame.window
    at.model.starting(page.contents)
    const second = realm()
    second['window'] = second
    second['document'] = { title: 'second', readyState: 'complete' }
    frame.load(second)
    at.model.starting(page.contents)
    expect([[...first['results'] as string[]], [...second['results'] as string[]], at.errors]).toEqual([['first'], ['second'], []])
  })
})

describe('an extension page', () => {
  it('takes its styles and images inline and its scripts out, in order', async () => {
    const at = host()
    const root = folder({
      'manifest.json': manifest(),
      'p.html': '<link rel="stylesheet" href="s.css"><img src="/i.svg"><script src="a.js"></script><script>inline()</script><script src="b.js" type="module"></script>',
      's.css': 'p { color: red }', 'i.svg': '<svg/>', 'a.js': 'A', 'b.js': 'B'
    })
    const loaded = await at.model.of(at.session).loadExtension(root)
    const page = readPage({ files: extensionFiles(() => fs, () => nodeCrypto) }, { extension: loaded } as never, `${root}/p.html`)
    expect(page.scripts.map((each) => [each.code, each.module])).toEqual([['A', false], ['B', true]])
    expect(page.html).toBe(`<style>p { color: red }</style><img src="data:image/svg+xml;base64,${btoa('<svg/>')}">`)
  })

  it.each([
    ['space in the end tag', '<p></p><script src="a.js"></script ><script>inline()</script\n>'],
    ['attributes in the end tag', '<p></p><script src="a.js"></SCRIPT type="x"><script>inline()</script/>'],
    ['a script left open', '<p></p><script src="a.js"></script><script>inline()'],
    ['a tag joined by taking another out', '<p></p><script src="a.js"></script><scr<script></script>ipt>inline()</script>']
  ])('takes out every script: %s', async (_shape, markup) => {
    const at = host()
    const root = folder({ 'manifest.json': manifest(), 'p.html': markup, 'a.js': 'A' })
    const loaded = await at.model.of(at.session).loadExtension(root)
    const page = readPage({ files: extensionFiles(() => fs, () => nodeCrypto) }, { extension: loaded } as never, `${root}/p.html`)
    expect(page.scripts.map((each) => each.code)).toEqual(['A'])
    expect(page.html).toBe('<p></p>')
  })
})

describe('chrome.storage.local', () => {
  it('writes what changed and tells listeners old and new values', () => {
    let text: string | undefined
    const store = createStore({ read: () => text, write: (next) => { text = next } })
    const seen: unknown[] = []
    store.onChange((changes) => { seen.push(changes) })
    store.set({ a: 1 })
    store.set({ a: 1 })
    store.remove('a')
    expect(seen).toEqual([{ a: { newValue: 1 } }, { a: { oldValue: 1 } }])
    expect(store.get('a')).toEqual({})
    expect(store.bytesInUse()).toBe(0)
  })
})

describe('an extension loaded in two sessions', () => {
  /** Loads `root` into `session`, has its content script read what is stored and add `name`, and answers what it read. */
  async function visit (at: ReturnType<typeof host>, session: object, root: string, name: string): Promise<unknown> {
    await at.model.of(session).loadExtension(root)
    const page = at.page('https://app.example/')
    Object.assign(page.contents, { session })
    page.global['visitor'] = name
    at.model.starting(page.contents)
    await settle()
    return page.global['results'][0]
  }
  const extension = (): string => folder({
    'manifest.json': manifest({ content_scripts: [{ matches: ['<all_urls>'], js: ['a.js'] }] }),
    'a.js': 'var as = visitor; chrome.storage.local.get().then(function (got) { results.push(Object.keys(got).sort().join()); var add = {}; add[as] = 1; chrome.storage.local.set(add) })'
  })

  it('keeps what each stores apart from the other', async () => {
    const root = extension()
    const at = host()
    expect(await visit(at, at.session, root, 'first')).toBe('')
    expect(await visit(at, at.second, root, 'other')).toBe('')
    expect(await visit(at, at.session, root, 'again')).toBe('first')
    expect(await visit(at, at.second, root, 'back')).toBe('other')
    expect(at.errors).toEqual([])
  })

  it('gives a partition what was kept for every session in the app\'s folder, once', async () => {
    const root = extension()
    const at = host()
    const loaded = await at.model.of(at.session).loadExtension(root)
    const user = posix.join(top, `user${String(made)}`)
    const id = loaded.id
    // As a run that kept one folder for every session left it.
    for (const [name, text] of [['Extension State', '{"version":"1"}'], ['Extension Settings', '{"kept":1}']] as const) {
      fs.mkdirSync(posix.join(user, name), { recursive: true })
      fs.writeFileSync(posix.join(user, name, `${id}.json`), text)
    }
    const next = host()
    expect(await visit(next, next.second, root, 'other')).toBe('kept')
    expect(await visit(next, next.session, root, 'first')).toBe('kept')
  })
})

describe('a page of an extension that has gone', () => {
  const background = 'var heard = []; chrome.runtime.onConnect.addListener((port) => { heard.push("connected"); port.onDisconnect.addListener(() => heard.push("disconnected")) })'

  it('leaves nothing of itself on the extension\'s storage', () => {
    const listeners = new Set<unknown>()
    const loaded = {
      extension: { id: 'a', url: 'chrome-extension://a/', manifest: {} }, read: { manifest: {} }, contexts: new Set(), registered: new Map(), dispose: [],
      store: { onChange: (listener: unknown) => { listeners.add(listener); return () => { listeners.delete(listener) } } }
    } as never as Loaded
    const env = {} as ExtensionEnv
    const context = contentContext(env, loaded, { realm: realm() as never, contents: { id: 1 } as Contents, frameId: 0, url: () => 'https://app.example/' })
    createChrome(env, loaded, context)
    expect(listeners.size).toBe(1)
    end(loaded.contexts, context)
    expect([listeners.size, loaded.contexts.size, loaded.dispose.length]).toEqual([0, 0, 0])
  })

  it('disconnects the ports its content script opened', async () => {
    const at = host()
    await at.model.of(at.session).loadExtension(folder({
      'manifest.json': manifest({ background: { scripts: ['b.js'] }, content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] }),
      'b.js': background,
      'c.js': 'chrome.runtime.connect()'
    }))
    const page = at.page('https://app.example/')
    at.model.starting(page.contents)
    await settle()
    page.global['dispatchEvent'](new Event('pagehide'))
    await settle()
    expect([...at.frames[0]?.['heard'] as string[]]).toEqual(['connected', 'disconnected'])
    expect(at.errors).toEqual([])
  })

  it('tells the background when a page it connected to closes', async () => {
    const at = host()
    const page = at.page('https://app.example/')
    await at.model.of(at.session).loadExtension(folder({
      'manifest.json': manifest({ background: { scripts: ['b.js'] }, content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] }),
      'b.js': 'var heard = []; chrome.runtime.onMessage.addListener((m, sender) => { chrome.tabs.connect(sender.tab.id).onDisconnect.addListener(() => heard.push("disconnected")) })',
      'c.js': 'chrome.runtime.onConnect.addListener(() => {}); chrome.runtime.sendMessage("here")'
    }))
    at.model.starting(page.contents)
    await settle()
    page.global['dispatchEvent'](new Event('pagehide'))
    await settle()
    expect([...at.frames[0]?.['heard'] as string[]]).toEqual(['disconnected'])
    expect(at.errors).toEqual([])
  })

  it('hears no more messages once it closed, though writing it took the listeners off its window', async () => {
    const at = host()
    await at.model.of(at.session).loadExtension(folder({
      'manifest.json': manifest({ background: { scripts: ['b.js'] } }),
      'b.js': 'var ask = () => chrome.runtime.sendMessage("x").then(() => "heard", (error) => error.message)',
      'p.html': '<script src="p.js"></script>',
      'p.js': 'chrome.runtime.onMessage.addListener((m, s, respond) => respond("here"))'
    }))
    await settle()
    const id = at.model.of(at.session).getAllExtensions()[0]!.id
    let events = new EventTarget()
    const frame = realm()
    frame['addEventListener'] = (type: string, listener: () => void) => { events.addEventListener(type, listener) }
    frame['document'] = { open: () => { events = new EventTarget() }, write: () => {}, close: () => {}, readyState: 'loading' }
    await at.model.pageAt(`chrome-extension://${id}/p.html`)!.write(frame as never)
    const ask = async (): Promise<string> => await (at.frames[0]!['ask'] as () => Promise<string>)()
    expect(await ask()).toBe('heard')
    events.dispatchEvent(new Event('pagehide'))
    expect(await ask()).toBe('Could not establish connection. Receiving end does not exist.')
  })
})

describe('modules, requests and tab queries', () => {
  it('runs a module service worker, whose import() Chrome refuses, and import() in a content script', async () => {
    const { model, session, errors, frames, page } = host()
    const root = folder({
      'manifest.json': manifest({ background: { service_worker: 'sw/bg.js', type: 'module' }, content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] }),
      'sw/bg.js': 'import { n } from "./dep.js"; self.got = [n, import.meta.url.endsWith("/sw/bg.js"), this]; import("./dep.js").catch((error) => { self.refused = error.message })',
      'sw/dep.js': 'export const n = 4',
      'c.js': 'import(chrome.runtime.getURL("m.js")).then((m) => { results.push(m.id === chrome.runtime.id) })',
      'm.js': 'export const id = chrome.runtime.id'
    })
    const one = page('https://app.test/index.html')
    await model.of(session).loadExtension(root)
    model.starting(one.contents)
    await settle()
    expect(frames[0]?.['got']).toEqual([4, true, undefined])
    expect(frames[0]?.['refused']).toMatch(/^import\(\) is disallowed on ServiceWorkerGlobalScope/)
    expect([...one.global['results'] as unknown[]]).toEqual([true])
    expect(errors).toEqual([])
  })

  it('answers tabs.query with the shown page as the active one, whatever window is asked', async () => {
    const { model, session, errors, frames, page } = host()
    const ask = 'Promise.all([{ active: true, currentWindow: true }, { currentWindow: true }, { active: false }].map((filter) => chrome.tabs.query(filter))).then((all) => { self.ids = JSON.stringify(all.map((tabs) => tabs.map((tab) => tab.id))) })'
    page('https://app.test/index.html')
    page('https://app.test/second.html')
    await model.of(session).loadExtension(folder({ 'manifest.json': manifest({ permissions: ['tabs'], background: { service_worker: 'bg.js' } }), 'bg.js': ask }))
    await settle()
    expect(JSON.parse(frames[0]?.['ids'] as string)).toEqual([[1], [1, 2], [2]])
    expect(errors).toEqual([])
  })

  it('hears the session\'s requests in Chrome\'s shape, cancels, redirects and adds a header for version 2, after the app\'s listener', async () => {
    const { model, session, errors, frames } = host()
    const webRequest = createWebRequest({ report: (error) => { errors.push(error) }, warn: () => {} })
    Object.assign(session, { webRequest })
    const bg = [
      'self.seen = []',
      'chrome.webRequest.onBeforeRequest.addListener((d) => { seen.push([d.type, d.tabId, d.url]); if (d.url.endsWith("/no")) return { cancel: true }; if (d.url.endsWith("/old")) return { redirectUrl: "https://a.test/new" } }, { urls: ["<all_urls>"] }, ["blocking"])',
      'chrome.webRequest.onBeforeSendHeaders.addListener((d) => ({ requestHeaders: [...d.requestHeaders, { name: "x-ext", value: "1" }] }), { urls: ["https://a.test/*"] }, ["blocking", "requestHeaders"])'
    ].join('\n')
    const extensions = model.of(session)
    const loaded = await extensions.loadExtension(folder({ 'manifest.json': manifest({ manifest_version: 2, permissions: ['webRequest'], background: { scripts: ['bg.js'] } }), 'bg.js': bg }))
    await settle()
    const trip = (): any => webRequestHooks(webRequest)?.trip({ resourceType: 'xhr' }, new AbortController().signal)
    const request = (url: string): object => ({ url: new URL(url), method: 'GET', headers: new Headers() })
    expect(await trip().beforeRequest(request('https://a.test/yes'))).toBeUndefined()
    expect(await trip().beforeRequest(request('https://a.test/no'))).toBe('cancel')
    expect((await trip().beforeRequest(request('https://a.test/old'))).href).toBe('https://a.test/new')
    expect((await trip().beforeSendHeaders(request('https://a.test/yes'), new Map())).get('x-ext')).toBe('1')
    expect(frames[0]?.['seen'][0]).toEqual(['xmlhttprequest', -1, 'https://a.test/yes'])
    webRequest.onBeforeRequest((_details: unknown, callback: (answer: object) => void) => { callback({ cancel: false }) })
    expect(await trip().beforeRequest(request('https://a.test/no'))).toBe('cancel')
    extensions.removeExtension(loaded.id)
    webRequest.onBeforeRequest(null)
    expect(trip()).toBeUndefined()
    expect(errors).toEqual([])
  })
})
