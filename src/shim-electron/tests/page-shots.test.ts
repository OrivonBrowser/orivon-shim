// @vitest-environment happy-dom
// The arguments and print style of `print`, device emulation, `startDrag` during a `dragstart`, and the picture under a
// point. The errors and the emulated values are what Electron 44 answers for the same calls.

import { describe, expect, it, vi } from 'vitest'
import { emulate, emulatedQuery } from '../device-emulation.js'
import { pictureAt } from '../picture-at.js'
import { printPage, printStyle, readPrintArguments } from '../print-page.js'
import { draggingNow, startDrag, watchDrags } from '../start-drag.js'

describe('print', () => {
  it('refuses the arguments Electron refuses', () => {
    expect(() => readPrintArguments('x', undefined)).toThrow('webContents.print(): Invalid print settings specified.')
    expect(() => readPrintArguments({}, 'x')).toThrow('webContents.print(): Invalid optional callback provided.')
    expect(() => readPrintArguments({ pageSize: 'Huge' }, undefined)).toThrow('Unsupported pageSize: Huge')
    expect(() => readPrintArguments({ pageSize: { width: 10, height: 10 } }, undefined)).toThrow('minimum 352 microns')
  })

  it('says paper, orientation, margins, header and colour in CSS', () => {
    expect(printStyle({ pageSize: 'A5', landscape: true, margins: { marginType: 'none' } })).toBe('@page { size: 210mm 148mm; margin: 0; }')
    expect(printStyle({ pageSize: { width: 100000, height: 150000 }, header: 'H "q"', color: false, scaleFactor: 50 }))
      .toBe('@page { size: 100mm 150mm; @top-center { content: "H \\"q\\""; } }\n@media print { :root { zoom: 0.5 !important; filter: grayscale(1) !important; } }')
    expect(printStyle({})).toBe('')
  })

  it('answers failure for a range that runs backwards, and success as the dialog closes', () => {
    const answers: unknown[] = []
    printPage({ print: () => {} }, { pageRanges: [{ from: 2, to: 1 }] }, (...a) => { answers.push(a) })
    const listeners: Record<string, () => void> = {}
    const page = { addEventListener: (type: string, listener: () => void) => { listeners[type] = listener }, print: () => { listeners['beforeprint']?.() } }
    printPage(page, {}, (...a) => { answers.push(a) })
    expect(answers).toEqual([[false, 'Invalid printer settings']])
    listeners['afterprint']?.()
    expect(answers[1]).toEqual([true, ''])
  })
})

describe('device emulation', () => {
  const params = { screenPosition: 'mobile' as const, screenSize: { width: 390, height: 844 }, viewSize: { width: 390, height: 600 }, deviceScaleFactor: 3, viewPosition: { x: 10, y: 20 } }

  it('answers what Electron reads for a mobile device, and takes it off again', () => {
    const document = window.document.implementation.createHTMLDocument()
    const screen = { width: 1280, height: 1024 }
    const page: any = { document, screen, devicePixelRatio: 1, matchMedia: (query: string) => ({ query }) }
    const off = emulate(page, params)
    // A phone lays a page with no viewport out 980 wide.
    expect([page.innerWidth, page.innerHeight, screen.width, page.devicePixelRatio, page.screenX]).toEqual([980, 1508, 390, 3, 10])
    off()
    expect([page.innerWidth, screen.width, page.devicePixelRatio, page.matchMedia('x').query]).toEqual([undefined, 1280, 1, 'x'])
  })

  it('answers device features of a query for the emulated device', () => {
    const device = { width: 390, height: 844, ratio: 3 }
    expect(emulatedQuery('(device-width: 390px)', device)).toBe('(min-width: 0px)')
    expect(emulatedQuery('(min-resolution: 3dppx)', device)).toBe('(min-width: 0px)')
    expect(emulatedQuery('(max-device-width: 320px)', device)).toBe('(max-width: -1px)')
    expect(emulatedQuery('(min-width: 3px)', device)).toBe('(min-width: 3px)')
  })
})

describe('startDrag', () => {
  const deps = { readFile: () => new TextEncoder().encode('hi'), imageAt: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toDataURL: () => '', toBitmap: () => new Uint8Array(0) }) }

  /** The names the files of a drop answer, for a drag that carries the marker `data` holds. */
  function dropped (data: Record<string, string>): string[] {
    const event = new window.Event('drop', { bubbles: true })
    const transfer = { types: Object.keys(data), files: [] as File[] }
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    window.document.body.dispatchEvent(event)
    return Array.from(transfer.files, (file) => file.name)
  }

  function dragged (listener: () => void): { data: Record<string, string>, prevented: boolean } {
    const page = window as unknown as Window
    watchDrags(page)
    const data: Record<string, string> = {}
    const event = new window.Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { clearData: () => {}, setData: (type: string, value: string) => { data[type] = value }, setDragImage: () => {}, types: [] } })
    const target = window.document.createElement('div')
    window.document.body.appendChild(target)
    target.addEventListener('dragstart', (e) => { e.preventDefault(); listener() })
    const passed = target.dispatchEvent(event)
    target.remove()
    return { data, prevented: !passed }
  }

  it('fills the drag of the dragstart it is called in, and cancels nothing', () => {
    const got = dragged(() => {
      expect(draggingNow()).toBe(true)
      startDrag({ file: '/a/notes.md', icon: deps.imageAt() }, deps)
    })
    expect(got.prevented).toBe(false)
    expect(dropped(got.data)).toEqual(['notes.md'])
    expect(dropped({ 'text/plain': 'x' })).toEqual([])
    expect(got.data['DownloadURL']).toMatch(/^application\/octet-stream:notes\.md:blob:/)
  })

  it('lets preventDefault cancel the drag where nothing was started', () => {
    expect(dragged(() => {}).prevented).toBe(true)
  })

  it('refuses the arguments Electron refuses', () => {
    expect(() => startDrag(undefined as never, deps)).toThrow('conversion failure from undefined')
    expect(() => startDrag({ file: '/a' }, deps)).toThrow("'icon' parameter is required")
    expect(() => startDrag({ file: '/a', icon: '/nope.png' }, deps)).toThrow("Failed to load image from path '/nope.png'")
    expect(() => startDrag({ icon: deps.imageAt() }, deps)).toThrow("Must specify either 'file' or 'files' option")
  })

  it('only warns outside a dragstart', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    startDrag({ file: '/a', icon: deps.imageAt() }, deps)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('pictureAt', () => {
  it('reads a picture of another origin through the reader when the canvas cannot', async () => {
    const image = window.document.createElement('img')
    image.src = 'http://other.example/a.png'
    const document: any = { elementFromPoint: () => image, createElement: (name: string) => window.document.createElement(name), baseURI: 'http://a.example/', defaultView: window }
    const asked: string[] = []
    const got = await pictureAt(document, 1, 1, 'image', async (url) => { asked.push(url); return null })
    expect(got).toBeNull()
    expect(asked).toEqual(['http://other.example/a.png'])
  })

  it('answers nothing where there is no element', async () => {
    expect(await pictureAt({ elementFromPoint: () => null } as never, 1, 1, 'image', async () => null)).toBeNull()
  })
})
