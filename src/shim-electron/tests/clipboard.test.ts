import { describe, expect, it, vi } from 'vitest'
import { Buffer } from 'node:buffer'
import { ClipboardItem } from '../clipboard-item.js'
import { createClipboard, type ClipboardDeps } from '../clipboard.js'
import { textContents, type Mirror } from '../clipboard-mirror.js'
import { createNativeImage } from '../native-image.js'

const images = createNativeImage({ readFile: () => undefined })

/** A page as much as the clipboard sees of one: `execCommand('copy')` fires `copy` on the document, as Chromium's does. */
function page (options: { gesture?: boolean, write?: (items: unknown) => Promise<void>, writeText?: (text: string) => Promise<void> } = {}) {
  const view = new EventTarget()
  const state = { gesture: options.gesture ?? true, selection: '', system: {} as Record<string, string> }
  const document = Object.assign(new EventTarget(), {
    defaultView: view,
    activeElement: null as unknown,
    getSelection: () => ({ toString: () => state.selection }),
    execCommand: (command: string): boolean => {
      if (command !== 'copy' || !state.gesture) return false
      const data: Record<string, string> = {}
      const event = Object.assign(new Event('copy', { cancelable: true }), { clipboardData: { setData: (type: string, value: string) => { data[type] = value } } })
      document.dispatchEvent(event)
      if (event.defaultPrevented) state.system = data
      return true
    }
  })
  const written: Array<Record<string, Blob>> = []
  class BrowserItem {
    constructor (readonly items: Record<string, Blob>) {}
  }
  const write = vi.fn(options.write ?? (async (items: unknown) => { written.push((items as BrowserItem[])[0]!.items) }))
  const writeText = vi.fn(options.writeText ?? (async () => { throw new DOMException('no gesture', 'NotAllowedError') }))
  const warn = vi.fn()
  const of = (electron: number): any => createClipboard({ document, navigator: { clipboard: { write, writeText } } as ClipboardDeps['navigator'], BrowserItem, images, electron, warn })
  return { document, view, state, written, write, writeText, warn, of }
}

function transfer (items: Record<string, string>, files: Array<{ type: string, bytes: number[] }> = []) {
  return {
    types: [...Object.keys(items), ...(files.length > 0 ? ['Files'] : [])],
    getData: (type: string) => items[type] ?? '',
    files: files.map(({ type, bytes }) => ({ type, arrayBuffer: async () => new Uint8Array(bytes).buffer }))
  }
}

const fire = (target: EventTarget, type: string, clipboardData: unknown): Event => {
  const event = Object.assign(new Event(type, { cancelable: true }), { clipboardData })
  target.dispatchEvent(event)
  return event
}

const PNG = images.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 }).toPNG()

