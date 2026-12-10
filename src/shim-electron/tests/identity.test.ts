// The Electron identity: `process.versions.electron` and `.chrome`, `process.type` and the `Electron/` token of
// `navigator.userAgent`, as `applyIdentity` sets them on a realm; the boot, which sets them before the runtime
// script; and the identity script of a page with no boot, which reads its versions off its own tag.

import { Window as DomWindow } from 'happy-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppCore } from '../app.js'
import { startBoot } from '../boot.js'
import type { BootConfig } from '../boot-contract.js'
import { createWindowModel } from '../browser-window.js'
import { electronVersion } from '../generated/electron-exports.json'
import { applyIdentity, IDENTITY_ATTRIBUTES, IDENTITY_GLOBAL, installIdentityScript } from '../identity.js'
import { createIpcBus } from '../ipc.js'
import { startSharedRuntime } from '../runtime.js'
import { RUNTIME_GLOBAL, type ProcessLike, type RealmGlobal, type RuntimeApi } from '../seams.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { openPage, type HeldPage } from './support/held-page.js'

const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.31 Safari/537.36'
const ON = { electron: '44.0.0', chrome: '146.0.7680.31', identify: true }
const OFF = { ...ON, identify: false }

const windows: DomWindow[] = []
const pages: HeldPage[] = []

afterEach(async () => {
  for (const window of windows.splice(0)) await window.happyDOM.close()
  for (const page of pages.splice(0)) await page.close()
})

function realmProcess (): ProcessLike {
  return { versions: { node: '24.11.1', uv: '1.51.0' }, argv: [], execPath: '', env: {}, platform: 'linux' }
}

/** A navigator as a browser has one: `userAgent` is a getter of its class, which answers for a navigator only. */
function fakeNavigator (agent: { text: string }): Navigator {
  class FakeNavigator {
    get userAgent (): string {
      if (!(this instanceof FakeNavigator)) throw new TypeError('Illegal invocation')
      return agent.text
    }
  }
  return new FakeNavigator() as unknown as Navigator
}

/** A realm of the test's own: a `process` and a navigator whose user agent the test can change. */
function fakeRealm (text = CHROME_UA): { global: RealmGlobal, agent: { text: string } } {
  const agent = { text }
  return { global: { process: realmProcess(), navigator: fakeNavigator(agent) }, agent }
}

/** The test DOM, as a browser window whose user agent is `userAgent`. */
function domWindow (userAgent = CHROME_UA, javascript = false): DomWindow {
  const window = new DomWindow({
    url: 'http://site.test/index.html',
    settings: { navigator: { userAgent }, enableJavaScriptEvaluation: javascript, suppressCodeGenerationFromStringsWarning: true }
  })
  windows.push(window)
  return window
}

function tokens (text: string): string[] {
  return text.split(' ')
}

/** The tokens `text` has that `original` has not, once it is held that `text` keeps every token of `original`, in order. */
function added (original: string, text: string): string[] {
  const before = tokens(original)
  const after = tokens(text)
  const gained = after.filter((token) => !before.includes(token))
  expect(after.filter((token) => !gained.includes(token))).toEqual(before)
  return gained
}

