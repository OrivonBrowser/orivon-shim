// A picture of what a page shows: what `webContents.capturePage` answers, and the frames of a subscription. The copy of
// the document (`page-picture-copy.ts`) is an SVG image, which a canvas of the page's own draws and reads back.

import { fromRgba, type Pixels } from './image-codecs.js'
import { copyPage, svgAddress, type CopyOptions, type PageCopy, type PageView } from './page-picture-copy.js'
import type { ReadAddress } from './page-read.js'

export interface Area { readonly x: number, readonly y: number, readonly width: number, readonly height: number }

export interface PictureDeps {
  readonly view: PageView
  readonly read: ReadAddress
}

/** What a page's pictures and fonts may take in memory between two captures. */
const KEPT_BYTES = 64 * 1024 * 1024
/** How long a page that draws no frame, one behind another tab, is waited for. */
const FRAME_WAIT = 120

interface Kept { readonly data: Map<string, Promise<string | null>>, size: number, readonly sheets: Map<string, CSSRuleList | undefined> }
const kept = new WeakMap<object, Kept>()

const keptOf = (view: PageView): Kept => {
  let found = kept.get(view.document)
  if (found === undefined || found.size > KEPT_BYTES) kept.set(view.document, found = { data: new Map(), size: 0, sheets: new Map() })
  return found
}

function base64Of (bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

/** The type of a font or a picture whose answer names none. */
function typeOf (address: string, bytes: Uint8Array): string {
  const start = String.fromCharCode(...bytes.subarray(0, 4))
  if (start === '\x89PNG') return 'image/png'
  if (start.startsWith('GIF')) return 'image/gif'
  if (start.startsWith('\xff\xd8')) return 'image/jpeg'
  if (start === 'RIFF') return 'image/webp'
  if (start === 'wOF2') return 'font/woff2'
  return /\.svg(?:$|[?#])/i.test(address) || start.startsWith('<') ? 'image/svg+xml' : 'application/octet-stream'
}

/** Reads the sheets of other sites the page uses, whose rules it is not given. */
async function readSheets (view: PageView, read: ReadAddress, sheets: Map<string, CSSRuleList | undefined>): Promise<void> {
  const wanted: string[] = []
  const look = (sheet: CSSStyleSheet): void => {
    try {
      for (const rule of Array.from(sheet.cssRules)) if (rule.constructor.name === 'CSSImportRule' && (rule as CSSImportRule).styleSheet !== null) look((rule as CSSImportRule).styleSheet as CSSStyleSheet)
    } catch {
      if (sheet.href !== null && !sheets.has(sheet.href)) wanted.push(sheet.href)
    }
  }
  for (const sheet of Array.from(view.document.styleSheets)) look(sheet)
  await Promise.all(wanted.map(async (href) => {
    const got = await read(href)
    if (got === null) { sheets.set(href, undefined); return }
    const parsed = new view.CSSStyleSheet()
    parsed.replaceSync(new TextDecoder().decode(got.bytes))
    sheets.set(href, parsed.cssRules)
  }))
}

/** After the page's own frame callbacks have run, when a canvas of WebGL still holds what it drew. */
async function nextFrame (view: PageView): Promise<void> {
  await new Promise<void>((resolve) => {
    if (typeof view.requestAnimationFrame !== 'function' || view.document.visibilityState === 'hidden') { resolve(); return }
    const timer = setTimeout(resolve, FRAME_WAIT)
    view.requestAnimationFrame(() => { clearTimeout(timer); resolve() })
  })
}

/** The copy of the page of `view` as it stands, with `media` answering its media queries, laid out for `print` where that is given. */
export async function copyOfPage ({ view, read }: PictureDeps, media: (query: string) => boolean = (query) => query === '' || view.matchMedia(query).matches, print?: CopyOptions['print']): Promise<PageCopy> {
  const own = keptOf(view)
  await readSheets(view, read, own.sheets)
  await nextFrame(view)
  return copyPage({
    view,
    media,
    ...(print === undefined ? {} : { print }),
    foreign: (sheet) => own.sheets.get(sheet.href ?? ''),
    text: async (address) => {
      const got = await read(address)
      return got === null ? null : new TextDecoder().decode(got.bytes)
    },
    data: (address) => {
      let data = own.data.get(address)
      if (data === undefined) {
        own.data.set(address, data = read(address).then((got) => {
          if (got === null) return null
          own.size += got.bytes.length
          const type = got.type === '' || got.type === 'application/octet-stream' || got.type === 'text/plain' ? typeOf(address, got.bytes) : got.type
          return `data:${type};base64,${base64Of(got.bytes)}`
        }))
      }
      return data
    }
  })
}

/** Loads an SVG document as an image a canvas may draw and be read after. */
export async function loadSvg (document: Document, svg: string): Promise<HTMLImageElement> {
  const image = document.createElement('img')
  image.src = svgAddress(svg)
  try {
    await image.decode()
  } catch {
    throw new Error("The page could not be drawn: its Content-Security-Policy must let an image be loaded from 'data:' (img-src).")
  }
  return image
}

/** Draws `area` of a copy at `scale` pixels a point, over `under`. */
export async function drawCopy (view: PageView, copy: PageCopy, area: Area, scale: number, under: string): Promise<HTMLCanvasElement> {
  const image = await loadSvg(view.document, await copy.svg)
  const canvas = view.document.createElement('canvas')
  canvas.width = Math.ceil(area.width * scale)
  canvas.height = Math.ceil(area.height * scale)
  // Text on an opaque canvas is smoothed as the browser smooths a page's.
  const context = canvas.getContext('2d', { alpha: under === 'transparent', willReadFrequently: true })
  if (context === null) throw new Error('The page could not be drawn: the browser gave no canvas.')
  context.fillStyle = under
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, -area.x * scale, -area.y * scale, copy.width * scale, copy.height * scale)
  return canvas
}

/** The colour under the page: a dark page changes a white one, and no colour the window was given. */
const ground = (dark: string | undefined, under = '#ffffff'): string => dark !== undefined && /^#f{3,8}$/i.test(under) ? dark : under

/** The pixels of `area` of the page, or of all it shows, in the pixels of the display; `null` for a page of no size. */
export async function picturePage (deps: PictureDeps, given: Partial<Area> | undefined, under: string | undefined, scale?: number): Promise<Pixels | null> {
  const { view } = deps
  if (!(view.innerWidth > 0 && view.innerHeight > 0)) return null
  const copy = await copyOfPage(deps)
  const { x = 0, y = 0, width = 0, height = 0 } = given ?? {}
  const area = width > 0 && height > 0 ? { x, y, width, height } : { x, y, width: copy.width, height: copy.height }
  const canvas = await drawCopy(view, copy, area, scale ?? (view.devicePixelRatio > 0 ? view.devicePixelRatio : 1), ground(copy.base, under))
  const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height)
  return pixels === undefined ? null : fromRgba(canvas.width, canvas.height, pixels.data)
}