describe('the clipboard of Electron 44', () => {
  it('writes through the page\'s own copy and reads back what it wrote', async () => {
    const { of, state } = page()
    const clipboard = of(44)
    await clipboard.writeText('magnet:?xt=urn:btih:abc')
    expect(state.system).toEqual({ 'text/plain': 'magnet:?xt=urn:btih:abc' })
    await expect(clipboard.readText()).resolves.toBe('magnet:?xt=urn:btih:abc')
    await expect(clipboard.has('text/plain')).resolves.toBe(true)
    await expect(clipboard.has('text/html')).resolves.toBe(false)
    expect((await clipboard.read())[0].types).toEqual(['text/plain'])
  })

  it('writes an image and a custom type through the async clipboard, the text at once', async () => {
    const { of, state, written } = page()
    const clipboard = of(44)
    const done = clipboard.write([new ClipboardItem({ 'text/plain': 'two', 'text/html': '<b>two</b>', 'image/png': new Blob([PNG as BlobPart], { type: 'image/png' }), 'application/x-raw': 'left out' })])
    await done
    expect(state.system).toEqual({ 'text/plain': 'two', 'text/html': '<b>two</b>' })
    expect(Object.keys(written[0]!)).toEqual(['text/plain', 'text/html', 'image/png'])
    const [item] = await clipboard.read()
    expect(item.types).toEqual(['text/plain', 'text/html', 'image/png'])
    expect(await (await item.getType('image/png')).arrayBuffer()).toEqual(new Uint8Array(PNG).buffer)
    expect(clipboard.readImage().getSize()).toEqual({ width: 2, height: 2 })
  })

  it('keeps a write with no click behind it, and makes it at the next click', async () => {
    const { of, state, document, warn } = page({ gesture: false })
    const clipboard = of(44)
    await clipboard.writeText('later')
    expect(state.system).toEqual({})
    expect(warn).toHaveBeenCalled()
    await expect(clipboard.readText()).resolves.toBe('later')
    state.gesture = true
    document.dispatchEvent(new Event('pointerdown'))
    expect(state.system).toEqual({ 'text/plain': 'later' })
  })

  it('answers a write at once where the browser holds its own call, and names its calls', async () => {
    const { of } = page({ gesture: false, writeText: async () => await new Promise<void>(() => {}) })
    const clipboard = of(44)
    await expect(clipboard.writeText('x')).resolves.toBeUndefined()
    expect([clipboard.readText.name, clipboard.selection.writeText.name]).toEqual(['readText', 'writeText'])
  })

  it('forgets the waiting write when something is copied, or the page loses the focus, first', async () => {
    for (const lose of [(p: ReturnType<typeof page>) => { p.state.selection = 'mine'; fire(p.document, 'copy', null) }, (p: ReturnType<typeof page>) => { p.view.dispatchEvent(new Event('blur')) }]) {
      const p = page({ gesture: false })
      await p.of(44).writeText('stale')
      lose(p)
      p.state.gesture = true
      p.document.dispatchEvent(new Event('keydown'))
      expect(p.state.system).toEqual({})
    }
  })

  it('holds the text of a paste, and the files of one once they are read', async () => {
    const { of, document } = page()
    const clipboard = of(44)
    let during: Promise<string> | undefined
    document.addEventListener('paste', (event) => { event.stopImmediatePropagation(); during = clipboard.readText() })
    fire(document, 'paste', transfer({ 'text/plain': 'pasted', 'text/html': '<i>pasted</i>' }, [{ type: 'image/png', bytes: [...PNG] }]))
    await expect(during).resolves.toBe('pasted')
    await expect(clipboard.readText()).resolves.toBe('pasted')
    expect((await clipboard.read())[0].types).toEqual(['text/plain', 'text/html', 'image/png'])
    expect(clipboard.readImage().isEmpty()).toBe(false)
  })

  it('holds what the page copies: the selection, or what its listener put on the event', async () => {
    const { of, document, view, state } = page()
    const clipboard = of(44)
    state.selection = 'selected'
    fire(document, 'copy', null)
    await expect(clipboard.readText()).resolves.toBe('selected')
    document.activeElement = { value: 'abcdef', selectionStart: 1, selectionEnd: 3 }
    fire(document, 'cut', null)
    await expect(clipboard.readText()).resolves.toBe('bc')
    const event = Object.assign(new Event('copy', { cancelable: true }), { clipboardData: transfer({ 'text/plain': 'own' }) })
    event.preventDefault()
    view.dispatchEvent(event)
    await expect(clipboard.readText()).resolves.toBe('own')
  })

  it('has a selection clipboard of its own, which follows the selection', async () => {
    const { of, document, state } = page()
    const clipboard = of(44)
    state.selection = 'marked'
    document.dispatchEvent(new Event('selectionchange'))
    await expect(clipboard.selection.readText()).resolves.toBe('marked')
    await clipboard.selection.writeText('put')
    await expect(clipboard.selection.readText()).resolves.toBe('put')
    await expect(clipboard.readText()).resolves.toBe('')
    expect(state.system).toEqual({})
  })
})