describe('applyIdentity', () => {
  it('sets process.versions.electron and .chrome beside every other version, and process.type renderer', () => {
    const { global } = fakeRealm()
    const versions = global.process!.versions
    applyIdentity(global, ON)
    expect(global.process!.versions).toEqual({ node: '24.11.1', uv: '1.51.0', electron: '44.0.0', chrome: '146.0.7680.31' })
    // The same object: a module that kept `process.versions` as it loaded reads the two as well.
    expect(global.process!.versions).toBe(versions)
    expect(global.process!.type).toBe('renderer')
  })

  it('gives navigator.userAgent one Electron token, before Safari/ where Electron writes it, read off the page\'s own string at each read', () => {
    const { global, agent } = fakeRealm()
    applyIdentity(global, ON)
    const navigator = global.navigator!
    expect(navigator.userAgent).toBe('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.31 Electron/44.0.0 Safari/537.36')
    expect(added(CHROME_UA, navigator.userAgent)).toEqual(['Electron/44.0.0'])
    expect(typeof Object.getOwnPropertyDescriptor(navigator, 'userAgent')?.get).toBe('function')
    // An app may replace it, as any global the package changes.
    expect(Object.getOwnPropertyDescriptor(navigator, 'userAgent')?.configurable).toBe(true)
    agent.text = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.1.2 Safari/537.36'
    expect(navigator.userAgent).toBe('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.1.2 Electron/44.0.0 Safari/537.36')
  })

  it('does the same in the test DOM, whose navigator answers through a getter of its class', () => {
    const window = domWindow()
    const global = Object.assign(window, { process: realmProcess() }) as unknown as RealmGlobal
    applyIdentity(global, ON)
    expect(added(CHROME_UA, window.navigator.userAgent)).toEqual(['Electron/44.0.0'])
    expect(window.navigator.userAgent.indexOf('Electron/44.0.0')).toBe(window.navigator.userAgent.indexOf('Safari/') - 'Electron/44.0.0 '.length)
    // A user agent with no Safari/ token gains the token at its end.
    const plain = domWindow('Mozilla/5.0 (X11; Linux x64) AppleWebKit/537.36 (KHTML, like Gecko) HappyDOM/20.0.0')
    applyIdentity(plain as unknown as RealmGlobal, ON)
    expect(plain.navigator.userAgent).toBe('Mozilla/5.0 (X11; Linux x64) AppleWebKit/537.36 (KHTML, like Gecko) HappyDOM/20.0.0 Electron/44.0.0')
  })

  it('with identify false sets none of the three', () => {
    const { global } = fakeRealm()
    applyIdentity(global, OFF)
    expect(global.process!.versions).toEqual({ node: '24.11.1', uv: '1.51.0' })
    expect(global.process!.type).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(global.navigator!, 'userAgent')).toBeUndefined()
    expect(global.navigator!.userAgent).toBe(CHROME_UA)
  })

  it('changes nothing more when called twice', () => {
    const { global } = fakeRealm()
    applyIdentity(global, ON)
    const versions = { ...global.process!.versions }
    const getter = Object.getOwnPropertyDescriptor(global.navigator!, 'userAgent')?.get
    applyIdentity(global, ON)
    expect(global.process!.versions).toEqual(versions)
    expect(global.process!.type).toBe('renderer')
    expect(Object.getOwnPropertyDescriptor(global.navigator!, 'userAgent')?.get).toBe(getter)
    expect(added(CHROME_UA, global.navigator!.userAgent)).toEqual(['Electron/44.0.0'])
  })

  it('takes a later call\'s versions without a second token', () => {
    const { global } = fakeRealm()
    applyIdentity(global, ON)
    applyIdentity(global, { ...ON, electron: '45.1.0' })
    expect(global.process!.versions.electron).toBe('45.1.0')
    expect(added(CHROME_UA, global.navigator!.userAgent)).toEqual(['Electron/45.1.0'])
  })

  it('leaves a user agent that names Electron already as it is', () => {
    const named = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.31 Electron/44.0.0 Safari/537.36'
    const { global } = fakeRealm(named)
    applyIdentity(global, ON)
    expect(global.navigator!.userAgent).toBe(named)
  })

  it('answers the Chromium the tab runs for a chrome left empty, as the Chrome/ token of its user agent names it', () => {
    const { global } = fakeRealm()
    applyIdentity(global, { ...ON, chrome: '' })
    expect(global.process!.versions.chrome).toBe('146.0.7680.31')
    const bare = fakeRealm('Mozilla/5.0 (X11; Linux x64) AppleWebKit/537.36 (KHTML, like Gecko) HappyDOM/20.0.0').global
    applyIdentity(bare, { ...ON, chrome: '' })
    expect(bare.process!.versions).toEqual({ node: '24.11.1', uv: '1.51.0', electron: '44.0.0' })
  })

  it('replaces a versions object it cannot add to with a copy that holds every version and the two', () => {
    const { global } = fakeRealm()
    global.process!.versions = Object.freeze({ node: '24.11.1' })
    applyIdentity(global, ON)
    expect(global.process!.versions).toEqual({ node: '24.11.1', electron: '44.0.0', chrome: '146.0.7680.31' })
  })

  it('sets the user agent alone where there is no process, and leaves a process that comes later as it is', () => {
    const { global } = fakeRealm()
    delete global.process
    expect(() => { applyIdentity(global, ON) }).not.toThrow()
    expect(added(CHROME_UA, global.navigator!.userAgent)).toEqual(['Electron/44.0.0'])
    global.process = realmProcess()
    expect(global.process.versions.electron).toBeUndefined()
    expect(global.process.type).toBeUndefined()
  })

  it('sets process alone where there is no navigator', () => {
    const global: RealmGlobal = { process: realmProcess() }
    applyIdentity(global, ON)
    expect(global.process!.type).toBe('renderer')
  })
})

