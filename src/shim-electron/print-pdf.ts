// `webContents.printToPDF` in a page: the document is copied for paper (`page-picture-copy.ts`), laid out in a frame of
// its own at the width of the paper, cut into pages (`print-breaks.ts`), and each page drawn as a picture with its
// words over it (`pdf-writer.ts`). The options, their defaults and their errors are Electron's.

import { cutPages, measure, type Cut, type Measured } from './print-breaks.js'
import { writePdf, type PdfLink, type PdfPage, type PdfPicture, type PdfWord } from './pdf-writer.js'
import { copyOfPage, loadSvg, type PictureDeps } from './page-picture.js'
import type { PageView } from './page-picture-copy.js'

/** The pixels of an inch of the page's pictures, over the 96 CSS has. */
const SHARPNESS = 216 / 96
/** What a length may be off by from being worked out. */
const SLIGHT = 1e-6
/** The most a page too wide for its paper is made smaller by. */
const MOST_SHRUNK = 2
/** A picture of a page past this many bytes is written as a JPEG where that is smaller. */
const LARGE_PICTURE = 1024 * 1024

const PAPERS: Readonly<Record<string, readonly [number, number]>> = {
  letter: [8.5, 11], legal: [8.5, 14], tabloid: [11, 17], ledger: [17, 11], a0: [33.1, 46.8], a1: [23.4, 33.1], a2: [16.54, 23.4], a3: [11.7, 16.54], a4: [8.27, 11.7], a5: [5.83, 8.27], a6: [4.13, 5.83]
}

/** The sheets as `@page` names them, in millimetres: the sizes above are rounded. */
const SHEETS: Readonly<Record<string, readonly [number, number]>> = { a0: [841, 1189], a1: [594, 841], a2: [420, 594], a3: [297, 420], a4: [210, 297], a5: [148, 210], a6: [105, 148] }

interface Sides { readonly top: number, readonly right: number, readonly bottom: number, readonly left: number }

export interface PdfSettings {
  readonly width: number
  readonly height: number
  readonly margins: Sides
  readonly landscape: boolean
  readonly backgrounds: boolean
  readonly scale: number
  readonly ranges: string
  readonly cssSize: boolean
  readonly outline: boolean
  readonly header: { readonly top: string, readonly bottom: string } | undefined
}

function typed<T> (value: unknown, fallback: T, name: string): T {
  if (value === undefined || value === null) return fallback
  if (typeof value !== typeof fallback) throw new TypeError(`${name} must be a ${typeof fallback}`)
  return value as T
}

function paperOf (size: unknown): readonly [number, number] {
  if (typeof size === 'string') {
    const paper = PAPERS[size.toLowerCase()]
    if (paper === undefined) throw new Error(`Invalid pageSize ${size}`)
    return paper
  }
  if (typeof size !== 'object') throw new TypeError('pageSize must be a string or an object')
  const { width, height } = size as { width?: unknown, height?: unknown }
  if (typeof width !== 'number' || typeof height !== 'number') throw new TypeError('width and height properties are required for pageSize')
  return [width, height]
}

