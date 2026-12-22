// A picture of what a page shows: what `webContents.capturePage` answers, and the frames of a subscription. The copy of
// the document (`picture-source.ts`) is an SVG image, which a canvas draws and reads back.

import { fromRgba, type Pixels } from './image-codecs.js'
import { svgAddress } from './page-picture-copy.js'
import type { PictureSource } from './picture-source.js'

export interface Area { readonly x: number, readonly y: number, readonly width: number, readonly height: number }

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

/** The colour under the page: a dark page changes a white one, and no colour the window was given. */
const ground = (dark: string | undefined, under = '#ffffff'): string => dark !== undefined && /^#f{3,8}$/i.test(under) ? dark : under

/** The pixels of `given` of the page, or of all it shows, over `under`, in the pixels of the display or `scale` of them a point; `null` for a page of no size. */
export async function picturePage (page: PictureSource, given: Partial<Area> | undefined, under: string | undefined, scale = page.scale()): Promise<Pixels | null> {
  const copy = await page.copy()
  if (!(copy.width > 0 && copy.height > 0)) return null
  const { x = 0, y = 0, width = 0, height = 0 } = given ?? {}
  const area = width > 0 && height > 0 ? { x, y, width, height } : { x, y, width: copy.width, height: copy.height }
  const color = ground(copy.base, under)
  const image = await loadSvg(page.document, copy.svg)
  const canvas = page.document.createElement('canvas')
  canvas.width = Math.ceil(area.width * scale)
  canvas.height = Math.ceil(area.height * scale)
  // Text on an opaque canvas is smoothed as the browser smooths a page's.
  const context = canvas.getContext('2d', { alpha: color === 'transparent', willReadFrequently: true })
  if (context === null) throw new Error('The page could not be drawn: the browser gave no canvas.')
  context.fillStyle = color
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, -area.x * scale, -area.y * scale, copy.width * scale, copy.height * scale)
  return fromRgba(canvas.width, canvas.height, context.getImageData(0, 0, canvas.width, canvas.height).data)
}
