// `capturePage` and `printToPDF` of a page with an origin of its own, which its agent copies: what the tab is given, and what
// it makes of it. How the picture and the pages look is a browser's to say; the drawing here is a stand-in's.

import { MessagePort as NodePort } from 'node:worker_threads'
import { encode } from 'fast-png'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_GLOBAL } from '../seams.js'
import { openPage, until, type HeldPage } from './support/held-page.js'
import { electronOf, openTab, type Site } from './support/hidden-page.js'
import { CONFIG, openIsolatedFrames } from './support/isolated-frame.js'

const { postMessage } = NodePort.prototype
const opened: HeldPage[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const each of opened.splice(0)) await each.close() })

type Window_ = InstanceType<ReturnType<typeof electronOf>['BrowserWindow']>
interface Shown {
  readonly window: Window_
  /** The text of each image the tab drew. */
  readonly drawn: string[]
  /** The frames the tab laid a copy out in, as they were added. */
  readonly laid: Element[]
  /** The empty document each of those was given first. */
  readonly policies: string[]
  /** What an address of the tab's origin was made of. */
  readonly addressed: unknown[]
  /** Has the page's port answer the next questions with `value`. */
  readonly answerWith: (value: unknown) => void
}

/** A window of 300 by 200 that shows `html`: as a `data:` address, or from a handler of `http`. */
async function show (html: string, served = false): Promise<Shown> {
  let forged: { readonly value: unknown } | undefined
  vi.spyOn(NodePort.prototype, 'postMessage').mockImplementation(function (this: NodePort, value: { say?: string } | null, ...rest) {
    postMessage.call(this, value?.say === 'answer' && forged !== undefined ? { ...value, ...forged } : value, ...rest)
  })
  const code = `(() => {
    const { app, BrowserWindow, protocol } = ${RUNTIME_GLOBAL}.runtime.require('electron')
    app.whenReady().then(async () => {
      protocol.handle('http', () => new Response(html, { headers: { 'content-type': 'text/html' } }))
      const win = window.win = new BrowserWindow()
      await win.loadURL(served ? 'http://made.test/' : 'data:text/html,' + encodeURIComponent(html))
      log('ready')
    })
  })()`
  const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': code }, log: [], pages: opened }
  const [drawn, laid, policies, addressed]: [string[], Element[], string[], unknown[]] = [[], [], [], []]
  const tab = await openTab(site, '<!doctype html><html><head></head><body></body></html>', (held) => {
    const view = held.view as unknown as Record<string, any>
    Object.assign(view, { html, served, Response })
    // The browser's part of a drawing.
    const context = { fillRect: () => {}, save: () => {}, restore: () => {}, beginPath: () => {}, rect: () => {}, clip: () => {}, drawImage: (image: { src?: string }) => { if (image.src !== undefined) drawn.push(decodeURIComponent(image.src)) }, getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }) }
    Object.assign(view['HTMLImageElement'].prototype, { decode: async () => {} })
    Object.assign(view['HTMLCanvasElement'].prototype, { getContext: () => context, toBlob: (done: (blob: Blob) => void) => { done(new Blob([encode({ width: 1, height: 1, channels: 3, data: new Uint8Array(3) }) as BlobPart])) } })
    // orivon:locked-global -- the elements of a test DOM, which lays nothing out
    for (const [name, value] of [['clientWidth', 300], ['clientHeight', 200]] as const) Object.defineProperty(view['HTMLIFrameElement'].prototype, name, { configurable: true, get: () => value })
    const make = view['URL'].createObjectURL
    view['URL'].createObjectURL = (blob: unknown) => { addressed.push(blob); return make.call(view['URL'], blob) }
    openIsolatedFrames(held, opened)
    const root = held.document.documentElement
    const append = root.appendChild
    root.appendChild = function <T extends Node>(this: HTMLElement, node: T): T {
      const frame = node as unknown as HTMLIFrameElement
      if (frame.hasAttribute?.('data-orivon-electron-print') !== true) return append.call(this, node) as T
      laid.push(frame)
      policies.push(frame.srcdoc)
      frame.removeAttribute('srcdoc')
      // The empty document the browser gives a frame, with the lists the test DOM has none of.
      const settings = view['happyDOM'].settings as { disableIframePageLoading: boolean }
      settings.disableIframePageLoading = true
      const added = append.call(this, node) as T
      settings.disableIframePageLoading = false
      void openPage({ html: '<!doctype html>', url: 'about:blank' }).then((page) => {
        opened.push(page)
        Object.assign(page.document, { fonts: { ready: Promise.resolve() }, images: [] })
        // orivon:locked-global -- an element of a test DOM
        Object.defineProperty(frame, 'contentWindow', { value: page.view })
        frame.dispatchEvent(new view['Event']('load'))
      })
      return added
    }
  })
  await until('main', () => site.log.includes('ready'))
  return { window: (tab.view as unknown as { win: Window_ }).win, drawn, laid, policies, addressed, answerWith: (value) => { forged = { value } } }
}
const PAGE = '<title>Invoice</title><style>.paper{color:red}</style><h1>Invoice 42</h1><p id="p"></p><script>document.getElementById("p").textContent = "written by a script"</script>'