describe('the clipboard before Electron 44', () => {
  it('answers at once, in text, HTML, RTF, images and buffers', () => {
    const { of, state, written } = page()
    const clipboard = of(43)
    expect(clipboard.writeText('one')).toBeUndefined()
    expect(clipboard.readText()).toBe('one')
    clipboard.writeHTML('<b>h</b>')
    expect(clipboard.readHTML()).toBe('<b>h</b>')
    expect(state.system).toEqual({ 'text/html': '<b>h</b>' })
    clipboard.writeRTF('{\\rtf1}')
    expect(clipboard.readRTF()).toBe('{\\rtf1}')
    clipboard.writeImage(images.createFromBuffer(PNG))
    expect(clipboard.availableFormats()).toEqual(['image/png'])
    expect(clipboard.readImage().getSize()).toEqual({ width: 2, height: 2 })
    expect(Object.keys(written[0]!)).toEqual(['image/png'])
    clipboard.writeBuffer('public/thing', Buffer.from('bytes'))
    expect(clipboard.readBuffer('public/thing').toString()).toBe('bytes')
    expect(clipboard.has('public/thing')).toBe(true)
    clipboard.write({ text: 't', html: '<p>t</p>' })
    expect([clipboard.read('text/plain'), clipboard.read('text/html')]).toEqual(['t', '<p>t</p>'])
    clipboard.clear()
    expect([clipboard.readText(), clipboard.availableFormats()]).toEqual(['', []])
    expect(clipboard.readImage().isEmpty()).toBe(true)
  })

  it('takes the selection clipboard as the last argument', () => {
    const clipboard = page().of(43)
    clipboard.writeText('there', 'selection')
    expect(clipboard.readText('selection')).toBe('there')
    expect(clipboard.readText()).toBe('')
  })

  it('reports a page with nothing to copy with on the console and never throws', () => {
    const warn = vi.fn()
    const clipboard = createClipboard({ document: new EventTarget() as ClipboardDeps['document'], navigator: {}, images, electron: 43, warn })
    expect(() => clipboard.writeText('x')).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('has no `writeBookmark`, as Electron 44 has none', () => {
    expect(page().of(43).writeBookmark).toBeUndefined()
  })
})

describe('what the app\'s pages copy', () => {
  it('reads the text a page\'s navigator.clipboard wrote, once the browser took it, and not one it refused', async () => {
    let refuse = false
    const { of, document } = page()
    const clipboard = { writeText: async (_text: string) => { if (refuse) throw new Error('no') } }
    const made = of(44)
    const other = page()
    let mirror: Mirror | undefined
    const own = createClipboard({ document: other.document, navigator: {}, images, electron: 44, warn: vi.fn() }, (each) => { mirror = each })
    mirror!.follow({ document, navigator: { clipboard } })
    await clipboard.writeText('from the page')
    await expect(own.readText()).resolves.toBe('from the page')
    refuse = true
    await expect(clipboard.writeText('refused')).rejects.toThrow('no')
    await expect(own.readText()).resolves.toBe('from the page')
    expect(made).toBeDefined()
  })

  it('hears a copy and a cut of a followed page, after listeners the page added to its window', async () => {
    const first = page()
    const later = page()
    let mirror: Mirror | undefined
    const clipboard = createClipboard({ document: first.document, navigator: {}, images, electron: 44, warn: vi.fn() }, (each) => { mirror = each })
    mirror!.follow({ document: later.document })
    mirror!.follow({ document: later.document })
    later.state.selection = 'marked'
    fire(later.document, 'copy', transfer({}))
    await expect(clipboard.readText()).resolves.toBe('marked')
    const data = transfer({ 'text/plain': 'the page\'s own', 'text/html': '<i>own</i>' })
    later.view.addEventListener('cut', (event) => { event.preventDefault() })
    // The browser carries the event on to the window.
    later.document.addEventListener('cut', () => { queueMicrotask(() => {}) })
    const event = Object.assign(new Event('cut', { cancelable: true }), { clipboardData: data })
    later.document.dispatchEvent(event)
    later.view.dispatchEvent(event)
    await expect(clipboard.readText()).resolves.toBe('the page\'s own')
    expect(clipboard.readHTML()).toBe('<i>own</i>')
    mirror!.copied(textContents('from a page apart'))
    await expect(clipboard.readText()).resolves.toBe('from a page apart')
  })

  it('does not hear the shim\'s own write through navigator.clipboard', async () => {
    const { of, writeText, warn } = page({ gesture: false, writeText: async () => {} })
    const clipboard = of(44)
    await clipboard.writeText('mine')
    expect(writeText).toHaveBeenCalledWith('mine')
    await expect(clipboard.readText()).resolves.toBe('mine')
    expect(warn).not.toHaveBeenCalled()
  })
})
