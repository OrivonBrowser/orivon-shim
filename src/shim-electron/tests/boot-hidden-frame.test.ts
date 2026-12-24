// The boot in the page of a hidden window: a frame of the tab, whose boot finds the tab's runtime through `parent`,
// puts its held links back, loads the runtime script in the frame, sets the identity and the page's `require`, and
// lets the window's load release the page only once that is done. The tab's runtime and the frame's runtime script
// are fakes here, which do what `runtime.ts` and the runtime script's first module do; `hidden-page.test.ts` runs the
// real ones. `support/held-page.ts` is the page and the browser around it.

import { afterEach, describe, expect, it } from 'vitest'
import { startBoot } from '../boot.js'
import type { BootConfig } from '../boot-contract.js'
import { tabOf } from '../hidden-frame.js'
import { RUNTIME_GLOBAL, type BootEnv, type FrameJoin, type ProcessLike, type RuntimeApi, type RuntimeGlobal } from '../seams.js'
import { openPage, until, type HeldPage, type PageOptions } from './support/held-page.js'

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.js', format: 'iife' },
  pages: [{ path: 'index.html', hidden: false, require: false }, { path: 'worker.html', hidden: true, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: '/orivon/app/.orivon/install/app',
  mainDirname: '/orivon/app/.orivon/install/app'
}

const pages: HeldPage[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

function realmProcess (): ProcessLike {
  return { type: 'renderer', versions: { node: '24.11.1' }, argv: [], execPath: '/orivon/app/.orivon/toy', env: {}, platform: 'linux' }
}

/** The tab, as far as a frame's boot reads it: a page whose runtime seats each frame that asks, and keeps what it was given. */
async function tabWithRuntime (joined: FrameJoin[] = []): Promise<HeldPage> {
  const tab = await openPage({ html: '<html><head></head><body></body></html>', url: 'http://site.test/index.html' })
  pages.push(tab)
  tab.global.process = realmProcess()
  tab.global[RUNTIME_GLOBAL] = { env: {} as BootEnv, runtime: { adopt: (frame: FrameJoin) => { joined.push(frame); return {} } } as unknown as RuntimeApi }
  return tab
}

/** The frame of a hidden window under `tab`, at `path`, whose runtime script is `frameRuntime`'s unless `options.files` gives another. */
async function hiddenFrame (tab: HeldPage, path: string, options: Partial<PageOptions> = {}): Promise<HeldPage> {
  const frame = await openPage({ html: '<html><head></head><body></body></html>', ...options, files: { 'orivon-electron/runtime.js': 'startRuntime()', ...options.files }, url: `http://site.test/${path}` })
  pages.push(frame)
  const frameView = frame.view
  Object.defineProperty(frameView, 'parent', { configurable: true, value: tab.global })
  return frame
}

/**
 * The runtime script as it runs in a hidden frame, as far as the boot sees it: it gives the frame a `process` of its
 * own, seats the frame through the tab's runtime, and writes the frame's runtime beside the env the frame's boot left.
 */
function frameRuntime (frame: HeldPage, runtime: Partial<RuntimeApi> = {}): void {
  Object.assign(frame.view, {
    startRuntime: () => {
      const global = frame.global
      global.process = realmProcess()
      const slot = global[RUNTIME_GLOBAL] as RuntimeGlobal
      ;(global.parent?.[RUNTIME_GLOBAL]?.runtime as RuntimeApi).adopt({ global, page: slot.env.page })
      slot.runtime = runtime as RuntimeApi
    }
  })
}

const overlayText = (held: HeldPage): string | undefined => held.document.querySelector('[data-orivon-electron-overlay]')?.textContent ?? undefined

describe('the boot in a hidden frame', () => {
  it('loads the runtime script in the frame, sets the identity, and lets the page go only after, without running main', async () => {
    const joined: FrameJoin[] = []
    const tab = await tabWithRuntime(joined)
    const html = '<html><head><script type="orivon/held" data-orivon-type="classic" src="worker.js"></script></head><body></body></html>'
    const files = {
      'orivon-electron/preload.js': "log('frame preload: readyState=' + document.readyState)",
      'worker.js': "log('frame script: process=' + process.type + ' electron=' + process.versions.electron)"
    }
    const frame = await hiddenFrame(tab, 'worker.html', { html, files })
    const own = { require: (): unknown => ({}) }
    frameRuntime(frame, own)

    const booted = startBoot(frame.global, CONFIG)
    // The boot leaves the frame's env where its runtime script reads it, and loads that script.
    expect(frame.global[RUNTIME_GLOBAL]).toEqual({ env: booted.env, runtime: null })
    expect(frame.document.readyState).toBe('loading')
    await until('the seat', () => joined.length === 1)
    expect(joined[0]?.global).toBe(frame.global)
    expect(joined[0]?.page).toBe(booted.env.page)
    expect(joined[0]?.page.held).toBe(true)
    // Seated as its runtime script ran, and not let go until the boot is over.
    joined[0]?.page.release()
    await booted.done
    expect(frame.requested).toEqual(['orivon-electron/runtime.js'])
    expect(frame.global[RUNTIME_GLOBAL]?.runtime).toBe(own)
    // The frame is a renderer of the app as the tab is: its own `process` and navigator carry the identity.
    expect([frame.global.process?.versions.electron, frame.global.process?.type]).toEqual(['44.0.0', 'renderer'])
    expect(frame.global.process).not.toBe(tab.global.process)
    expect(String(frame.global.navigator?.userAgent).match(/Electron\//g)).toHaveLength(1)

    // The release asked for before the boot was over goes on once it is, through the frame's own host.
    frame.parsed()
    frame.loaded()
    await joined[0]?.page.whenLoaded()
    expect(frame.log).toEqual(['frame preload: readyState=loading', 'frame script: process=renderer electron=44.0.0'])
  })

  it('shows a runtime script that leaves no runtime in the frame, and never lets its page go', async () => {
    const tab = await tabWithRuntime()
    const frame = await hiddenFrame(tab, 'worker.html', { files: { 'orivon-electron/runtime.js': "log('runtime: evaluated')" } })
    const booted = startBoot(frame.global, CONFIG)
    await booted.done
    expect(frame.log).toEqual(['runtime: evaluated'])
    expect(overlayText(frame)).toContain('left no runtime')
    booted.env.page.release()
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(booted.env.page.held).toBe(true)
  })

  it('puts the held links back as it begins, and those its parser adds later', async () => {
    const tab = await tabWithRuntime()
    const html = '<html><head><link rel="orivon/held" data-orivon-rel="preload" as="script" href="classic.js"><script type="orivon/held" data-orivon-type="classic" src="classic.js"></script></head><body></body></html>'
    const frame = await hiddenFrame(tab, 'worker.html', { html })
    frameRuntime(frame)
    const rel = (href: string): string | null | undefined => frame.document.querySelector(`link[href="${href}"]`)?.getAttribute('rel')

    const booted = startBoot(frame.global, CONFIG)
    expect(rel('classic.js')).toBe('preload')
    frame.document.body.insertAdjacentHTML('beforeend', '<link rel="orivon/held" data-orivon-rel="preload" as="script" href="late.js">')
    await until('the late link', () => rel('late.js') === 'preload')
    await booted.done
  })

  it.each([true, false])('gives the page the require of the frame\'s own runtime, where the config says the page the frame shows calls it (%s)', async (wanted) => {
    const tab = await tabWithRuntime()
    const frameRequire = (): unknown => ({})
    const frame = await hiddenFrame(tab, 'windows/worker.html')
    frameRuntime(frame, { require: frameRequire })

    // The tab's own page says the opposite, so the answer is the frame's page's and not the first page's.
    await startBoot(frame.global, { ...CONFIG, pages: [{ path: 'index.html', hidden: false, require: !wanted }, { path: 'windows/worker.html', hidden: true, require: wanted }] }).done
    expect(frame.global.require).toBe(wanted ? frameRequire : undefined)
  })
})

describe('the boot in a window of the system the tab opened', () => {
  /** A window whose `opener` is `tab`, which the tab's runtime expects or not. */
  async function opened (tab: HeldPage, expected: boolean): Promise<{ page: HeldPage, closed: () => number, look: () => void }> {
    ;(tab.global[RUNTIME_GLOBAL] as RuntimeGlobal).runtime!.expects = () => expected
    const page = await openPage({ html: '<html><head></head><body></body></html>', url: 'http://site.test/worker.html', files: { 'orivon-electron/runtime.js': 'startRuntime()' } })
    pages.push(page)
    let closes = 0
    const looks: Array<() => void> = []
    Object.assign(page.view, { close: () => { closes++ }, setInterval: (run: () => void) => { looks.push(run) }, clearInterval: () => {} })
    const openedView = page.view
    Object.defineProperty(openedView, 'opener', { configurable: true, value: tab.global })
    return { page, closed: () => closes, look: () => { for (const run of looks) run() } }
  }

  it('finds the tab\'s runtime through opener and joins, and closes itself once the tab\'s runtime is gone', async () => {
    const joined: FrameJoin[] = []
    const tab = await tabWithRuntime(joined)
    const { page, closed, look } = await opened(tab, true)
    Object.assign(page.view, {
      startRuntime: () => {
        const slot = page.global[RUNTIME_GLOBAL] as RuntimeGlobal
        ;(tab.global[RUNTIME_GLOBAL]?.runtime as RuntimeApi).adopt({ global: page.global, page: slot.env.page })
        slot.runtime = {} as RuntimeApi
      }
    })
    startBoot(page.global, CONFIG)
    await until('the seat', () => joined.length === 1)
    look()
    expect(closed()).toBe(0)
    tab.global[RUNTIME_GLOBAL] = { env: {} as BootEnv, runtime: {} as RuntimeApi }
    look()
    expect(closed()).toBe(1)
  })

  it('is no window of the app where the tab does not expect it', async () => {
    const joined: FrameJoin[] = []
    const tab = await tabWithRuntime(joined)
    const { page } = await opened(tab, false)
    expect(tabOf(page.global)).toBeUndefined()
    expect(joined).toEqual([])
  })
})
