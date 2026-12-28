// The parts of `printToPDF` that need no browser: its options, its pages, where the document is cut, and the file.

import { describe, expect, it } from 'vitest'
import { cutPages, type Column } from '../print-breaks.js'
import { onPaper, readRule } from '../print-paper.js'
import { printStyle } from '../print-page.js'
import { pagesOf, readPdfOptions, targetOf } from '../print-pdf.js'
import { pictureObject, writePdf } from '../pdf-writer.js'

describe('a header or a footer of a printed page', () => {
  it('stays one CSS string whatever characters it holds', () => {
    const style = printStyle({ header: 'a\rb\fc\nd\te\u0000f "g" \\h', footer: 'plain' })
    expect(style).toContain('@top-center { content: "a\\d b\\c c\\a d\\9 e\\0 f \\"g\\" \\\\h"; }')
    expect(style).toContain('@bottom-center { content: "plain"; }')
  })
})

describe('a link inside the page', () => {
  const targets = new Map([['50%', 1], ['a b', 2], ['x%20y', 3]])

  it('leads to the element its fragment names, as written or decoded, and nowhere where neither does', () => {
    expect(['#50%', '#a%20b', '#x%20y', '#100%', '#caf%E9', '#none'].map((href) => targetOf(targets, href))).toEqual([1, 2, 3, undefined, undefined, undefined])
  })
})

describe('readPdfOptions', () => {
  it('has the defaults of Electron, in inches', () => {
    expect(readPdfOptions({})).toEqual({
      width: 8.5, height: 11, landscape: false, backgrounds: false, scale: 1, ranges: '', cssSize: false, outline: false, header: undefined,
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
    })
  })

  it('reads a paper by name in any case, or by its size, and keeps the sides a margin does not name', () => {
    expect(readPdfOptions({ pageSize: 'a4' })).toMatchObject({ width: 8.27, height: 11.7 })
    expect(readPdfOptions({ pageSize: { width: 4, height: 6 }, margins: { top: 0 } })).toMatchObject({ width: 4, height: 6, margins: { top: 0, bottom: 0.4 } })
    expect(readPdfOptions({ displayHeaderFooter: true, footerTemplate: '<b>x</b>' }).header).toEqual({ top: '', bottom: '<b>x</b>' })
  })

  it('refuses what Electron refuses, with its words', () => {
    expect(() => readPdfOptions({ landscape: 'yes' })).toThrow('landscape must be a boolean')
    expect(() => readPdfOptions({ pageSize: 'Napkin' })).toThrow('Invalid pageSize Napkin')
    expect(() => readPdfOptions({ pageSize: {} })).toThrow('width and height properties are required for pageSize')
    expect(() => readPdfOptions({ margins: { top: 12 } })).toThrow('margins must be less than or equal to pageSize')
    expect(() => readPdfOptions({ scale: 3 })).toThrow(/scale/)
  })
})

describe('pagesOf', () => {
  it('answers the pages of the ranges, once each and in order', () => {
    expect(pagesOf('', 3)).toEqual([0, 1, 2])
    expect(pagesOf('4-, 1-2, 2', 5)).toEqual([0, 1, 3, 4])
    expect(pagesOf('-2, 9', 5)).toEqual([0, 1])
  })

  it('refuses ranges that are none, or that hold no page', () => {
    for (const ranges of ['a', '3-1', '0', '7-9']) expect(() => pagesOf(ranges, 5), ranges).toThrow(/^Page range/)
  })
})

describe('readRule', () => {
  it('keeps of what a page says of its paper only lengths a sheet has', () => {
    expect(readRule({ size: [8.5, 11], margins: { top: 1, left: 0 }, base: 'https://a.test/' })).toEqual({ size: [8.5, 11], margins: { top: 1, left: 0 }, base: 'https://a.test/' })
    expect(readRule({ size: 'landscape', margins: {} })).toEqual({ size: 'landscape', margins: {}, base: 'about:blank' })
    for (const size of [[1e9, 1], [0, 1], [NaN, 1], ['8', '11'], 'huge', {}]) expect(readRule({ size, margins: { top: 1e9, left: -1, right: '1' }, base: 1 })).toEqual({ size: undefined, margins: {}, base: 'about:blank' })
    for (const nothing of [undefined, null, 'x', 1]) expect(readRule(nothing)).toEqual({ size: undefined, margins: {}, base: 'about:blank' })
  })
})