/** The options as Electron reads them. Lengths are inches. */
export function readPdfOptions (options: Record<string, any>): PdfSettings {
  const margins = typed(options['margins'], {} as Record<string, number | undefined>, 'margins')
  const [width, height] = paperOf(options['pageSize'] ?? 'letter')
  const within = (sides: ReadonlyArray<number | undefined>, most: number): boolean => sides.every((side) => side === undefined || side <= most)
  if (!within([margins['top'], margins['bottom']], height) || !within([margins['left'], margins['right']], width)) throw new Error('margins must be less than or equal to pageSize')
  const landscape = typed(options['landscape'], false, 'landscape')
  const shown = typed(options['displayHeaderFooter'], false, 'displayHeaderFooter')
  const header = { top: typed(options['headerTemplate'], '', 'headerTemplate'), bottom: typed(options['footerTemplate'], '', 'footerTemplate') }
  const scale = typed(options['scale'], 1, 'scale')
  const side = (name: string): number => typed(margins[name], 0.4, `margins.${name}`)
  const settings: PdfSettings = {
    width,
    height,
    landscape,
    margins: { top: side('top'), bottom: side('bottom'), left: side('left'), right: side('right') },
    backgrounds: typed(options['printBackground'], false, 'printBackground'),
    ranges: typed(options['pageRanges'], '', 'pageRanges'),
    cssSize: typed(options['preferCSSPageSize'], false, 'preferCSSPageSize'),
    outline: typed(options['generateDocumentOutline'], false, 'generateDocumentOutline'),
    scale,
    header: shown ? header : undefined
  }
  typed(options['generateTaggedPDF'], false, 'generateTaggedPDF')
  if (scale < 0.1 || scale > 2) throw new Error('scale value must be between 0.1 and 2.0')
  return settings
}

/** The pages of `count` that `ranges` ("1-5, 8, 11-") asks for, from 0. */
export function pagesOf (ranges: string, count: number): number[] {
  if (ranges.trim() === '') return Array.from({ length: count }, (_, at) => at)
  const wanted = new Set<number>()
  for (const range of ranges.split(',')) {
    const [, from, dash, to] = /^\s*(\d*)\s*(-?)\s*(\d*)\s*$/.exec(range) ?? []
    if (from === undefined || (from === '' && to === '')) throw new Error('Page range syntax error')
    const first = from === '' ? 1 : Number(from)
    const last = dash === '' ? first : to === '' ? count : Number(to)
    if (first < 1 || last < first) throw new Error('Page range is invalid (start > end)')
    for (let page = first; page <= Math.min(last, count); page++) wanted.add(page - 1)
  }
  if (wanted.size === 0) throw new Error('Page range exceeds page count')
  return [...wanted].sort((a, b) => a - b)
}

const UNITS: Readonly<Record<string, number>> = { in: 1, cm: 1 / 2.54, mm: 1 / 25.4, q: 1 / 101.6, pt: 1 / 72, pc: 1 / 6, px: 1 / 96 }
const inches = (value: string): number | undefined => {
  const [, amount, unit] = /^(-?[\d.]+)(in|cm|mm|q|pt|pc|px)$/i.exec(value.trim()) ?? []
  return amount === undefined || unit === undefined ? undefined : Number(amount) * (UNITS[unit.toLowerCase()] ?? 0)
}

/** A media query as paper of the size of `frame` answers it. */
export function onPaper (query: string, frame: { matchMedia: (query: string) => { readonly matches: boolean } }): boolean {
  if (query.trim() === '') return true
  return query.split(',').some((part) => {
    const text = part.trim().replace(/\(\s*prefers-color-scheme\s*:\s*(\w+)\s*\)/gi, (_whole, scheme: string) => scheme.toLowerCase() === 'dark' ? '(max-width: -1px)' : '(min-width: 0px)')
    const [, not, type] = /^(not\s+|only\s+)?(screen|speech|tty|tv|projection|handheld)\b/i.exec(text) ?? []
    if (type !== undefined) return /^not/i.test(not ?? '')
    return frame.matchMedia(text.replace(/^((?:not\s+|only\s+)?)print\b/i, '$1all')).matches
  })
}

