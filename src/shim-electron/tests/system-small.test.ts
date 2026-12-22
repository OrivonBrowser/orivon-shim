// The small members: the screen's points and events, `executeInMainWorld`, `webFrame`'s usage and `app.getGPUInfo`,
// beside what Electron answered (`facts/system.cjs`).

import { describe, expect, it } from 'vitest'
import facts from '../../../scripts/data/electron-facts.json'
import { createContextBridge } from '../context-bridge.js'
import { createGetGpuInfo } from '../gpu-info.js'
import { createScreen, type ScreenRealm } from '../screen.js'
import type { RealmGlobal } from '../seams.js'
import { createWebFrame } from '../web-frame.js'
import { realPage } from './support/real-page.js'

const measured = facts.facts.system

describe('screen', () => {
  it('converts a point by the scale factor: at 1, the point itself, as Electron answered', () => {
    const screen = createScreen({ devicePixelRatio: 1 })
    expect(screen.screenToDipPoint({ x: 3, y: 4 })).toEqual(measured.screenPoint)
    const scaled = createScreen({ devicePixelRatio: 2 })
    expect([scaled.dipToScreenPoint({ x: 3, y: 4 }), scaled.screenToDipPoint({ x: 6, y: 8 })]).toEqual([{ x: 6, y: 8 }, { x: 3, y: 4 }])
    expect([screen.dipToScreenRect, screen.screenToDipRect]).toEqual([undefined, undefined])
  })

  it('fires display-metrics-changed with what changed', () => {
    let resize = (): void => {}
    const realm = { devicePixelRatio: 1, screen: { width: 800, height: 600 }, addEventListener: (type: string, listener: () => void) => { if (type === 'resize') resize = listener } }
    const screen = createScreen(realm as ScreenRealm)
    const seen: unknown[] = []
    screen.on('display-metrics-changed', (_event, display, changed) => { seen.push([(display as { scaleFactor: number }).scaleFactor, changed]) })
    resize()
    realm.devicePixelRatio = 2
    resize()
    expect(seen).toEqual([[2, ['scaleFactor']]])
  })
})

describe('contextBridge.executeInMainWorld', () => {
  const global = { eval: (code: string): unknown => (0, eval)(code) } as unknown as RealmGlobal
  const bridge = createContextBridge(global)

  it('runs the function with a copy of its arguments and answers what it returns, as Electron did', () => {
    const given = { n: 1 }
    expect(bridge.executeInMainWorld({ func: (a: { n: number }, b: number) => { a.n += b; return a.n }, args: [given, 2] })).toBe(measured.renderer.main[1])
    expect(given.n).toBe(1)
    expect(bridge.executeInMainWorld({ func: () => 7 })).toBe(measured.renderer.noArgs)
    expect(bridge.executeInMainWorld({ func: { method () { return 'short' } }.method })).toBe('short')
  })

  it('closes over nothing', () => {
    const near = 3
    expect(() => bridge.executeInMainWorld({ func: () => near })).toThrow()
  })
})

describe('webFrame', () => {
  it('getResourceUsage has Electron\'s kinds and sums the page\'s resources', () => {
    const entries = [{ name: 'https://a/x.png', initiatorType: 'img', decodedBodySize: 10 }, { name: 'https://a/s.js', initiatorType: 'script', decodedBodySize: 5 },
      { name: 'https://a/f.woff2', initiatorType: 'css', decodedBodySize: 2 }]
    const frame = createWebFrame({ performance: { getEntriesByType: () => entries } } as unknown as RealmGlobal)
    const usage = frame.getResourceUsage()
    expect(Object.keys(usage)).toEqual(measured.renderer.usage)
    expect(Object.keys(usage.images)).toEqual(measured.renderer.usageEntry)
    expect([usage.images.size, usage.scripts.count, usage.fonts.size]).toEqual([10, 1, 2])
    expect([frame.clearCache(), frame.setSpellCheckProvider('en-US', { spellCheck: () => {} })]).toEqual([undefined, undefined])
  })
})

describe('app.getGPUInfo', () => {
  const gl = {
    VENDOR: 1, RENDERER: 2, VERSION: 3,
    getExtension: () => ({ UNMASKED_VENDOR_WEBGL: 4, UNMASKED_RENDERER_WEBGL: 5 }),
    getParameter: (name: number) => ({ 3: 'WebGL 2.0', 4: 'Google Inc. (AMD)', 5: 'ANGLE (AMD, AMD Radeon (0x00001636), OpenGL)' })[name]
  }
  const info = createGetGpuInfo({ document: { createElement: () => ({ getContext: () => gl }) } })

  it('names the card from WebGL, and complete adds its strings', async () => {
    await expect(info('basic')).resolves.toEqual({ gpuDevice: [{ active: true, vendorId: 0x1002, deviceId: 0x1636, driverVendor: '', driverVersion: '' }] })
    await expect(info('complete')).resolves.toMatchObject({ auxAttributes: { glVersion: 'WebGL 2.0' } })
  })

  it('rejects with Electron\'s messages for a wrong type and for no GPU', async () => {
    await expect(info('all' as 'basic')).rejects.toThrow(measured.gpuBad.rejected)
    await expect(createGetGpuInfo({})('basic')).rejects.toThrow(measured.gpuBasic.rejected)
  })
})

describe('the module of a page', () => {
  it('has these members built, and keeps a listener of the ones whose events never fire', async () => {
    const { electron } = realPage()
    const of = <T>(name: string): T => (electron as unknown as Record<string, T>)[name] as T
    for (const name of ['nativeTheme', 'screen', 'powerMonitor', 'autoUpdater']) {
      expect(() => { of<{ on: (event: string, listener: () => void) => void }>(name).on('x', () => {}) }, name).not.toThrow()
    }
    const Tray = of<new () => { on: (event: string, listener: () => void) => void }>('Tray')
    expect(() => { new Tray().on('click', () => {}) }).not.toThrow()
    expect(of<{ getSystemIdleTime: () => number }>('powerMonitor').getSystemIdleTime()).toBe(0)
    await expect(of<{ getGPUInfo: (type: string) => Promise<unknown> }>('app').getGPUInfo('basic')).rejects.toThrow(measured.gpuBasic.rejected)
  })
})
