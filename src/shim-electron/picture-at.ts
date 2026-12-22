// The picture under a point of a page, as PNG bytes: what `webContents.copyImageAt`, `copyVideoFrameAt` and
// `saveVideoFrameAs` take. The point is read through shadow trees and through the frames the page may read. A picture
// of another origin taints a canvas, so it is read again through the app's own network (`page-read.ts`) and drawn
// from those bytes.

import type { ReadAddress } from './page-read.js'

export type PictureKind = 'image' | 'video'

interface Hit { readonly element: Element, readonly document: Document }

/** The innermost element at `x`, `y`, inside the shadow trees and frames at that point. */
export function hitAt (document: Document, x: number, y: number): Hit | null {
  let element = document.elementFromPoint?.(x, y) ?? null
  if (element === null) return null
  for (;;) {
    const inner: Element | null | undefined = element.shadowRoot?.elementFromPoint?.(x, y)
    if (inner === null || inner === undefined || inner === element) break
    element = inner
  }
  if (element.tagName === 'IFRAME' || element.tagName === 'FRAME') {
    let child: Document | null = null
    try { child = (element as HTMLIFrameElement).contentDocument } catch {}
    if (child !== null) {
      const box = element.getBoundingClientRect()
      const found = hitAt(child, x - box.left - (element.clientLeft ?? 0), y - box.top - (element.clientTop ?? 0))
      if (found !== null) return found
    }
  }
  return { element, document }
}

const backgroundAddress = (element: Element): string | undefined => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element)
  // The first layer is drawn on top.
  return /url\("((?:[^"\\]|\\.)*)"\)/.exec(style?.backgroundImage ?? '')?.[1]?.replace(/\\(.)/g, '$1')
}

async function png (document: Document, source: CanvasImageSource, width: number, height: number): Promise<Uint8Array | null> {
  if (width <= 0 || height <= 0) return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')?.drawImage(source, 0, 0, width, height)
  return await canvasBytes(canvas)
}

/** `null` for a tainted canvas, whose `toBlob` throws. */
async function canvasBytes (canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  try {
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/png') })
    return blob === null ? null : new Uint8Array(await blob.arrayBuffer())
  } catch {
    return null
  }
}

/** Loads `bytes` into `media` from a blob of the page's own, so what is drawn of it is the page's to read. */
async function loaded<T extends HTMLImageElement | HTMLVideoElement> (media: T, bytes: Uint8Array, type: string, ready: string, use: (media: T) => Promise<Uint8Array | null>): Promise<Uint8Array | null> {
  const view = media.ownerDocument.defaultView ?? globalThis
  const address = view.URL.createObjectURL(new view.Blob([bytes as BlobPart], { type }))
  try {
    await new Promise<void>((resolve, reject) => {
      media.addEventListener(ready, () => { resolve() }, { once: true })
      media.addEventListener('error', () => { reject(new Error('the bytes are not a picture this browser reads')) }, { once: true })
      media.src = address
    })
    return await use(media)
  } catch {
    return null
  } finally {
    view.URL.revokeObjectURL(address)
  }
}

async function fromAddress (document: Document, address: string, read: ReadAddress): Promise<Uint8Array | null> {
  const got = await read(new URL(address, document.baseURI).href)
  if (got === null) return null
  const type = got.type === '' ? 'image/png' : got.type
  return await loaded(document.createElement('img'), got.bytes, type, 'load', async (image) => await png(document, image, image.naturalWidth, image.naturalHeight))
}

async function svgPicture (svg: SVGSVGElement): Promise<Uint8Array | null> {
  const document = svg.ownerDocument
  const box = svg.getBoundingClientRect()
  const width = Math.ceil(box.width)
  const height = Math.ceil(box.height)
  const copy = svg.cloneNode(true) as SVGSVGElement
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  copy.setAttribute('width', String(width))
  copy.setAttribute('height', String(height))
  // Where the page puts the drawing is not part of the picture.
  for (const [property, value] of [['position', 'static'], ['margin', '0'], ['transform', 'none']] as const) copy.style?.setProperty(property, value)
  const view = document.defaultView ?? globalThis
  const text = new view.XMLSerializer().serializeToString(copy)
  return await loaded(document.createElement('img'), new TextEncoder().encode(text), 'image/svg+xml', 'load', async (image) => await png(document, image, width, height))
}

async function videoFrame (video: HTMLVideoElement, read: ReadAddress): Promise<Uint8Array | null> {
  const document = video.ownerDocument
  const own = await png(document, video, video.videoWidth, video.videoHeight)
  if (own !== null || video.currentSrc === '') return own
  const got = await read(video.currentSrc)
  if (got === null) return null
  const at = video.currentTime
  return await loaded(document.createElement('video'), got.bytes, got.type, 'loadeddata', async (copy) => {
    if (at > 0) {
      await new Promise<void>((resolve) => {
        copy.addEventListener('seeked', () => { resolve() }, { once: true })
        copy.currentTime = at
      })
    }
    return await png(document, copy, copy.videoWidth, copy.videoHeight)
  })
}

export async function pictureAt (document: Document, x: number, y: number, kind: PictureKind, read: ReadAddress): Promise<Uint8Array | null> {
  const hit = hitAt(document, x, y)
  if (hit === null) return null
  const { element } = hit
  if (kind === 'video') {
    const video = element.closest('video')
    return video === null ? null : await videoFrame(video, read)
  }
  const tag = element.tagName.toUpperCase()
  if (tag === 'IMG' || (tag === 'INPUT' && (element as HTMLInputElement).type === 'image')) {
    const image = element as HTMLImageElement
    const address = image.currentSrc !== undefined && image.currentSrc !== '' ? image.currentSrc : image.src
    const own = tag === 'IMG' ? await png(hit.document, image, image.naturalWidth, image.naturalHeight) : null
    return own ?? (address === '' ? null : await fromAddress(hit.document, address, read))
  }
  if (tag === 'CANVAS') return await canvasBytes(element as HTMLCanvasElement)
  if (element.localName === 'image' && element.namespaceURI === 'http://www.w3.org/2000/svg') {
    const address = element.getAttribute('href') ?? element.getAttribute('xlink:href')
    return address === null ? null : await fromAddress(hit.document, address, read)
  }
  const svg = element.closest('svg')
  if (svg !== null) return await svgPicture(svg as SVGSVGElement)
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const address = backgroundAddress(at)
    if (address !== undefined) return await fromAddress(hit.document, address, read)
  }
  return null
}