describe('the boot', () => {
  const CONFIG: BootConfig = {
    schema: 1,
    runtime: 'orivon-electron/runtime.js',
    main: { url: 'orivon-electron/main.js', format: 'iife' },
    preload: null,
    pages: [{ path: 'index.html', hidden: false, require: false }],
    processes: {},
    dev: false,
    files: null,
    identity: ON,
    appPath: '/orivon/app/.orivon/install/app',
    mainDirname: '/orivon/app/.orivon/install/app'
  }

  /** What a part reads of the realm as a script is evaluated: the page's own `process` and user agent, main's `process`. */
  const READ = "'type=' + process.type + ' electron=' + process.versions.electron + ' chrome=' + process.versions.chrome + ' agent=' + navigator.userAgent.split(' ').filter((token) => token.startsWith('Electron/')).join(',')"
  const RUNTIME = `log('runtime: ' + ${READ}); startRuntime()`
  const MAIN = `log('main: ' + (() => { const process = __orivonElectron.runtime.process('main'); return ${READ} })())`

  /** The slice of `orivon` a start reads before main: the grant the gate asks for and the manifest. */
  function orivon (): Orivon {
    const app = {
      manifest: async () => ({ orivonApiVersion: 0, id: 'com.example.toy', name: 'Toy', version: '1.0.0', entry: 'index.html', capabilities: {} }),
      grants: async () => [{ id: '0', origin: 'http://site.test', capability: 'fs', patterns: [], grantedAt: 0 }]
    }
    return { app } as unknown as Orivon
  }

  async function bootedPage (identity: BootConfig['identity']): Promise<{ held: HeldPage, log: string[] }> {
    const log: string[] = []
    const held = await openPage({ html: '<!doctype html><html><head></head><body></body></html>', files: { 'orivon-electron/runtime.js': RUNTIME, 'orivon-electron/main.js': MAIN }, log })
    pages.push(held)
    held.global.orivon = orivon()
    held.global.process = realmProcess()
    Object.assign(held.view, {
      startRuntime: () => { startSharedRuntime({ ipc: createIpcBus, app: createAppCore, windows: createWindowModel, modules: [] }, held.global) }
    })
    await startBoot(held.global, { ...CONFIG, identity }).done
    return { held, log }
  }

  it('sets the identity before the runtime script is evaluated: the page reads renderer, main reads browser and the same versions', async () => {
    const { held, log } = await bootedPage(ON)
    expect(log).toEqual([
      'runtime: type=renderer electron=44.0.0 chrome=146.0.7680.31 agent=Electron/44.0.0',
      'main: type=browser electron=44.0.0 chrome=146.0.7680.31 agent=Electron/44.0.0'
    ])
    const main = (held.global[RUNTIME_GLOBAL]?.runtime as RuntimeApi).process('main')
    expect(main.versions).toBe(held.global.process!.versions)
    expect(main.argv).toEqual([''])
  })

  it('with identify false sets none of them, and main\'s process has no type', async () => {
    const { log } = await bootedPage(OFF)
    expect(log).toEqual([
      'runtime: type=undefined electron=undefined chrome=undefined agent=',
      'main: type=undefined electron=undefined chrome=undefined agent='
    ])
  })
})

describe('the identity script', () => {
  /** Runs `installIdentityScript` from a classic script whose tag carries `attributes`, as the script a build places runs. */
  function runFromTag (window: DomWindow, attributes: string): void {
    Object.assign(window, { installIdentityScript })
    window.document.write(`<!doctype html><html><head><script ${attributes}>installIdentityScript(window)</script></head><body></body></html>`)
  }

  it('reads its versions off its own tag, and defines the function that sets them', () => {
    const window = domWindow(CHROME_UA, true)
    Object.assign(window, { process: realmProcess() })
    runFromTag(window, `${IDENTITY_ATTRIBUTES.electron}="44.1.0" ${IDENTITY_ATTRIBUTES.chrome}="146.0.1.2"`)
    const process = (window as unknown as RealmGlobal).process!
    expect(process.versions).toEqual({ node: '24.11.1', uv: '1.51.0', electron: '44.1.0', chrome: '146.0.1.2' })
    expect(process.type).toBe('renderer')
    expect(added(CHROME_UA, window.navigator.userAgent)).toEqual(['Electron/44.1.0'])

    const identify = (window as unknown as RealmGlobal)[IDENTITY_GLOBAL] as (versions: { electron: string, chrome: string }) => void
    identify({ electron: '45.0.0', chrome: '148.0.0.0' })
    expect(process.versions).toMatchObject({ electron: '45.0.0', chrome: '148.0.0.0' })
    expect(added(CHROME_UA, window.navigator.userAgent)).toEqual(['Electron/45.0.0'])
  })

  it('takes the Electron this package follows and the tab\'s own Chromium where its tag names none', () => {
    const window = domWindow(CHROME_UA, true)
    Object.assign(window, { process: realmProcess() })
    runFromTag(window, `${IDENTITY_ATTRIBUTES.electron}=""`)
    expect((window as unknown as RealmGlobal).process!.versions).toMatchObject({ electron: electronVersion, chrome: '146.0.7680.31' })
  })

  it('sets the user agent alone in a page with no process', () => {
    const window = domWindow(CHROME_UA, true)
    runFromTag(window, `${IDENTITY_ATTRIBUTES.electron}="44.1.0"`)
    expect((window as unknown as RealmGlobal).process).toBeUndefined()
    expect(added(CHROME_UA, window.navigator.userAgent)).toEqual(['Electron/44.1.0'])
  })
})
