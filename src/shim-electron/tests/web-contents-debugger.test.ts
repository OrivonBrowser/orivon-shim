// `webContents.debugger`: the DevTools protocol a page in a tab can carry out. An app that lays a hidden view's page
// out at a screen's size does it through `Emulation.setDeviceMetricsOverride`; nothing else of the protocol is the
// page's to use. The tab is a happy-dom document whose frames have realms of their own; it lays nothing out, so the
// frame's `innerWidth`, which a browser takes from the frame's size, is not read here.

import { afterEach, describe, expect, it } from 'vitest'
import { REAL_FACTORIES, createPageHost } from '../factories.js'
import { startPageRuntime, type ElectronModule } from '../runtime.js'
import { VIEW_MARK } from '../view-frame.js'
import { openPage, type HeldPage } from './support/held-page.js'
import { pageOrivon } from './support/real-page.js'

const pages: HeldPage[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

async function tab (): Promise<{ held: HeldPage, electron: ElectronModule }> {
  const held = await openPage({ html: '<!doctype html><html><head></head><body></body></html>', url: 'http://site.test/index.html' })
  pages.push(held)
  Object.assign(held.global, { orivon: pageOrivon(), reportError: () => {} })
  return { held, electron: startPageRuntime(REAL_FACTORIES, createPageHost, held.global).require('electron') as ElectronModule }
}

const sizeOf = (held: HeldPage, id: number): [string, string] => {
  const frame = held.document.querySelector(`iframe[${VIEW_MARK}="${String(id)}"]`) as HTMLIFrameElement
  return [frame.style.getPropertyValue('width'), frame.style.getPropertyValue('height')]
}

const METRICS = {
  width: 1920,
  height: 1080,
  deviceScaleFactor: 1,
  mobile: false,
  screenWidth: 1920,
  screenHeight: 1080,
  positionX: 0,
  positionY: 0,
  screenOrientation: { type: 'landscapePrimary', angle: 0 }
}

describe('webContents.debugger', () => {
  it('is attached once, and lays a view\'s page out at the size an override names until it is cleared', async () => {
    const { held, electron } = await tab()
    const view = new electron.WebContentsView()
    view.setBounds({ x: 0, y: 0, width: 300, height: 200 })
    const { debugger: debug } = view.webContents
    expect(view.webContents.debugger).toBe(debug)
    expect(debug.isAttached()).toBe(false)
    await expect(debug.sendCommand('Emulation.setDeviceMetricsOverride', METRICS)).rejects.toMatchObject({ name: 'ElectronShimError', api: 'webContents.debugger.sendCommand' })
    debug.attach()
    expect(debug.isAttached()).toBe(true)
    expect(() => { debug.attach('1.3') }).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'webContents.debugger.attach' }))

    await view.webContents.loadURL('about:blank')
    await expect(debug.sendCommand('Emulation.setDeviceMetricsOverride', METRICS)).resolves.toEqual({})
    expect(sizeOf(held, view.webContents.id)).toEqual(['1920px', '1080px'])
    expect(view.getBounds()).toEqual({ x: 0, y: 0, width: 300, height: 200 })
    view.setBounds({ x: 0, y: 0, width: 320, height: 240 })
    expect(sizeOf(held, view.webContents.id)).toEqual(['1920px', '1080px'])
    await expect(debug.sendCommand('Emulation.clearDeviceMetricsOverride')).resolves.toEqual({})
    expect(sizeOf(held, view.webContents.id)).toEqual(['320px', '240px'])

    // Every other method is the browser's, and names itself.
    const other = await debug.sendCommand('Network.enable', {}).catch((error: unknown) => error) as Record<string, unknown>
    expect(other).toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'webContents.debugger.sendCommand' })
    expect(String(other.message)).toContain('Network.enable')

    const detached: unknown[] = []
    debug.on('detach', (_event: unknown, reason: unknown) => { detached.push(reason) })
    debug.detach()
    expect([debug.isAttached(), detached]).toEqual([false, []])
    debug.attach()
    view.webContents.close()
    expect([debug.isAttached(), detached]).toEqual([false, ['target closed']])
  })

  it('cannot set the viewport of the tab\'s page, which is the browser\'s', async () => {
    const { electron } = await tab()
    const window = new electron.BrowserWindow()
    window.webContents.debugger.attach()
    const refused = await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', METRICS).catch((error: unknown) => error) as Record<string, unknown>
    expect(refused).toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'webContents.debugger.sendCommand' })
    expect(String(refused.message)).toContain('Emulation.setDeviceMetricsOverride')
  })
})
