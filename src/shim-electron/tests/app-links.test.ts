import { describe, expect, it, vi } from 'vitest'
import { createAppCore, type ElectronApp } from '../app.js'
import { realPage } from './support/real-page.js'
import { fakeEnv, manualTasks } from './support/seam-fakes.js'
import type { RealmGlobal } from '../seams.js'
import type { Manifest } from '../../contracts/manifest.js'
import type { Orivon } from '../../contracts/capability-api.js'

const MAGNET = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567'

function manifestWith (protocols?: readonly string[]): Manifest {
  return { orivonApiVersion: 0, id: 'com.example.torrent', name: 'Torrent', version: '1.0.0', entry: 'index.html', capabilities: protocols === undefined ? {} : { protocols } }
}

interface Hooks {
  holds?: readonly string[]
  agrees?: boolean
  /** Links waiting for the first listener, which `onOpenUrl` hands it as it registers. */
  waiting?: readonly string[]
}

function fakeOrivon (protocols: readonly string[] | null, hooks: Hooks) {
  const heard: Array<(url: string) => void> = []
  const stops: Array<ReturnType<typeof vi.fn>> = []
  const requestSchemeHandler = vi.fn(async (_scheme: string) => hooks.agrees ?? true)
  const orivon: Pick<Orivon, 'app'> = {
    app: {
      manifest: async () => manifestWith(protocols ?? undefined),
      grants: async () => [],
      requestGrant: async () => false,
      onOpenUrl: (listener) => {
        heard.push(listener)
        const stop = vi.fn()
        stops.push(stop)
        if (heard.length === 1) for (const url of hooks.waiting ?? []) listener(url)
        return stop
      },
      requestSchemeHandler,
      isSchemeHandler: async (scheme) => hooks.holds?.includes(scheme) === true,
      setProgress: async () => {},
      openDevTools: async () => false,
      clientId: async () => ''
    }
  }
  return { orivon, heard, stops, requestSchemeHandler }
}

/** The app core of a page with a boot, not yet loaded: `start()` is what the boot does before and after main. */
function setup (protocols: readonly string[] | null = ['magnet'], hooks: Hooks = {}, global?: object) {
  const fake = fakeOrivon(protocols, hooks)
  const env = fakeEnv(manualTasks(), [], { orivon: fake.orivon as Orivon, ...(global === undefined ? {} : { global: global as RealmGlobal }) })
  const core = createAppCore(env)
  const start = async (): Promise<void> => { await core.load(); core.ready() }
  return { ...fake, env, core, start, app: core.app as ElectronApp }
}

describe('app.setAsDefaultProtocolClient', () => {
  it('asks the person for a scheme the manifest lists, answers false while they decide, and reads true once they agree', async () => {
    const { app, start, requestSchemeHandler } = setup()
    await start()
    expect(app.setAsDefaultProtocolClient('magnet')).toBe(false)
    expect(requestSchemeHandler).toHaveBeenCalledWith('magnet')
    expect(app.isDefaultProtocolClient('magnet')).toBe(false)
    await vi.waitFor(() => { expect(app.isDefaultProtocolClient('magnet')).toBe(true) })
    expect(app.setAsDefaultProtocolClient('magnet')).toBe(true)
    expect(requestSchemeHandler).toHaveBeenCalledTimes(1)
  })

  it('stays false when the person declines', async () => {
    const { app, start, requestSchemeHandler } = setup(['magnet'], { agrees: false })
    await start()
    app.setAsDefaultProtocolClient('magnet')
    await vi.waitFor(() => { expect(requestSchemeHandler).toHaveBeenCalled() })
    await Promise.resolve()
    expect(app.isDefaultProtocolClient('magnet')).toBe(false)
  })

  it('a call before ready, or with no click behind it, is asked at the next click or key press, once', async () => {
    const target = new EventTarget()
    const activation = { isActive: false }
    const global = { addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target), navigator: { userActivation: activation } }
    const { app, core, requestSchemeHandler } = setup(['magnet', 'bitcoin'], {}, global)
    app.setAsDefaultProtocolClient('magnet')
    await core.load()
    core.ready()
    app.setAsDefaultProtocolClient('bitcoin')
    expect(requestSchemeHandler).not.toHaveBeenCalled()
    target.dispatchEvent(new Event('pointerup'))
    expect(requestSchemeHandler.mock.calls).toEqual([['magnet'], ['bitcoin']])
    target.dispatchEvent(new Event('keydown'))
    expect(requestSchemeHandler).toHaveBeenCalledTimes(2)
  })

  it('asks nothing for a scheme the manifest does not list', async () => {
    const { app, start, requestSchemeHandler } = setup(['magnet'])
    await start()
    expect(app.setAsDefaultProtocolClient('mailto')).toBe(false)
    expect(requestSchemeHandler).not.toHaveBeenCalled()
    const silent = setup(null)
    await silent.start()
    expect(silent.app.setAsDefaultProtocolClient('magnet')).toBe(false)
    expect(silent.requestSchemeHandler).not.toHaveBeenCalled()
  })

  it('reads a default the person chose earlier as of load()', async () => {
    const { app, core } = setup(['magnet', 'bitcoin'], { holds: ['magnet'] })
    await core.load()
    expect(app.isDefaultProtocolClient('magnet')).toBe(true)
    expect(app.isDefaultProtocolClient('bitcoin')).toBe(false)
    expect(app.isDefaultProtocolClient('MAGNET')).toBe(true)
  })

  it('before ready answers without throwing and asks nothing: false, or true where the app already is the default', async () => {
    const { app, core, requestSchemeHandler } = setup(['magnet', 'bitcoin'], { holds: ['magnet'] })
    expect([app.setAsDefaultProtocolClient('magnet'), app.isDefaultProtocolClient('magnet'), app.removeAsDefaultProtocolClient('magnet')]).toEqual([false, false, false])
    await core.load()
    expect([app.setAsDefaultProtocolClient('magnet'), app.setAsDefaultProtocolClient('bitcoin'), app.isDefaultProtocolClient('magnet')]).toEqual([true, false, true])
    expect(requestSchemeHandler).not.toHaveBeenCalled()
  })

  it('cannot take itself back out: the person does that in Settings', async () => {
    const { app, start } = setup(['magnet'], { holds: ['magnet'] })
    await start()
    expect(app.removeAsDefaultProtocolClient('magnet')).toBe(false)
    expect(app.isDefaultProtocolClient('magnet')).toBe(true)
  })

  it('works the same in a page with no main, whose runtime starts the app itself', async () => {
    const { orivon, requestSchemeHandler } = fakeOrivon(['magnet'], {})
    const app = realPage({ orivon: orivon as Orivon }).electron.app as ElectronApp
    expect(app.setAsDefaultProtocolClient('magnet')).toBe(false)
    expect(requestSchemeHandler).not.toHaveBeenCalled()
    await app.whenReady()
    expect(app.setAsDefaultProtocolClient('magnet')).toBe(false)
    expect(requestSchemeHandler).toHaveBeenCalledWith('magnet')
  })
})

