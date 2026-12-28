// Which site the bytes of an answer came from, and whether a document made of them may be one of the app's own.
//
// The rule, for every place that puts a document in the app's page (`tab-page.ts`, `served-page.ts`, `scheme-elements.ts`,
// `web-contents-view.ts`): a document has the Web3site's origin, and with it the app and its `orivon`, only where the app
// serves it under a scheme of its own and its bytes are the app's. Bytes another site answered, a document of an http or
// https address and one of a `data:` address never are, whoever hands them over. README.md has the table of what is
// done with each.
//
// The shim's client marks every answer it gets from another site, and the stream of its body, and so does the page's
// `fetch` once the app serves a scheme (`scheme-fetch.ts`), so an answer is known when a handler gives it back as it is,
// cloned, or as `new Response(answer.body, ...)`. A handler that reads the text and makes an answer of its own from it has
// made the app's own document, as it has in Electron.

const sites = new WeakMap<object, string>()
const keeping = new WeakSet<object>()

/**
 * A clone tees the body, which leaves the original with a new stream and gives the copy another: both hold the site's
 * bytes, and either may be the one a later `new Response(answer.body)` is made of.
 */
function keepClones (prototype: object | null): void {
  const own = prototype === null ? undefined : Object.getOwnPropertyDescriptor(prototype, 'clone')
  const clone = own?.value as ((this: Response) => Response) | undefined
  if (prototype === null || keeping.has(prototype) || own?.configurable !== true || typeof clone !== 'function') return
  keeping.add(prototype)
  // orivon:locked-global -- the realm's `Response.prototype`, its `clone` wrapped and left configurable and writable as it was
  Object.defineProperty(prototype, 'clone', {
    ...own,
    value: function (this: Response): Response {
      const site = otherSiteOf(this)
      const copy = clone.call(this)
      if (site !== undefined) for (const each of [this, copy]) markOtherSite(each, site)
      return copy
    }
  })
}

/** Remembers that `answer` came from another site, at `address`. */
export function markOtherSite (answer: { readonly body: ReadableStream | null }, address: string): void {
  sites.set(answer, address)
  if (answer.body !== null) sites.set(answer.body, address)
  keepClones(Object.getPrototypeOf(answer) as object | null)
}

/** The address of the other site whose bytes `answer` holds, or `undefined`. */
export function otherSiteOf (answer: Response): string | undefined {
  return sites.get(answer) ?? (answer.body === null ? undefined : sites.get(answer.body))
}

/** Marks what the browser's `fetch` of a page at `home` answered, its clones too, where another site did. */
export function markFetched (answer: Response, home: string | undefined): Response {
  const { url } = answer
  if (!/^https?:/i.test(url) || new URL(url).origin === home || sites.has(answer)) return answer
  markOtherSite(answer, url)
  const clone = answer.clone.bind(answer)
  Object.defineProperty(answer, 'clone', { configurable: true, writable: true, value: () => markFetched(clone(), home) })
  return answer
}

/** The address the handler that gave an answer was asked for, which a redirect may have made another than the page's. */
const servedAt = new WeakMap<object, string>()

/** Remembers that a handler answered `address` with `answer`. */
export function markServed (answer: Response, address: string): void { servedAt.set(answer, address) }

/** `copy`, a `Response` rebuilt from `answer`, with what is known of whose bytes it holds. */
export function carryMarks (answer: Response, copy: Response): Response {
  const site = otherSiteOf(answer)
  if (site !== undefined) markOtherSite(copy, site)
  const address = servedAt.get(answer)
  if (address !== undefined) markServed(copy, address)
  return copy
}

/** The schemes of the web and of `data:`: a handler an app gives one of them answers in another site's place. */
const NEVER_OWN = new Set(['http:', 'https:', 'data:'])

/** What a document of `answer`, which a handler gave for `address`, may be: the app's own, or another site's with the address its bytes came from where they came from one. */
export function sourceOf (address: string, answer: Response): { readonly own: boolean, readonly site?: string } {
  const site = otherSiteOf(answer)
  if (site !== undefined) return { own: false, site }
  return { own: !NEVER_OWN.has(new URL(servedAt.get(answer) ?? address).protocol) }
}

/** The types an element may be given as they are, whoever's bytes they are: none of them is a document that runs or reads anything. */
const INERT = /^(image\/(?!svg)|video\/|audio\/|font\/|application\/pdf$)/

/**
 * The type a `Content-Type` header states, in lower case, and its charset; `''` where it is not one well-formed type. A
 * header given twice reads as two types in one value, of which a browser takes the last.
 */
function statedType (header: string | null): { readonly essence: string, readonly given: string } {
  const bare = (header ?? '').replace(/"(?:\\.|[^"\\])*"/g, '""')
  const essence = bare.includes(',') ? '' : /^\s*([\w!#$&^.+-]+\/[\w!#$&^.+-]+)\s*(;|$)/.exec(bare)?.[1]?.toLowerCase() ?? ''
  const charset = essence === '' ? undefined : /;\s*charset\s*=\s*"?([\w.:+-]+)/i.exec(header ?? '')?.[1]
  return { essence, given: charset === undefined ? essence : `${essence};charset=${charset}` }
}

/** Whether `type` is of content that can be no document with an origin to use. An answer of no type is read by its bytes, so it is not. */
export const inertType = (type: string | null): boolean => INERT.test(statedType(type).essence)

/** A type that is the browser's to read as what the element asked for, and shows as text or saves where it is opened. */
const PLAIN = /^(text\/(css|plain|(java|ecma)script)|application\/((java|ecma)script|json|octet-stream|wasm))$/

/**
 * What an element is given of an answer that is not the app's own: never a document at an address of the app's origin,
 * whoever then opens that address. A document (`frame`, and a drawing, which is one) goes as `data:`, whose origin is
 * nobody's; anything else as a `Blob` of a type that is no document, for the caller to make a `blob:` of.
 */
export async function givenApart (answer: Response, frame: boolean): Promise<string | Blob> {
  const { essence, given } = statedType(answer.headers.get('content-type'))
  const bytes = new Uint8Array(await answer.arrayBuffer())
  if (INERT.test(essence) || (!frame && essence !== 'image/svg+xml')) return new Blob([bytes], { type: INERT.test(essence) || PLAIN.test(essence) ? given : 'application/octet-stream' })
  // With no type a browser reads the bytes: a document begins with a tag.
  const read = essence !== '' ? given : /^(\xef\xbb\xbf)?\s*</.test(String.fromCharCode(...bytes.subarray(0, 64))) ? 'text/html' : 'text/plain'
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return `data:${read};base64,${btoa(text)}`
}
