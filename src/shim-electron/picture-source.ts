// A page as its picture (`page-picture.ts`) and its PDF (`print-pdf.ts`) are made of it. One of the app's own is copied from
// here. One with an origin of its own (`isolated-page.ts`) is out of reach, so its agent copies it and says the text: the copy
// is drawn in the tab's document, as an image, which runs and loads nothing, or laid out for paper with no address of its own.

import { copyOfPage } from './page-copy.js'
import type { PageView } from './page-picture-copy.js'
import type { ReadAddress } from './page-read.js'
import { pageRule, paperCopy, type PageRule, type Paper } from './print-paper.js'

export interface CopiedPage {
  /** The SVG document that draws the page. */
  readonly svg: string
  readonly width: number
  readonly height: number
  /** The colour under a page that paints none, where it is not white. */
  readonly base?: string | undefined
}

export interface PictureSource {
  /** Whether the document is not the app's own. */
  readonly apart: boolean
  /** The document the copy is drawn in. */
  readonly document: Document
  readonly navigator: Navigator
  readonly title: string
  readonly url: string
  /** The pixels of the display in one of the page's. */
  readonly scale: () => number
  /** The page as it stands, or as `paper` shows it. */
  readonly copy: (paper?: Paper) => Promise<CopiedPage>
  /** What its styles ask of the paper; `base`: what its links are read against. */
  readonly rule: () => Promise<PageRule & { readonly base: string }>
}

/** The source of a page with no document here, on the object that stands for its window. */
export const PICTURE_SOURCE = Symbol('orivon.electron.pictureSource')

/** The page of `realm`, whose addresses `read` reads; `undefined` for one that cannot be copied. */
export function sourceOf (realm: object | undefined, read: ReadAddress): PictureSource | undefined {
  const given = (realm as { [PICTURE_SOURCE]?: PictureSource } | undefined)?.[PICTURE_SOURCE]
  if (given !== undefined) return given
  const view = realm as PageView | undefined
  if (view === undefined || typeof view.document?.createElement !== 'function' || (view.document.documentElement ?? null) === null) return undefined
  const { document } = view
  return {
    apart: false,
    document,
    navigator: view.navigator,
    title: document.title,
    url: view.location?.href ?? '',
    scale: () => view.devicePixelRatio > 0 ? view.devicePixelRatio : 1,
    copy: async (paper) => {
      const { svg, width, height, base } = paper === undefined ? await copyOfPage({ view, read }) : await paperCopy({ view, read }, paper)
      return { svg: await svg, width, height, base }
    },
    rule: async () => ({ ...pageRule(view), base: document.baseURI })
  }
}
