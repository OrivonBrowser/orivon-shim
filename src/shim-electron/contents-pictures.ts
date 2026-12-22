// The members of a `webContents` that show what its page looks like: `capturePage`, the frame subscription, the
// painting of an offscreen window, and `printToPDF`. All take the picture `page-picture.ts` draws. As in Electron, the image has
// one representation, whose size is the picture's in pixels of the display.

import { pictureOptionsOf } from './contents-picture-options.js'
import { partOf, watchFrames, type FrameWatch } from './frame-subscription.js'
import type { Pixels } from './image-codecs.js'
import type { PageView } from './page-picture-copy.js'
import { picturePage, type Area } from './page-picture.js'
import type { ReadAddress } from './page-read.js'
import { sourceOf, type PictureSource } from './picture-source.js'
import { printToPdf, readPdfOptions } from './print-pdf.js'

type FrameCallback = (image: unknown, dirty: Area) => void

interface Contents {
  isDestroyed (): boolean
  emit (name: string, ...args: unknown[]): boolean
  listenerCount (name: string): number
}

export interface PictureMemberDeps {
  readonly realmOf: (contents: unknown) => object | undefined
  readonly readerOf: (contents: any) => ReadAddress
  /** The realm's `electron` module. */
  readonly electron: () => object
  /** The tab's realm, whose document lays a page out for paper. */
  readonly global: { readonly document?: unknown }
  readonly bytes: (data: Uint8Array) => unknown
  readonly report: (error: unknown) => void
}

/** Called on a `webContents` as a listener comes or goes (`web-contents.ts`). */
export const PAINT_HEARD = Symbol.for('orivon.electron.paintHeard')
/** Makes a PDF of the page, or of a frame of it (`web-frame-main.ts`). */
export const PRINT_PDF = Symbol.for('orivon.electron.printPdf')

/** The fastest a subscription goes, as Electron's. */
const SUBSCRIPTION_RATE = 30
const PAINT_RATE = 60

/** A colour as Electron takes it, with the alpha first, as CSS does, with the alpha last. */
export const cssColor = (color: string): string => {
  const [, short, long] = /^#(?:([0-9a-f]{4})|([0-9a-f]{8}))$/i.exec(color) ?? []
  if (short !== undefined) return `#${short.slice(1)}${short.slice(0, 1)}`
  return long === undefined ? color : `#${long.slice(2)}${long.slice(0, 2)}`
}

const wrong = (index: number, value: unknown): TypeError => new TypeError(`Error processing argument at index ${String(index)}, conversion failure from ${String(value)}`)

interface Painting { painting: boolean, rate: number, watch: FrameWatch | undefined }

