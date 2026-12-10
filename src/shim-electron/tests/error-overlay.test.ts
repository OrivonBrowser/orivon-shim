// What a held page shows: an error as text, the errors of one start under one heading, the one line of a notice, the
// window's background colour, and nothing of any of it once it is cleared.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { STOPPED, clearDrawing, cssColor, describeError, drawBackground, drawError, drawNotice } from '../error-overlay.js'
import { openPage, type HeldPage } from './support/held-page.js'

const pages: HeldPage[] = []

/** The document of `html`, or one the parser has not yet given a body, as the boot finds it. */
async function documentOf (html?: string): Promise<Document> {
  const page = await openPage({ html: html ?? '<!doctype html><html><head><title>t</title></head></html>' })
  pages.push(page)
  if (html === undefined) page.document.body.remove()
  return page.document
}

function overlay (document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-orivon-electron-overlay]')
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const opened of pages.splice(0)) await opened.close()
})

describe('an error as text', () => {
  it('is its name and message, then its stack', () => {
    expect(describeError({ name: 'TypeError', message: 'no such table', stack: 'TypeError: no such table\n    at open (main.js:3:9)' }))
      .toBe('TypeError: no such table\n    at open (main.js:3:9)')
    // A stack that does not repeat the message, as some engines write it, follows the title.
    expect(describeError({ name: 'RangeError', message: 'too long', stack: 'open@main.js:3:9' })).toBe('RangeError: too long\nopen@main.js:3:9')
    expect(describeError({ name: 'RangeError', message: 'too long' })).toBe('RangeError: too long')
    expect(describeError({ name: 'RangeError', message: 'too long', stack: '' })).toBe('RangeError: too long')
  })

  it('reads the members and never the class, so an error of another realm or a plain object reads the same', () => {
    expect(describeError({ message: 'it has no name' })).toBe('Error: it has no name')
    expect(describeError({ name: '', message: 'its name is empty' })).toBe('Error: its name is empty')
    expect(describeError({ name: 7, message: 'its name is no text' })).toBe('Error: its name is no text')
    const real = new SyntaxError('unexpected end')
    expect(describeError(real)).toBe(real.stack)
  })

  it('writes a value that is no error as the value', () => {
    expect(describeError('a thrown string')).toBe('a thrown string')
    expect(describeError(404)).toBe('404')
    expect(describeError(undefined)).toBe('undefined')
    expect(describeError(null)).toBe('null')
    expect(describeError({ code: 'ENOENT' })).toBe('[object Object]')
    expect(describeError({ stack: 'only a stack' })).toBe('only a stack')
  })
})

describe('the error overlay', () => {
  it('covers a page that has no body yet, with one block for each error under one heading', async () => {
    const document = await documentOf()
    expect(document.body).toBeNull()
    drawError(document, { name: 'TypeError', message: 'first' })
    drawError(document, 'second')

    const drawn = document.querySelectorAll('[data-orivon-electron-overlay]')
    expect(drawn).toHaveLength(1)
    const cover = drawn[0] as HTMLElement
    expect(cover.parentElement).toBe(document.documentElement)
    expect(cover.getAttribute('data-orivon-electron-overlay')).toBe('error')
    expect(cover.getAttribute('role')).toBe('alert')
    expect(Array.from(cover.children, (child) => `${child.tagName.toLowerCase()}: ${child.textContent ?? ''}`))
      .toEqual([`p: ${STOPPED}`, 'pre: TypeError: first', 'pre: second'])
  })

  it('is above the page whatever the page styles, each element starting from no style of the page', async () => {
    const document = await documentOf()
    // The styles as they are written: the test DOM keeps no system colour of what it is given.
    const written = vi.spyOn(Object.getPrototypeOf(document.documentElement.style) as CSSStyleDeclaration, 'cssText', 'set')
    drawError(document, 'stopped')
    const styles = written.mock.calls.map(([style]) => style)
    expect(styles).toHaveLength(3)
    for (const style of styles) expect(style.startsWith('all: initial;')).toBe(true)
    for (const rule of ['position: fixed;', 'inset: 0;', 'z-index: 2147483647;', 'background: Canvas;', 'color: CanvasText;', 'overflow: auto;']) expect(styles[0]).toContain(rule)
    expect(overlay(document)?.style.position).toBe('fixed')
  })

  it('writes what an error says as text, never as markup', async () => {
    const document = await documentOf()
    const said = '<img src=x onerror="alert(1)"><script>window.ran = true</script>'
    drawError(document, { name: 'Error', message: said })
    drawNotice(document, said)
    const cover = overlay(document) as HTMLElement
    expect(cover.querySelector('img, script')).toBeNull()
    expect(cover.querySelector('pre')?.textContent).toBe(`Error: ${said}`)
  })
})