describe.each([['a data: address', false], ['a handler of http', true]])('the page of %s', (_name, served) => {
  it('is pictured at the size of its window, as it stands', async () => {
    const { window, drawn } = await show(PAGE, served)
    const image = await window.webContents.capturePage() as { isEmpty: () => boolean, getSize: () => unknown }
    expect([image.isEmpty(), image.getSize()]).toEqual([false, { width: 300, height: 200 }])
    expect(drawn).toHaveLength(1)
    expect(drawn[0]).toMatch(/^data:image\/svg\+xml[^]*Invoice 42[^]*written by a script/)
    expect((await window.capturePage({ x: 1, y: 2, width: 30, height: 20 }) as typeof image).getSize()).toEqual({ width: 30, height: 20 })
  })

  it('is printed, and laid out for paper in a frame that has no address and runs nothing', async () => {
    const { window, laid, policies, addressed } = await show(PAGE, served)
    const before = addressed.length
    const file = await window.webContents.printToPDF({}) as Uint8Array
    expect(new TextDecoder('latin1').decode(file.subarray(0, 5))).toBe('%PDF-')
    expect(laid.map((frame) => [frame.getAttribute('sandbox'), frame.hasAttribute('src'), frame.isConnected])).toEqual([['allow-same-origin', false, false]])
    expect(policies).toEqual([expect.stringMatching(/Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"/)])
    expect(addressed.slice(before)).toEqual([])
  })
})

describe('what a page says it looks like', () => {
  it('is a text: anything else is refused, and changes neither the size nor the paper', async () => {
    const { window, answerWith } = await show(PAGE)
    for (const value of [undefined, null, 1, 'x', {}, { svg: 1 }]) {
      answerWith(value)
      await expect(window.webContents.capturePage()).rejects.toThrow('The page answered with no copy of itself.')
      await expect(window.webContents.printToPDF({})).rejects.toThrow('The page answered with no copy of itself.')
    }
    answerWith({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>', width: 1e9, height: 1e9, base: {} })
    expect((await window.webContents.capturePage() as { getSize: () => unknown }).getSize()).toEqual({ width: 300, height: 200 })
    await expect(window.webContents.printToPDF({})).rejects.toThrow('Failed to print to PDF')
  })

  it('is laid out without what loads or runs, whatever the text holds', async () => {
    const { window, laid, answerWith } = await show(PAGE)
    const parts = '<script>1</script><iframe src="/index.html"></iframe><link rel="stylesheet" href="/a.css"/><object data="/a"></object><meta http-equiv="refresh" content="0"/>'
    answerWith({ svg: `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><p>kept</p>${parts}</div></foreignObject></svg>`, margins: {} })
    await window.webContents.printToPDF({})
    const text = (laid[0] as HTMLIFrameElement).contentWindow?.document.documentElement.outerHTML
    expect(text).toContain('<p>kept</p>')
    expect(text).not.toMatch(/<(script|iframe|link|object|meta)/)
  })
})
