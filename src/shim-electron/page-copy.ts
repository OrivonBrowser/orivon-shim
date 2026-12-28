// The copy of a page (`page-picture-copy.ts`) with what it draws read: the style sheets of other sites, the pictures and the
// fonts. It is made where the page is: in the realm of the app's own pages, and by the agent of a page with an origin of its
// own (`isolated-agent.ts`), which reads with that page's own `fetch`.

import { copyPage, type CopyOptions, type PageCopy, type PageView } from './page-picture-copy.js'
import type { ReadAddress } from './page-read.js'

export interface CopyDeps {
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

/** A media type: the only thing an answer says that is written into the copy. */
const MEDIA_TYPE = /^[\w.+-]+\/[\w.+-]+$/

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
export async function copyOfPage ({ view, read }: CopyDeps, media: (query: string) => boolean = (query) => query === '' || view.matchMedia(query).matches, print?: CopyOptions['print']): Promise<PageCopy> {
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
          const type = !MEDIA_TYPE.test(got.type) || got.type === 'application/octet-stream' || got.type === 'text/plain' ? typeOf(address, got.bytes) : got.type
          return `data:${type};base64,${base64Of(got.bytes)}`
        }))
      }
      return data
    }
  })
}
