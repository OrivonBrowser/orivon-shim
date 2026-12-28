// `webFrame`: the page's zoom, its styles and its `eval`, as a preload reaches them.

import { describe, expect, it } from 'vitest'
import { createWebFrame } from '../web-frame.js'
import { fakeWindow } from './support/fake-window.js'

describe('webFrame', () => {
  it('setZoomFactor sets a CSS zoom on the page\'s root, and the level is the factor on Electron\'s scale', () => {
    const page = fakeWindow()
    const webFrame = createWebFrame(page)
    expect([webFrame.getZoomFactor(), webFrame.getZoomLevel()]).toEqual([1, 0])
    webFrame.setZoomFactor(1.5)
    expect([page.rootStyle.zoom, webFrame.getZoomFactor()]).toEqual(['1.5', 1.5])
    webFrame.setZoomLevel(1)
    expect([page.rootStyle.zoom, webFrame.getZoomFactor(), webFrame.getZoomLevel()]).toEqual(['1.2', 1.2, 1])
    expect(() => { webFrame.setZoomFactor(0) }).toThrow(/greater than 0/)
  })

  it('executeJavaScript runs the code in the page and resolves with its value, awaited; a throw rejects', async () => {
    const page = fakeWindow()
    const webFrame = createWebFrame(page)
    await expect(webFrame.executeJavaScript('1 + 2')).resolves.toBe(3)
    await expect(webFrame.executeJavaScript('Promise.resolve("later")')).resolves.toBe('later')
    await expect(webFrame.executeJavaScript('throw new Error("from the page")')).rejects.toThrow('from the page')
    expect(page.evaluated).toHaveLength(3)
    const heard: unknown[] = []
    await webFrame.executeJavaScript('4', false, (result: unknown) => { heard.push(result) })
    expect(heard).toEqual([4])
  })

  it('executeJavaScriptInIsolatedWorld runs each script in the one world and resolves with the last value', async () => {
    const webFrame = createWebFrame(fakeWindow())
    await expect(webFrame.executeJavaScriptInIsolatedWorld(999, [{ code: 'globalThis.__seen = 1' }, { code: 'globalThis.__seen + 1' }])).resolves.toBe(2)
    delete (globalThis as Record<string, unknown>).__seen
  })

  it('insertCSS adds a style to the page and answers the key that removes it', () => {
    const page = fakeWindow()
    const webFrame = createWebFrame(page)
    const key = webFrame.insertCSS('body { color: red }')
    expect([typeof key, page.styles.map((style) => style.textContent)]).toEqual(['string', ['body { color: red }']])
    webFrame.removeInsertedCSS('not a key')
    expect(page.styles).toHaveLength(1)
    webFrame.removeInsertedCSS(key)
    expect(page.styles).toEqual([])
  })

  it('answers no frame where the page has none, and a name Electron lacks reads undefined', () => {
    const webFrame = createWebFrame(fakeWindow())
    expect([webFrame.findFrameByName('x'), webFrame.firstChild, webFrame.parent, webFrame.opener]).toEqual([null, null, null, null])
    expect(webFrame.top).toBe(webFrame)
    expect((webFrame as unknown as Record<string, unknown>).notAMember).toBeUndefined()
  })
})

describe('webFrame of a frame that went to another document', () => {
  it('answers the zoom the new document has, not the one set on the one before', () => {
    const page = fakeWindow()
    const webFrame = createWebFrame(page)
    webFrame.setZoomFactor(2)
    Object.defineProperty(page, 'document', { configurable: true, value: fakeWindow().document })
    expect([webFrame.getZoomFactor(), webFrame.getZoomLevel()]).toEqual([1, 0])
    webFrame.setZoomFactor(1.5)
    expect(webFrame.getZoomFactor()).toBe(1.5)
  })
})