/** What the page's `@page` rules say of every page. */
function pageRule (view: PageView, media: (query: string) => boolean): { size?: readonly [number, number] | 'landscape' | 'portrait', margins: Partial<Record<keyof Sides, number>> } {
  const found: { size?: readonly [number, number] | 'landscape' | 'portrait', margins: Partial<Record<keyof Sides, number>> } = { margins: {} }
  const look = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      if (rule.constructor.name === 'CSSMediaRule') { if (media((rule as CSSMediaRule).media.mediaText)) look((rule as CSSMediaRule).cssRules); continue }
      if (rule.constructor.name !== 'CSSPageRule') { const inner = (rule as CSSGroupingRule).cssRules; if (inner !== undefined && rule.constructor.name !== 'CSSStyleRule') look(inner); continue }
      const { selectorText, style } = rule as CSSPageRule
      if (selectorText !== '') continue
      for (const side of ['top', 'right', 'bottom', 'left'] as const) { const value = inches(style.getPropertyValue(`margin-${side}`).replace(/^0$/, '0px')); if (value !== undefined) found.margins[side] = value }
      const size = style.getPropertyValue('size').trim()
      if (size === '') continue
      const lengths = size.split(/\s+/).map(inches).filter((value) => value !== undefined)
      const name = (/\b(a[0-6]|letter|legal|ledger|tabloid)\b/i.exec(size)?.[1] ?? '').toLowerCase()
      const named = SHEETS[name]?.map((side) => side / 25.4) ?? PAPERS[name]
      const turned = /\blandscape\b/i.test(size)
      if (lengths.length > 0) found.size = [lengths[0] as number, lengths[1] ?? lengths[0] as number]
      else if (named !== undefined) found.size = turned ? [Math.max(...named), Math.min(...named)] : [Math.min(...named), Math.max(...named)]
      else if (turned || /\bportrait\b/i.test(size)) found.size = turned ? 'landscape' : 'portrait'
    }
  }
  for (const sheet of [...Array.from(view.document.styleSheets), ...(view.document.adoptedStyleSheets ?? [])]) {
    try { if (!sheet.disabled && media(sheet.media.mediaText)) look(sheet.cssRules) } catch { /* another site's: it says nothing of the paper */ }
  }
  return found
}

/** Lays an SVG document out in a hidden frame of the app's own origin, and hands its first element to `use`. */
async function laidOut<T> (host: Document, svg: string, width: number, height: number, use: (view: PageView, root: Element) => T): Promise<T> {
  const view = host.defaultView ?? globalThis
  const address = view.URL.createObjectURL(new view.Blob([svg], { type: 'image/svg+xml' }))
  const frame = host.createElement('iframe')
  frame.setAttribute('data-orivon-electron-print', '')
  frame.setAttribute('aria-hidden', 'true')
  // Nothing in it runs: neither a handler written in the page's markup, a second time, nor one of a template.
  frame.setAttribute('sandbox', 'allow-same-origin')
  frame.tabIndex = -1
  frame.style.cssText = `position:fixed!important;left:0!important;top:0!important;width:${String(width)}px!important;height:${String(height)}px!important;border:0!important;visibility:hidden!important;pointer-events:none!important;z-index:-1!important`
  try {
    await new Promise<void>((resolve) => {
      frame.addEventListener('load', () => { resolve() }, { once: true })
      frame.src = address
      host.documentElement.appendChild(frame)
    })
    const inner = frame.contentWindow as PageView | null
    let root: Element | null | undefined
    try { root = inner?.document.querySelector('foreignObject')?.firstElementChild } catch { /* the browser's own page, in place of one the policy refused */ }
    if (inner === null || root === null || root === undefined) throw new Error("The page could not be laid out for paper: its Content-Security-Policy must let a frame be loaded from 'blob:' (frame-src).")
    await inner.document.fonts.ready
    await Promise.all(Array.from(inner.document.images, async (image) => { await image.decode().catch(() => {}) }))
    return use(inner, root)
  } finally {
    frame.remove()
    view.URL.revokeObjectURL(address)
  }
}

const bytesOf = async (canvas: HTMLCanvasElement, type: string): Promise<Uint8Array> => await new Promise((resolve, reject) => {
  canvas.toBlob((blob) => {
    if (blob === null) reject(new Error('The browser gave no picture of the page.'))
    else void blob.arrayBuffer().then((bytes) => { resolve(new Uint8Array(bytes)) }, reject)
  }, type, 0.92)
})

