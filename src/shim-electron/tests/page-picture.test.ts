// @vitest-environment happy-dom
// The copy of a page `capturePage` draws, and the frames of a subscription. What the drawn copy looks like is a
// browser's to say; here is what goes into it.

import { describe, expect, it, vi } from 'vitest'
import { pictureOptionsOf, keepPictureOptions } from '../contents-picture-options.js'
import { addContentsPictures, cssColor, PAINT_HEARD } from '../contents-pictures.js'
import { changedArea, partOf, watchFrames } from '../frame-subscription.js'
import { copyPage, svgAddress, type PageView } from '../page-picture-copy.js'
import { styleText } from '../page-picture-style.js'

const page = (html: string, head = ''): PageView => {
  document.head.innerHTML = head
  document.body.innerHTML = html
  return window as unknown as PageView
}
const copy = async (view: PageView, media = (_query: string): boolean => true): Promise<string> => await copyPage({
  view, media, data: async (address) => `data:read,${address}`, text: async () => null
}).svg

describe('copyPage', () => {
  it('holds what was typed, ticked and chosen, which the markup does not say', async () => {
    const view = page('<input id="a"><input id="b" type="checkbox"><textarea id="c"></textarea><select><option>one</option><option id="d">two</option></select>')
    const get = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
    get<HTMLInputElement>('a').value = 'typed <&"'
    get<HTMLInputElement>('b').checked = true
    get<HTMLTextAreaElement>('c').value = 'a note'
    get<HTMLOptionElement>('d').selected = true
    const svg = await copy(view)
    expect(svg).toMatch(/<input[^>]*id="a"[^>]*value="typed &lt;&amp;&quot;"/)
    expect(svg).toMatch(/<input[^>]*id="b"[^>]*checked=""/)
    expect(svg).toMatch(/<textarea[^>]*>a note<\/textarea>/)
    expect(svg).toMatch(/<option[^>]*id="d"[^>]*selected=""/)
  })

  it('places a scrolled box with a mark the browser scrolls to', async () => {
    const view = page('<div id="s" style="overflow: auto; height: 50px">words</div>')
    const box = document.getElementById('s') as HTMLElement
    // orivon:locked-global -- an element of a test DOM
    for (const [name, value] of Object.entries({ scrollHeight: 500, clientHeight: 50, clientWidth: 80, offsetWidth: 95 })) Object.defineProperty(box, name, { value })
    box.scrollTop = 120
    expect(await copy(view)).toMatch(/words<orivon-mark data-orivon-mark=""[^>]*top:120px!important[^>]*scroll-initial-target:nearest/)
  })

  it('runs nothing and loads nothing: no script, handler or address is left', async () => {
    const view = page('<p onclick="x()">text</p><script>var secret = 1</script><noscript>none</noscript><iframe data-orivon-electron-window="2"></iframe>')
    const svg = await copy(view)
    expect(svg).not.toMatch(/onclick|secret|<noscript[^>]*>none|data-orivon-electron-window/)
  })

  it('puts a shadow tree where it is drawn, with what a slot is given in the slot', async () => {
    const view = page('<div id="host"><b>given</b></div>')
    const root = (document.getElementById('host') as HTMLElement).attachShadow({ mode: 'open' })
    root.innerHTML = '<i>inside</i><slot></slot>'
    expect((await copy(view)).replace(/ style="[^"]*"/g, '')).toMatch(/<i>inside<\/i><slot><b>given<\/b><\/slot>/)
  })

  it('is a document an XML parser takes, whatever the text holds', async () => {
    const view = page('<p id="p"></p>')
    const element = document.getElementById('p') as HTMLElement
    element.textContent = 'a\u0001b\ud800c'
    element.setAttribute('data-ok', '1')
    expect(await copy(view)).toMatch(/<p[^>]*>abc<\/p>/)
  })

  it('is loaded from an address with nothing in it an address may not hold', () => {
    expect(svgAddress('<a b="#1">50%\n</a>')).toBe('data:image/svg+xml;charset=utf-8,%3ca b=%22%231%22%3e50%25%0a%3c/a%3e')
  })
})

describe('styleText', () => {
  const text = (css: string, media = (_query: string): boolean => true): string =>
    styleText({ view: page('<p class="p">x</p>', `<style>${css}</style>`), media, link: (address) => `[${address}]` }).css

  it('makes a state an attribute of the copy, and leaves a class that is spelt like one', () => {
    const css = text('.p:hover { color: red } :root { --a: 1 } .hover\\:x { color: blue }')
    expect(css).toContain('.p[data-orivon-state~="hover"]')
    expect(css).toContain('[data-orivon-state~="root"]')
    expect(css).toContain('.hover\\:x')
  })

  it('asks the page its media queries', () => {
    const asked: string[] = []
    const css = text('@media (min-width: 5px) { .p { color: red } } @media print { .p { color: blue } }', (query) => { asked.push(query); return !query.includes('print') })
    expect(asked).toEqual(expect.arrayContaining(['(min-width: 5px)', 'print']))
    expect([css.includes('red'), css.includes('blue')]).toEqual([true, false])
  })

  it('names the bytes of a picture by its whole address', () => {
    expect(text('.p { background-image: url("a/b.png") }')).toContain('url("[http')
  })
})

const pixels = (width: number, height: number, set: ReadonlyArray<readonly [number, number]> = []): { width: number, height: number, data: Uint8Array } => {
  const data = new Uint8Array(width * height * 4)
  for (const [x, y] of set) data[(y * width + x) * 4] = 255
  return { width, height, data }
}

describe('the frames of a page', () => {
  it('finds the box of what changed, and cuts it out', () => {
    const before = pixels(6, 5)
    const after = pixels(6, 5, [[1, 2], [4, 3]])
    expect(changedArea(undefined, after)).toEqual({ x: 0, y: 0, width: 6, height: 5 })
    expect(changedArea(before, before)).toBeUndefined()
    const area = changedArea(before, after)
    expect(area).toEqual({ x: 1, y: 2, width: 4, height: 2 })
    expect(partOf(after, area as NonNullable<typeof area>)).toEqual(pixels(4, 2, [[0, 0], [3, 1]]))
  })

  it('sends the page at once, then as it changes, and nothing after the stop', async () => {
    const view = page('<p id="p">one</p>')
    let shown = pixels(4, 4)
    const sent: unknown[] = []
    const take = vi.fn(async () => shown)
    const watch = watchFrames({ view: () => view, take, deliver: (_pixels, dirty) => { sent.push(dirty) }, rate: () => 1000, report: (error) => { throw error } })
    await vi.waitFor(() => { expect(sent).toHaveLength(1) })
    shown = pixels(4, 4, [[2, 1]])
    ;(document.getElementById('p') as HTMLElement).textContent = 'two'
    await vi.waitFor(() => { expect(sent).toEqual([{ x: 0, y: 0, width: 4, height: 4 }, { x: 2, y: 1, width: 1, height: 1 }]) })
    watch.stop()
    const before = take.mock.calls.length
    ;(document.getElementById('p') as HTMLElement).textContent = 'three'
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(take.mock.calls.length).toBe(before)
  })
})

describe('watchFrames of a page with no window here', () => {
  it('takes a picture again and again, and sends what changed; of a page that is not there it takes none', async () => {
    let [apart, shown] = [false, { width: 2, height: 1, data: new Uint8Array(8) }]
    const sent: unknown[] = []
    const take = vi.fn(async () => shown)
    const watch = watchFrames({ view: () => undefined, apart: () => apart, take, deliver: (_pixels, dirty) => { sent.push(dirty) }, rate: () => 1000, report: (error) => { throw error } })
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(take).not.toHaveBeenCalled()
    apart = true
    await vi.waitFor(() => { expect(sent).toHaveLength(1) }, { timeout: 5000 })
    shown = { width: 2, height: 1, data: new Uint8Array([0, 0, 0, 0, 9, 9, 9, 9]) }
    await vi.waitFor(() => { expect(sent).toEqual([{ x: 0, y: 0, width: 2, height: 1 }, { x: 1, y: 0, width: 1, height: 1 }]) }, { timeout: 5000 })
    watch.stop()
  })
})

describe('the members', () => {
  const contents = (options?: { offscreen?: unknown }): any => {
    class Contents {
      heard = 0
      isDestroyed (): boolean { return false }
      emit (): boolean { return true }
      listenerCount (): number { return this.heard }
    }
    addContentsPictures(Contents.prototype as never, () => ({ realmOf: () => ({}), readerOf: () => async () => null, electron: () => ({}), global: {}, bytes: (data) => data, report: () => {} }))
    const made = new Contents()
    keepPictureOptions(made, options)
    return made
  }

  it('refuses the arguments Electron refuses, and a page it cannot read', async () => {
    expect(() => contents().beginFrameSubscription(1)).toThrow('Error processing argument at index 0, conversion failure from 1')
    expect(() => contents().beginFrameSubscription('x', () => {})).toThrow('index 0')
    expect(() => contents().beginFrameSubscription(true, 1)).toThrow('index 1')
    await expect(contents().capturePage()).rejects.toThrow('Current display surface not available for capture')
  })

  it('an offscreen page paints from the start, at the rate it is given; no other page does', () => {
    const plain = contents()
    plain.startPainting()
    plain.setFrameRate(10)
    expect([plain.isOffscreen(), plain.isPainting(), plain.getFrameRate()]).toEqual([false, false, 0])
    const off = contents({ offscreen: true })
    expect([off.isOffscreen(), off.isPainting(), off.getFrameRate()]).toEqual([true, true, 60])
    off.setFrameRate(1000)
    off.stopPainting()
    off[PAINT_HEARD]()
    expect([off.isPainting(), off.getFrameRate()]).toEqual([false, 240])
  })

  it('keeps the options of a window its pictures depend on, and reads a colour with its alpha first', () => {
    const made = {}
    keepPictureOptions(made, { offscreen: { deviceScaleFactor: 2 } }, true)
    expect(pictureOptionsOf(made)).toEqual({ transparent: true, offscreen: { scale: 2 } })
    expect([cssColor('#80112233'), cssColor('#8123'), cssColor('#abc'), cssColor('red')]).toEqual(['#11223380', '#1238', '#abc', 'red'])
  })
})
