// Every name electron.d.ts declares on the window, menu, tray, image, download, request, message and platform
// classes, on the shim's own objects: its kind is the one the same object has in Electron on Linux
// (`facts/unlisted-names.cjs`), `undefined` for a name Linux has not. And what the members built beside those names do.

import { describe, expect, it } from 'vitest'
import FACTS from '../../../scripts/data/electron-facts.json'
import { createInputSender, isInput } from '../input-events.js'
import { placeFrame } from '../view-frame.js'
import { clientRequest, downloadItem, incomingMessage, utilityChild } from './support/handed-objects.js'
import { realPage } from './support/real-page.js'

const LINUX = FACTS.facts['unlisted-names'].answered as unknown as Record<string, { static: Record<string, string>, instance: 'absent' | Record<string, string> }>
const ANSWERS = FACTS.facts['unlisted-answers']

type Electron = Record<string, any>

async function page (): Promise<{ electron: Electron, objects: Record<string, any>, statics: Record<string, any> }> {
  const electron = realPage().electron as unknown as Electron
  await electron.app.whenReady()
  const channel = new electron.MessageChannelMain()
  const objects = {
    BaseWindow: new electron.BaseWindow(),
    BrowserWindow: new electron.BrowserWindow(),
    View: new electron.View(),
    WebContentsView: new electron.WebContentsView(),
    ImageView: new electron.ImageView(),
    Menu: new electron.Menu(),
    MenuItem: new electron.MenuItem({ label: 'item' }),
    Tray: new electron.Tray(electron.nativeImage.createEmpty()),
    TouchBar: new electron.TouchBar({ items: [] }),
    ShareMenu: new electron.ShareMenu({ urls: [] }),
    NativeImage: electron.nativeImage.createEmpty(),
    DownloadItem: downloadItem(),
    ClientRequest: clientRequest(),
    IncomingMessage: incomingMessage(),
    MessageChannelMain: channel,
    MessagePortMain: channel.port1,
    UtilityProcess: utilityChild(),
    Notification: new electron.Notification({ title: 'title' }),
    PowerMonitor: electron.powerMonitor,
    Screen: electron.screen,
    SystemPreferences: electron.systemPreferences,
    InAppPurchase: electron.inAppPurchase,
    PushNotifications: electron.pushNotifications,
    NativeTheme: electron.nativeTheme,
    AutoUpdater: electron.autoUpdater
  }
  const statics = {
    BaseWindow: electron.BaseWindow, BrowserWindow: electron.BrowserWindow, Menu: electron.Menu, NativeImage: electron.nativeImage,
    TouchBar: electron.TouchBar, Notification: electron.Notification, UtilityProcess: electron.utilityProcess
  }
  return { electron, objects, statics }
}

const kindOf = (object: any, name: string): string => {
  const value = object[name]
  return value === null ? 'null' : typeof value
}

// Electron leaves these unset until the item is in a menu or a template gives them; the shim's read the same.
const UNSET: Readonly<Record<string, string>> = { 'MenuItem.menu': 'undefined' }

describe('the declared names of the window and platform classes', () => {
  it('has each with the kind Electron on Linux gives it', async () => {
    const { objects, statics } = await page()
    const wrong: string[] = []
    for (const [name, members] of Object.entries(LINUX)) {
      // \`app.dock\` is \`undefined\` on Linux, so there is no \`Dock\` to read.
      if (members.instance === 'absent') { expect(name).toBe('Dock'); continue }
      for (const [object, expected] of [[statics[name], members.static], [objects[name], members.instance]] as const) {
        for (const [member, kind] of Object.entries(expected)) {
          const key = `${name}.${member}`
          const found = kindOf(object, member)
          if (found !== (UNSET[key] ?? kind)) wrong.push(`${key}: ${found}, Electron ${kind}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('reads and writes a window\'s properties through its methods', async () => {
    const { electron } = await page()
    new electron.BrowserWindow()
    const window = new electron.BaseWindow({ title: 'given', show: false })
    expect([window.title, window.accessibleTitle, window.closable, window.resizable, window.visibleOnAllWorkspaces]).toEqual(['given', 'given', true, true, false])
    window.title = 'set'
    window.resizable = false
    window.accessibleTitle = 'spoken'
    expect([window.getTitle(), window.isResizable(), window.accessibleTitle]).toEqual(['set', false, ANSWERS.properties.accessibleTitle.after])
    expect([window.excludedFromShownWindowsMenu, window.snapped, window.tabbingIdentifier]).toEqual([undefined, undefined, undefined])
    expect(electron.BaseWindow.clearPersistedState('x')).toBeUndefined()
    expect(() => { window.setProgressBar(0.5); window.setIcon('/a.png'); window.setSkipTaskbar(true) }).not.toThrow()
    expect(window.getMediaSourceId()).toBe(`window:${String(window.id)}:0`)
  })

  it('answers purchases, images and saved state as Electron on Linux does', async () => {
    const { electron } = await page()
    expect(electron.inAppPurchase.canMakePayments()).toBe(ANSWERS.canMakePayments)
    expect(electron.inAppPurchase.getReceiptURL()).toBe(ANSWERS.getReceiptURL)
    await expect(electron.inAppPurchase.purchaseProduct('x')).rejects.toThrow('can only be used on macOS')
    expect(() => electron.nativeImage.createEmpty().getNativeHandle()).toThrow('Not implemented')
    expect(electron.nativeImage.createMenuSymbol('x').isEmpty()).toBe(ANSWERS.menuSymbol.imageEmpty)
    const [item] = electron.Menu.buildFromTemplate([{ role: 'copy' }]).items
    expect({ role: item.role, submenu: item.submenu, icon: item.icon, accelerator: item.accelerator })
      .toEqual({ role: ANSWERS.role.role, submenu: ANSWERS.role.submenu, icon: ANSWERS.role.icon, accelerator: ANSWERS.role.accelerator })
  })

  it('names the page a link\'s download came from, and none for main\'s', () => {
    expect(downloadItem().getInitiatorOrigin()).toBe(FACTS.facts['unlisted-names'].values.download.initiator)
  })

  it('blurs what is behind a view', () => {
    const element = { nodeName: 'DIV', style: { cssText: '' }, toggleAttribute: () => {}, removeAttribute: () => {}, setAttribute: () => {} }
    placeFrame(element as unknown as HTMLElement, { x: 0, y: 0, width: 1, height: 1, shown: true, order: 1, background: undefined, radius: 0, blur: 4 })
    expect(element.style.cssText).toContain('backdrop-filter: blur(4px) !important')
  })

  it('counts a key \`sendInputEvent\` made as input, and no other event of a script\'s', () => {
    const sent: Event[] = []
    class Key extends Event {}
    const target = { dispatchEvent: (event: Event) => { sent.push(event); return false }, tagName: 'BODY' }
    createInputSender(() => ({ document: { body: target, activeElement: target } as never, KeyboardEvent: Key as never })).send({ type: 'keyDown', keyCode: 'K', modifiers: ['control'] })
    expect(sent.map((event) => [event.isTrusted, isInput(event)])).toEqual([[false, true]])
    expect(isInput(new Event('keydown'))).toBe(false)
  })
})