describe("app.on('open-url')", () => {
  it('hands each link to the listeners with one event and the url, and starts listening only when something does', () => {
    const { app, heard } = setup()
    expect(heard).toHaveLength(0)
    const seen: Array<[boolean, string]> = []
    app.on('open-url', (event: { preventDefault: () => void, defaultPrevented: boolean }, url: string) => { event.preventDefault(); seen.push([event.defaultPrevented, url]) })
    app.on('open-url', (event: { defaultPrevented: boolean }, url: string) => { seen.push([event.defaultPrevented, url]) })
    expect(heard).toHaveLength(1)
    heard[0]?.(MAGNET)
    expect(seen).toEqual([[true, MAGNET], [true, MAGNET]])
  })

  it('works before ready, as macOS delivers it before the app is ready', () => {
    const { app, heard } = setup()
    const urls: string[] = []
    app.on('open-url', (_event: unknown, url: string) => { urls.push(url) })
    heard[0]?.(MAGNET)
    expect(urls).toEqual([MAGNET])
  })

  it('subscribes once for any number of listeners, and unsubscribes when the last is removed', () => {
    const { app, heard, stops } = setup()
    const first = vi.fn()
    const second = vi.fn()
    app.on('open-url', first).addListener('open-url', second)
    expect(heard).toHaveLength(1)
    heard[0]?.(MAGNET)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    app.off('open-url', first)
    expect(stops[0]).not.toHaveBeenCalled()
    app.removeListener('open-url', second)
    expect(stops[0]).toHaveBeenCalledTimes(1)
    app.prependListener('open-url', first)
    expect(heard).toHaveLength(2)
    app.removeAllListeners()
    expect(stops[1]).toHaveBeenCalledTimes(1)
  })

  it('once hears one link', () => {
    const { app, heard, stops } = setup()
    const listener = vi.fn()
    app.once('open-url', listener)
    heard[0]?.(MAGNET)
    heard[0]?.(MAGNET)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(stops[0]).toHaveBeenCalledTimes(1)
    app.prependOnceListener('open-url', listener)
    app.emit('open-url', { preventDefault: () => {} }, MAGNET)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(stops[1]).toHaveBeenCalledTimes(1)
  })

  it('a link waiting for the page reaches a once listener as it registers, and the subscription ends with it', () => {
    const { app, heard, stops } = setup(['magnet'], { waiting: [MAGNET] })
    const listener = vi.fn()
    app.once('open-url', listener)
    expect(listener).toHaveBeenCalledWith(expect.anything(), MAGNET)
    expect(heard).toHaveLength(1)
    expect(stops[0]).toHaveBeenCalledTimes(1)
  })

  it('removeAllListeners stops listening', () => {
    const { app, stops } = setup()
    app.on('open-url', vi.fn())
    app.on('open-url', vi.fn())
    app.removeAllListeners('open-url')
    expect(stops[0]).toHaveBeenCalledTimes(1)
  })

  it('a listener that throws stops the ones after it, as an emitter does, and the error is reported', () => {
    const { app, heard, env } = setup()
    const second = vi.fn()
    app.on('open-url', () => { throw new Error('app bug') })
    app.on('open-url', second)
    heard[0]?.(MAGNET)
    expect(second).not.toHaveBeenCalled()
    expect(env.reported.map(String)).toEqual(['Error: app bug'])
    heard[0]?.(MAGNET)
    expect(env.reported).toHaveLength(2)
  })

  it('keeps a listener for any other app event, which a tab never fires', () => {
    const { app, heard } = setup()
    for (const event of ['second-instance', 'window-all-closed', 'open-file', 'activate']) {
      expect(app.on(event, () => {}), event).toBe(app)
      expect(app.listenerCount(event)).toBe(1)
    }
    expect(heard).toHaveLength(0)
  })
})