/** A canvas as the smaller of the two kinds of picture a PDF holds. */
async function pictureBytes (canvas: HTMLCanvasElement): Promise<Uint8Array> {
  // Words are drawn on a clear canvas, in greys: on an opaque one the browser colours their edges for a screen.
  const opaque = canvas.ownerDocument.createElement('canvas')
  opaque.width = canvas.width
  opaque.height = canvas.height
  const context = opaque.getContext('2d', { alpha: false })
  if (context === null) throw new Error('The browser gave no canvas.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, opaque.width, opaque.height)
  context.drawImage(canvas, 0, 0)
  const png = await bytesOf(opaque, 'image/png')
  // 2 is a PNG with no alpha, whose lines a PDF holds as they are.
  if (png[25] === 2 && png.length <= LARGE_PICTURE) return png
  const jpeg = await bytesOf(opaque, 'image/jpeg')
  return png[25] === 2 && png.length < jpeg.length ? png : jpeg
}

/** Where a layout's pixels are on the paper: `unit` points a pixel. */
interface Placing { readonly left: number, readonly top: number, readonly unit: number, readonly paper: number }

const wordsOf = (measured: Pick<Measured, 'words'>, { left, top, unit, paper }: Placing, from: number, to: number, fixed = false): PdfWord[] => measured.words
  .filter((word) => { if (word.fixed !== fixed) return false; const middle = word.top + word.height / 2; return middle >= from && middle < to })
  .map((word) => ({ text: word.text, x: left + word.left * unit, y: paper - top - (word.top + word.height * 0.78 - from) * unit, width: word.width * unit, size: word.size * unit }))

/** What stands on every page, as an image of its own; `behind`: under what the page holds. */
interface Every { readonly svg: string, readonly behind: boolean }

const PAGED = 'data-orivon-paged'
/** The laid out copy without what stands on every page, and that alone. */
function apart (svg: string, view: PageView, fixed: readonly Element[]): { svg: string, every: Every | undefined } {
  if (fixed.length === 0) return { svg, every: undefined }
  const behind = fixed.every((element) => Number(view.getComputedStyle(element).zIndex) < 0)
  for (const element of fixed) element.setAttribute(PAGED, '')
  const whole = new view.XMLSerializer().serializeToString(view.document)
  const styled = (rules: string): string => whole.replace(/<foreignObject/, `<style>${rules}</style><foreignObject`)
  return { svg: styled(`[${PAGED}]{opacity:0!important}`), every: { behind, svg: styled(`foreignObject *{visibility:hidden!important}foreignObject [${PAGED}],foreignObject [${PAGED}] *{visibility:visible!important}`) } }
}

export interface PrintDeps extends PictureDeps {
  /** The document a hidden frame is put in for the time of the layout. */
  readonly host: Document
}

/** The header and the footer of a page, over its margins, laid out as the browser's own page for them lays them out. */
function marginPage (host: Document, templates: { readonly top: string, readonly bottom: string }, values: Readonly<Record<string, string>>, width: number, height: number, margins: Sides): string {
  const made = host.implementation.createHTMLDocument('')
  const header = made.createElement('div')
  const footer = made.createElement('div')
  header.id = 'header'
  footer.id = 'footer'
  header.innerHTML = templates.top === '' ? '<div class="date text left"></div><div class="title text center"></div>' : templates.top
  footer.innerHTML = templates.bottom === '' ? '<div class="url text left grow"></div><div class="text right"><span class="pageNumber"></span>/<span class="totalPages"></span></div>' : templates.bottom
  const body = made.createElement('div')
  body.setAttribute('style', `display:flex;flex-direction:column;width:${String(width)}px;height:${String(height)}px;font:81.25% system-ui, sans-serif;line-height:normal`)
  const middle = made.createElement('div')
  middle.setAttribute('style', 'flex:auto')
  header.style.height = `${String(margins.top)}px`
  footer.style.height = `${String(margins.bottom)}px`
  body.append(header, middle, footer)
  for (const [name, value] of Object.entries(values)) for (const element of Array.from(body.querySelectorAll(`.${name}`))) element.textContent = value
  for (const element of Array.from(body.querySelectorAll('script, link'))) element.remove()
  const styles = '*{box-sizing:content-box}#header,#footer{display:flex;flex:none;overflow:hidden;box-sizing:border-box}#header{align-items:flex-start;padding-top:15pt}#footer{align-items:flex-end;padding-bottom:15pt}.left{flex:none;padding-left:24pt;padding-right:6pt}' +
    '.center{flex:auto;padding-left:24pt;padding-right:24pt;text-align:center}.right{flex:none;padding-left:6pt;padding-right:24pt}.grow{flex:auto}.text{font-size:8pt;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}"><style>${styles}</style><foreignObject width="${String(width)}" height="${String(height)}">${new XMLSerializer().serializeToString(body)}</foreignObject></svg>`
}

export async function printToPdf (deps: PrintDeps, settings: PdfSettings): Promise<Uint8Array> {
  const { view, host } = deps
  const { document } = view
  let paper: readonly [number, number] = settings.landscape ? [settings.height, settings.width] : [settings.width, settings.height]
  const ruled = pageRule(view, (query) => onPaper(query, { matchMedia: () => ({ matches: true }) }))
  // In points, and the margins in the page's pixels, rounded as Chromium rounds them.
  const own = Array.isArray(ruled.size) && settings.cssSize ? ruled.size as readonly [number, number] : undefined
  if (own !== undefined) paper = [Math.round(own[0] * 72), Math.round(own[1] * 72)]
  else paper = [Math.ceil(paper[0] * 72 - SLIGHT), Math.ceil(paper[1] * 72 - SLIGHT)]
  if (ruled.size !== undefined && own === undefined) {
    const turned = ruled.size === 'landscape' || (Array.isArray(ruled.size) && ruled.size[0] > ruled.size[1])
    if (turned !== paper[0] > paper[1]) paper = [paper[1], paper[0]]
  }
  const marginOf = (side: keyof Sides): number => {
    const given = ruled.margins[side]
    return given === undefined ? Math.floor(Math.trunc(settings.margins[side] * 72 + SLIGHT) / 0.75) : given * 96
  }
  const margins: Sides = { top: marginOf('top'), right: marginOf('right'), bottom: marginOf('bottom'), left: marginOf('left') }
  const across = Math.floor(paper[0] / 0.75)
  const down = Math.floor(paper[1] / 0.75)
  const area = {
    width: Math.ceil((own === undefined ? across : own[0] * 96) - margins.left - margins.right - SLIGHT),
    height: Math.ceil((own === undefined ? down : own[1] * 96) - margins.top - margins.bottom - SLIGHT)
  }
  if (!(area.width > 0 && area.height > 0)) throw new Error('Failed to print to PDF: the margins leave no room on the page.')

  const layout = async (shrink: number): Promise<{ svg: string, every: Every | undefined, measured: Measured, width: number, height: number }> => {
    const width = Math.floor(area.width / settings.scale * shrink)
    const height = Math.floor(area.height / settings.scale * shrink)
    const asked = (feature: string): boolean => paperMatches(view, feature, width, height)
    const copy = await copyOfPage(deps, (query) => onPaper(query, { matchMedia: (text) => ({ matches: asked(text) }) }), { width, height, backgrounds: settings.backgrounds })
    const svg = await copy.svg
    return await laidOut(host, svg, width, height, (inner, root) => {
      const measured = measure(inner, root)
      return { width, height, measured, ...apart(svg, inner, measured.fixed) }
    })
  }
  let shrink = 1
  let laid = await layout(shrink)
  if (laid.measured.across > laid.width + 1) {
    shrink = Math.min(MOST_SHRUNK, laid.measured.across / laid.width)
    laid = await layout(shrink)
  }
  const { measured, width, height } = laid
  const cuts = cutPages(measured, height)
  const wanted = pagesOf(settings.ranges, cuts.length)
  const every = laid.every === undefined ? undefined : { behind: laid.every.behind, image: await loadSvg(document, laid.every.svg) }
  // The whole column is one image, of which each page draws its part.
  const total = Math.max(height, Math.ceil(measured.total))
  // A page's length more of it than there is content: a short page shows the document's ground to its end.
  const long = String(total + height)
  const image = await loadSvg(document, laid.svg.replace(/ height="[^"]*"/, ` height="${long}"`).replace('<foreignObject', `<style>foreignObject>*{min-height:${long}px!important}</style><foreignObject`))
  const unit = 0.75 * settings.scale / shrink
  const placing: Placing = { left: Math.round(margins.left) * 0.75, top: Math.round(margins.top) * 0.75, unit, paper: paper[1] }
  const sharp = SHARPNESS * settings.scale / shrink

  /** The place of a height of the column, on the pages that are written. */
  const placeOf = (top: number): { page: number, y: number } | undefined => {
    const cut = cuts.findIndex((each) => top < each.bottom)
    const at = cut === -1 ? cuts.length - 1 : cut
    const page = wanted.indexOf(at)
    return page === -1 ? undefined : { page, y: placing.paper - placing.top - (top - (cuts[at] as Cut).top) * unit }
  }
  const linkOf = (href: string): PdfLink['to'] | undefined => {
    if (href.startsWith('#')) { const top = measured.targets.get(decodeURIComponent(href.slice(1))); return top === undefined ? undefined : placeOf(top) }
    try { return new URL(href, document.baseURI).href } catch { return undefined }
  }

  const drawPage = async (cut: Cut): Promise<Pick<PdfPage, 'pictures' | 'words' | 'links'>> => {
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * sharp)
    canvas.height = Math.round(height * sharp)
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('The browser gave no canvas.')
    const draw = (from: number, long: number, to: number): void => {
      context.save()
      context.beginPath()
      context.rect(0, Math.round(to * sharp), canvas.width, Math.ceil(long * sharp))
      context.clip()
      context.drawImage(image, 0, (to - from) * sharp, image.width * sharp, image.height * sharp)
      context.restore()
    }
    const drawEvery = (behind: boolean): void => { if (every?.behind === behind) context.drawImage(every.image, 0, 0, every.image.width * sharp, every.image.height * sharp) }
    const words: PdfWord[] = wordsOf(measured, placing, 0, height, true)
    drawEvery(true)
    const first = cut.head === undefined ? 0 : cut.head.bottom - cut.head.top
    if (cut.head !== undefined) {
      draw(cut.head.top, first, 0)
      words.push(...wordsOf(measured, placing, cut.head.top, cut.head.bottom))
    }
    draw(cut.top, cut.bottom - cut.top, first)
    if (height - first > cut.bottom - cut.top) draw(total, height - first - (cut.bottom - cut.top), first + cut.bottom - cut.top)
    drawEvery(false)
    const below = { ...placing, top: placing.top + first * unit }
    words.push(...wordsOf(measured, below, cut.top, cut.bottom))
    const links: PdfLink[] = []
    for (const link of measured.links) {
      const to = link.fixed || (link.top + link.height / 2 >= cut.top && link.top + link.height / 2 < cut.bottom) ? linkOf(link.href) : undefined
      if (to === undefined) continue
      const top = link.fixed ? placing.paper - placing.top - link.top * unit : below.paper - below.top - (link.top - cut.top) * unit
      links.push({ to, box: [below.left + link.left * unit, top - link.height * unit, below.left + (link.left + link.width) * unit, top] })
    }
    const picture: PdfPicture = { data: await pictureBytes(canvas), x: placing.left, y: placing.paper - placing.top - height * unit, width: width * unit, height: height * unit }
    return { pictures: [picture], words, links }
  }

  /** The header and the footer: each a picture of its own, so that neither covers the page. */
  const drawMargins = async (number: number): Promise<Pick<PdfPage, 'pictures' | 'words'>> => {
    if (settings.header === undefined) return { pictures: [], words: [] }
    const date = new Intl.DateTimeFormat(view.navigator.language, { dateStyle: 'short', timeStyle: 'short' }).format(new Date())
    const svg = marginPage(host, settings.header, { date, title: document.title, url: view.location.href, pageNumber: String(number + 1), totalPages: String(cuts.length) }, across, down, margins)
    const found = await laidOut(host, svg, across, down, measure)
    const drawn = await loadSvg(document, svg)
    const pictures: PdfPicture[] = []
    for (const [from, long] of [[0, margins.top], [down - margins.bottom, margins.bottom]] as const) {
      if (long <= 0) continue
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(across * SHARPNESS)
      canvas.height = Math.max(1, Math.round(long * SHARPNESS))
      canvas.getContext('2d')?.drawImage(drawn, 0, -from * SHARPNESS, across * SHARPNESS, down * SHARPNESS)
      pictures.push({ data: await pictureBytes(canvas), x: 0, y: (down - from - long) * 0.75, width: across * 0.75, height: long * 0.75 })
    }
    return { pictures, words: wordsOf(found, { left: 0, top: 0, unit: 0.75, paper: paper[1] }, 0, down) }
  }

  const pages: PdfPage[] = []
  for (const at of wanted) {
    const page = await drawPage(cuts[at] as Cut)
    const around = await drawMargins(at)
    pages.push({ width: paper[0], height: paper[1], links: page.links, pictures: [...around.pictures, ...page.pictures], words: [...page.words, ...around.words] })
  }
  const outline = settings.outline ? measured.headings.flatMap(({ title, level, top }) => { const place = placeOf(top); return place === undefined ? [] : [{ title, level, ...place }] }) : []
  return await writePdf({ title: document.title, creator: view.navigator.userAgent, date: new Date(), pages, outline })
}

/** A media query without a type, asked of paper `width` by `height`: the page's own window answers what is not of size. */
function paperMatches (view: PageView, query: string, width: number, height: number): boolean {
  const sized = query.replace(/\(\s*(min-|max-)?(width|height)\s*:\s*([^)]+)\)/gi, (whole, bound: string | undefined, side: string, value: string) => {
    const wanted = lengthOf(value)
    if (wanted === undefined) return whole
    const has = side.toLowerCase() === 'width' ? width : height
    return truth(bound === undefined ? Math.abs(has - wanted) < 0.5 : bound.toLowerCase() === 'min-' ? has >= wanted : has <= wanted)
  }).replace(/\(\s*(width|height)\s*(<=?|>=?|=)\s*([^)]+)\)/gi, (whole, side: string, sign: string, value: string) => {
    const wanted = lengthOf(value)
    if (wanted === undefined) return whole
    const has = side.toLowerCase() === 'width' ? width : height
    return truth(sign === '<' ? has < wanted : sign === '<=' ? has <= wanted : sign === '>' ? has > wanted : sign === '>=' ? has >= wanted : has === wanted)
  }).replace(/\(\s*orientation\s*:\s*(\w+)\s*\)/gi, (_whole, way: string) => truth((way.toLowerCase() === 'landscape') === width > height))
  return view.matchMedia(sized).matches
}
const truth = (value: boolean): string => value ? '(min-width: 0px)' : '(max-width: -1px)'
const lengthOf = (value: string): number | undefined => {
  const font = /^([\d.]+)r?em$/.exec(value.trim())?.[1]
  const read = font === undefined ? inches(value.trim().replace(/^0$/, '0px')) : Number(font) / 6
  return read === undefined ? undefined : read * 96
}