export function addContentsPictures (prototype: Record<PropertyKey, any>, current: () => PictureMemberDeps): void {
  const subscriptions = new WeakMap<object, FrameWatch>()
  const paintings = new WeakMap<object, Painting>()

  const prints = new WeakMap<object, Promise<unknown>>()

  const drawn = (view: PageView | undefined): PageView | undefined => typeof view?.document?.createElement === 'function' && (view.document.documentElement ?? null) !== null ? view : undefined
  const viewOf = (contents: Contents): PageView | undefined => drawn(current().realmOf(contents) as PageView | undefined)
  const imageOf = (pixels: Pixels | null): unknown => {
    const { nativeImage } = current().electron() as { nativeImage: { createEmpty: () => unknown, createFromBitmap: (data: Uint8Array, options: { width: number, height: number }) => unknown } }
    return pixels === null ? nativeImage.createEmpty() : nativeImage.createFromBitmap(pixels.data, { width: pixels.width, height: pixels.height })
  }
  /** What shows through a page that paints no background: its window's colour. */
  const under = (contents: Contents): string | undefined => {
    if (pictureOptionsOf(contents).transparent) return 'transparent'
    const { BrowserWindow } = current().electron() as { BrowserWindow?: { fromWebContents?: (contents: unknown) => { getBackgroundColor?: () => string } | null } }
    const color = BrowserWindow?.fromWebContents?.(contents)?.getBackgroundColor?.()
    return color === undefined ? undefined : cssColor(color)
  }
  const pageOf = (contents: Contents, realm = current().realmOf(contents)): PictureSource | undefined => sourceOf(realm, current().readerOf(contents))
  const take = async (contents: Contents, area?: Partial<Area>): Promise<Pixels | null> => {
    const page = pageOf(contents)
    if (page === undefined) return null
    return await picturePage(page, area, under(contents), pictureOptionsOf(contents).offscreen?.scale)
  }
  /** A picture for a subscription, which outlives the document that went while it was taken. */
  const frameOf = async (contents: Contents): Promise<Pixels | null> => {
    const realm = current().realmOf(contents)
    try { return await take(contents) } catch (error) {
      if (current().realmOf(contents) === realm) throw error
      return null
    }
  }

  prototype['capturePage'] = async function (this: Contents, area?: Partial<Area>, _options?: unknown): Promise<unknown> {
    if (this.isDestroyed()) throw new TypeError('Object has been destroyed')
    const given = typeof area === 'object' && area !== null ? area : undefined
    if (current().realmOf(this) !== undefined && pageOf(this) === undefined) throw new Error('Current display surface not available for capture')
    return imageOf(await take(this, given))
  }

  /** One at a time for a page and its frames, as Electron makes them. */
  prototype[PRINT_PDF] = async function (this: Contents, options: Record<string, unknown>, frame?: () => unknown): Promise<unknown> {
    if (this.isDestroyed()) throw new TypeError('Object has been destroyed')
    const settings = readPdfOptions(options)
    const made = (prints.get(this) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const page = frame === undefined ? pageOf(this) : pageOf(this, frame() as object | undefined)
      const host = current().global.document as Document | undefined
      if (page === undefined || host === undefined) throw new Error('Failed to print to PDF: the page has no document this app can read.')
      return current().bytes(await printToPdf({ page, host }, settings))
    })
    prints.set(this, made)
    return await made
  }
  prototype['printToPDF'] = async function (this: Contents & { [PRINT_PDF]: (options: unknown) => Promise<unknown> }, options: unknown): Promise<unknown> { return await this[PRINT_PDF](options) }

  prototype['beginFrameSubscription'] = function (this: Contents, ...args: unknown[]): void {
    const [first, second] = args
    if (args.length > 1 && typeof first !== 'boolean') throw wrong(0, first)
    const callback = args.length > 1 ? second : first
    if (typeof callback !== 'function') throw wrong(args.length > 1 ? 1 : 0, callback)
    subscriptions.get(this)?.stop()
    subscriptions.set(this, watchFrames({
      view: () => viewOf(this),
      apart: () => pageOf(this)?.apart === true,
      take: async () => await frameOf(this),
      rate: () => SUBSCRIPTION_RATE,
      report: current().report,
      deliver: (pixels, dirty) => { (callback as FrameCallback)(imageOf(first === true ? partOf(pixels, dirty) : pixels), dirty) }
    }))
  }
  prototype['endFrameSubscription'] = function (this: Contents): void {
    subscriptions.get(this)?.stop()
    subscriptions.delete(this)
  }

  const paintingOf = (contents: Contents): Painting | undefined => {
    if (pictureOptionsOf(contents).offscreen === undefined) return undefined
    let found = paintings.get(contents)
    if (found === undefined) paintings.set(contents, found = { painting: true, rate: PAINT_RATE, watch: undefined })
    return found
  }
  /** Draws an offscreen page while it paints and somebody listens. */
  const sync = (contents: Contents): void => {
    const state = paintingOf(contents)
    if (state === undefined) return
    const wanted = state.painting && !contents.isDestroyed() && contents.listenerCount('paint') > 0
    if (!wanted) { state.watch?.stop(); state.watch = undefined; return }
    state.watch ??= watchFrames({
      view: () => viewOf(contents),
      apart: () => pageOf(contents)?.apart === true,
      take: async () => await frameOf(contents),
      rate: () => state.rate,
      report: current().report,
      deliver: (pixels, dirty) => { contents.emit('paint', { preventDefault: () => {}, defaultPrevented: false }, dirty, imageOf(pixels)) }
    })
  }
  prototype[PAINT_HEARD] = function (this: Contents): void { sync(this) }
  prototype['isOffscreen'] = function (this: Contents): boolean { return pictureOptionsOf(this).offscreen !== undefined }
  prototype['isPainting'] = function (this: Contents): boolean { return paintingOf(this)?.painting === true }
  prototype['startPainting'] = function (this: Contents): void {
    const state = paintingOf(this)
    if (state === undefined) return
    state.painting = true
    sync(this)
  }
  prototype['stopPainting'] = function (this: Contents): void {
    const state = paintingOf(this)
    if (state === undefined) return
    state.painting = false
    sync(this)
  }
  prototype['getFrameRate'] = function (this: Contents): number { return paintingOf(this)?.rate ?? 0 }
  prototype['setFrameRate'] = function (this: Contents, rate: number): void {
    if (typeof rate !== 'number') throw wrong(0, rate)
    const state = paintingOf(this)
    if (state !== undefined) state.rate = Math.min(240, Math.max(1, Math.trunc(rate)))
  }
  prototype['invalidate'] = function (this: Contents): void { paintings.get(this)?.watch?.refresh() }
}