describe('a notice', () => {
  it('is one line, and a second one takes the place of the first', async () => {
    const document = await documentOf()
    drawNotice(document, 'Waiting.')
    drawNotice(document, 'Still waiting.')
    const drawn = document.querySelectorAll('[data-orivon-electron-overlay]')
    expect(drawn).toHaveLength(1)
    const cover = drawn[0] as HTMLElement
    expect(cover.getAttribute('data-orivon-electron-overlay')).toBe('notice')
    expect(cover.getAttribute('role')).toBe('status')
    expect(cover.children).toHaveLength(1)
    expect(cover.textContent).toBe('Still waiting.')
    expect(cover.style.cssText).toContain('justify-content: center')
  })

  it('does not take the place of an error, and an error takes the place of a notice', async () => {
    const document = await documentOf()
    drawError(document, 'the app stopped')
    drawNotice(document, 'Waiting.')
    expect(overlay(document)?.getAttribute('data-orivon-electron-overlay')).toBe('error')
    expect(overlay(document)?.textContent).not.toContain('Waiting.')

    const other = await documentOf()
    drawNotice(other, 'Waiting.')
    drawError(other, 'the app stopped')
    expect(other.querySelectorAll('[data-orivon-electron-overlay]')).toHaveLength(1)
    expect(overlay(other)?.getAttribute('data-orivon-electron-overlay')).toBe('error')
    expect(overlay(other)?.textContent).toBe(`${STOPPED}the app stopped`)
  })
})

describe("a window's background colour", () => {
  it.each([
    ['#fff', '#fff'],
    ['#FFFFFF', '#ffffff'],
    // Electron writes the alpha first, CSS last.
    ['#80112233', '#11223380'],
    ['#8123', '#1238'],
    ['  rgb(1, 2, 3)  ', 'rgb(1, 2, 3)'],
    ['rgba(1, 2, 3, 0.5)', 'rgba(1, 2, 3, 0.5)'],
    ['hsl(120 50% 50% / 0.5)', 'hsl(120 50% 50% / 0.5)'],
    ['HSLA(120, 50%, 50%, 1)', 'hsla(120, 50%, 50%, 1)'],
    ['RebeccaPurple', 'rebeccapurple']
  ])('%s is %s in CSS', (given, css) => {
    expect(cssColor(given)).toBe(css)
  })

  it.each([
    ['#12'], ['#12345'], ['#1234567'], ['#123456789'], ['#ggg'], [''], ['red; } html { display: none'], ['url(x)'],
    ['rgb(1, 2, 3); color: red'], ['rgb(1, 2, 3)}'], ['var(--x)'], ['red blue'], ['rgb(</style>)']
  ])('%s is no colour, and nothing is written for it', async (given) => {
    expect(cssColor(given)).toBeUndefined()
    const document = await documentOf()
    drawBackground(document, given)
    expect(document.querySelector('style')).toBeNull()
  })

  it('is one rule of no specificity in the head, which a later colour rewrites', async () => {
    const document = await documentOf()
    drawBackground(document, '#80112233')
    drawBackground(document, 'black')
    const sheets = document.querySelectorAll('style[data-orivon-electron-background]')
    expect(sheets).toHaveLength(1)
    expect(sheets[0]?.parentElement).toBe(document.head)
    expect(sheets[0]?.textContent).toBe(':where(html) { background-color: black; }')
  })
})

describe('clearing', () => {
  it('removes the overlay and the background, and leaves the page as it was written', async () => {
    const document = await documentOf('<!doctype html><html><head><style>p { color: red; }</style></head><body><p>the page</p></body></html>')
    const written = document.documentElement.outerHTML
    drawBackground(document, 'white')
    drawError(document, 'stopped')
    expect(document.documentElement.outerHTML).not.toBe(written)
    clearDrawing(document)
    expect(document.documentElement.outerHTML).toBe(written)
    clearDrawing(document)
    expect(document.documentElement.outerHTML).toBe(written)
  })
})
