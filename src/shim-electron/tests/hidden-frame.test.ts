// The frame of a later window, as an element of the tab's document: where it is put, what it loads, and that it is
// laid out and never shown. `support/held-page.ts` is the document.

import { afterEach, describe, expect, it } from 'vitest'
import { FRAME_MARK, FRAME_SIZE, openHiddenFrame } from '../hidden-frame.js'
import { openPage, type HeldPage } from './support/held-page.js'
import { withoutFrameLoading } from './support/hidden-page.js'

const pages: HeldPage[] = []

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

/** A tab whose page has a frame of its own, and a rule for every `iframe`. */
async function tab (url = 'http://site.test/static/main.html'): Promise<HeldPage> {
  const held = await openPage({ html: '<html><head><style>iframe { display: none; width: 100% }</style></head><body><iframe id="own"></iframe></body></html>', url })
  pages.push(held)
  withoutFrameLoading(held)
  return held
}

describe('openHiddenFrame', () => {
  it("adds the frame to the root of the tab's document, on the page's path from the site's root, marked with the window's id", async () => {
    const held = await tab()
    const element = openHiddenFrame(held.global, { id: 2, path: 'static/worker.html', width: 150, height: 150 })
    expect(element.tagName).toBe('IFRAME')
    expect(element.parentNode).toBe(held.document.documentElement)
    // From the root of the site, whichever folder the tab's own page is in.
    expect(element.getAttribute('src')).toBe('http://site.test/static/worker.html')
    expect(element.getAttribute(FRAME_MARK)).toBe('2')
    expect(held.document.querySelector(`iframe[${FRAME_MARK}="2"]`)).toBe(element)

    // The page's own frame is none of the app's windows, and is left as it was.
    const own = held.document.querySelector('#own')
    expect([own?.hasAttribute(FRAME_MARK), own?.getAttribute('style')]).toEqual([false, null])
    expect(openHiddenFrame(held.global, { id: 3, path: './about.html' }).getAttribute('src')).toBe('http://site.test/about.html')
    expect(held.document.querySelectorAll(`iframe[${FRAME_MARK}]`)).toHaveLength(2)
  })

  it('is laid out at the size the window was given, never painted, and out of reach', async () => {
    const held = await tab()
    const { style } = openHiddenFrame(held.global, { id: 2, path: 'worker.html', width: 150.4, height: 90 })
    const declared = (name: string): [string, string] => [style.getPropertyValue(name), style.getPropertyPriority(name)]
    expect(declared('width')).toEqual(['150px', 'important'])
    expect(declared('height')).toEqual(['90px', 'important'])
    expect(declared('visibility')).toEqual(['hidden', 'important'])
    expect(declared('position')).toEqual(['fixed', 'important'])
    expect(declared('pointer-events')).toEqual(['none', 'important'])
    // Laid out, so the page in it has a size to read: `display: none` would give it none.
    expect(declared('display')[0]).not.toBe('none')

    const element = held.document.querySelector(`iframe[${FRAME_MARK}="2"]`)
    expect([element?.getAttribute('aria-hidden'), element?.getAttribute('tabindex')]).toEqual(['true', '-1'])
  })

  it.each([
    ['no size', {}],
    ['a size that is no number', { width: '150', height: null }],
    ['a size of nothing', { width: 0, height: -20 }],
    ['a size that is not finite', { width: Number.NaN, height: Number.POSITIVE_INFINITY }]
  ])("has the size of Electron's default window where its own was given %s", async (_what, size) => {
    const held = await tab()
    const { style } = openHiddenFrame(held.global, { id: 2, path: 'worker.html', ...size })
    expect(FRAME_SIZE).toEqual({ width: 800, height: 600 })
    expect([style.getPropertyValue('width'), style.getPropertyValue('height')]).toEqual(['800px', '600px'])
  })

  it('refuses by name in a realm that has no document', () => {
    let thrown: { name?: string, api?: string, reason?: string, message?: string } = {}
    try { openHiddenFrame({}, { id: 2, path: 'static/worker.html' }) } catch (error) { thrown = error as typeof thrown }
    expect([thrown.name, thrown.api, thrown.reason]).toEqual(['ElectronShimError', 'BrowserWindow.loadURL', 'desktop-shell'])
    expect(thrown.message).toContain('window 2')
    expect(thrown.message).toContain("'static/worker.html'")
  })
})