describe('onPaper', () => {
  const asked: string[] = []
  const frame = { matchMedia: (query: string) => { asked.push(query); return { matches: true } } }

  it('is a print medium, and asks the rest of the paper', () => {
    expect([onPaper('screen', frame), onPaper('not screen', frame), onPaper('', frame)]).toEqual([false, true, true])
    expect(asked).toEqual([])
    expect(onPaper('screen and (min-width: 1px), print and (min-width: 5cm)', frame)).toBe(true)
    expect(asked).toEqual(['all and (min-width: 5cm)'])
  })
})

describe('cutPages', () => {
  const column = (given: Partial<Column>): Column => ({ total: 250, whole: [], forced: [], tables: [], gaps: [], ...given })
  const spans = (given: Partial<Column>): number[][] => cutPages(column(given), 100).map(({ top, bottom }) => [top, bottom])

  it('fills each page, and leaves whole what is not to be cut', () => {
    expect(spans({})).toEqual([[0, 100], [100, 200], [200, 250]])
    expect(spans({ whole: [{ top: 90, bottom: 110 }, { top: 70, bottom: 90 }] })).toEqual([[0, 90], [90, 190], [190, 250]])
    // Moving above one line brings the cut into the box that opens before it.
    expect(spans({ whole: [{ top: 90, bottom: 110 }, { top: 80, bottom: 95 }] })).toEqual([[0, 80], [80, 180], [180, 250]])
  })

  it('cuts what is longer than a page, and ends', () => {
    expect(spans({ whole: [{ top: 10, bottom: 230 }] })).toEqual([[0, 100], [100, 200], [200, 250]])
  })

  it('ends a page where a style asks for it', () => {
    expect(spans({ forced: [30, 30, 130] })).toEqual([[0, 30], [30, 130], [130, 230], [230, 250]])
  })

  it('leaves out the space between blocks a page would begin with, and keeps it after a break that was asked for', () => {
    expect(spans({ gaps: [{ top: 95, bottom: 115 }] })).toEqual([[0, 100], [115, 215], [215, 250]])
    expect(spans({ forced: [95], gaps: [{ top: 95, bottom: 115 }] })).toEqual([[0, 95], [95, 195], [195, 250]])
    // A line beside the space, as of a floating box, is not lost with it.
    expect(spans({ gaps: [{ top: 95, bottom: 115 }], whole: [{ top: 104, bottom: 112 }] })).toEqual([[0, 100], [100, 200], [200, 250]])
  })

  it('draws the head of a table again on each page the table goes on to', () => {
    const head = { top: 10, bottom: 20 }
    expect(cutPages(column({ tables: [{ head, bottom: 240 }] }), 100)).toEqual([
      { top: 0, bottom: 100, head: undefined }, { top: 100, bottom: 190, head }, { top: 190, bottom: 250, head }
    ])
  })
})

describe('writePdf', () => {
  /** A PNG of one grey pixel: only its header and its lines are read. */
  const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64'))
  const file = async (): Promise<Buffer> => Buffer.from(await writePdf({
    title: 'Résumé', creator: 'test', date: new Date(0), outline: [{ title: 'One', level: 1, page: 0, y: 700 }, { title: 'Under', level: 2, page: 1, y: 600 }],
    pages: [
      { width: 612, height: 792, pictures: [{ data: png, x: 0, y: 0, width: 612, height: 792 }], words: [{ text: 'café', x: 10, y: 700, width: 30, size: 12 }], links: [{ to: 'https://example.org/(a)', box: [0, 0, 10, 10] }] },
      { width: 612, height: 792, pictures: [], words: [], links: [{ to: { page: 0, y: 700 }, box: [0, 0, 10, 10] }] }
    ]
  }))

  it('lists every object at the byte it begins at', async () => {
    const text = (await file()).toString('latin1')
    const start = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1])
    expect(text.slice(start, start + 5)).toBe('xref\n')
    const places = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]))
    expect(places.length).toBeGreaterThan(10)
    places.forEach((at, index) => { expect(text.slice(at, at + 12), String(index)).toMatch(new RegExp(`^${String(index + 1)} 0 obj\\n`)) })
  })

  it('has its pages, links, bookmarks and title, and no text that shows', async () => {
    const text = (await file()).toString('latin1')
    expect(text).toContain('/Type /Pages /Count 2')
    expect(text).toContain('/URI (https://example.org/\\(a\\))')
    expect(text.match(/\/Dest \[/g)).toHaveLength(3)
    expect(text).toContain('/Title <FEFF005200E900730075006D00E9>')
    expect(text).toContain('/Subtype /Type3')
  })

  it('takes the lines of a PNG as they are, and refuses one with an alpha', () => {
    expect(pictureObject(png).head).toContain('/ColorSpace /DeviceGray')
    const clear = png.slice()
    clear[25] = 6
    expect(() => pictureObject(clear)).toThrow('no alpha')
  })
})
