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

/** Remembers that `answer` came from another site, at `address`. */
export function markOtherSite (answer: { readonly body: ReadableStream | null }, address: string): void {
  sites.set(answer, address)
  if (answer.body !== null) sites.set(answer.body, address)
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

/** The schemes of the web and of `data:`: a handler an app gives one of them answers in another site's place. */
const NEVER_OWN = new Set(['http:', 'https:', 'data:'])

/** What a document of `answer`, which a handler gave for `address`, may be: the app's own, or another site's with the address its bytes came from where they came from one. */
export function sourceOf (address: string, answer: Response): { readonly own: boolean, readonly site?: string } {
  const site = otherSiteOf(answer)
  if (site !== undefined) return { own: false, site }
  return { own: !NEVER_OWN.has(new URL(servedAt.get(answer) ?? address).protocol) }
}

/** The types an element may be given as they are, whoever's bytes they are: none of them is a document that runs or reads anything. */
const INERT = /^(image\/(?!svg)|video\/|audio\/|font\/|application\/pdf\s*(;|$))/i

/** Whether `type` is of content that can be no document with an origin to use. An answer of no type is read by its bytes, so it is not. */
export const inertType = (type: string | null): boolean => type !== null && INERT.test(type.trim())
