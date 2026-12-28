// A `file:` address as main's network answers one: a file of the app's own tree is asked of the site, which serves
// it, and any other is read with the realm's `fs`. A response that came from the site is remembered with its path, so
// an element given that response untouched is pointed at the site's address, which answers ranges, rather than at a
// copy in memory (`scheme-elements.ts`).

import { USER_DATA_PATH } from './app.js'

/** The one thing of the realm's `fs` promises a file is read with. */
export interface FileReader {
  readFile: (path: string) => Promise<Uint8Array>
}

export interface FileDeps {
  /** The page's own `fetch`. */
  readonly page: (input: any, init?: any) => Promise<Response>
  /** The realm's `fs.promises`, or `undefined` in a page with no Node layer. */
  readonly fs: () => FileReader | undefined
}

const TYPES: Readonly<Record<string, string>> = {
  aac: 'audio/aac', avif: 'image/avif', bmp: 'image/bmp', css: 'text/css', csv: 'text/csv', flac: 'audio/flac', gif: 'image/gif',
  htm: 'text/html', html: 'text/html', ico: 'image/x-icon', jpeg: 'image/jpeg', jpg: 'image/jpeg', js: 'text/javascript', json: 'application/json',
  m4a: 'audio/mp4', mjs: 'text/javascript', mp3: 'audio/mpeg', mp4: 'video/mp4', ogg: 'audio/ogg', ogv: 'video/ogg', otf: 'font/otf', pdf: 'application/pdf',
  png: 'image/png', svg: 'image/svg+xml', ttf: 'font/ttf', txt: 'text/plain', wasm: 'application/wasm', wav: 'audio/wav', webm: 'video/webm',
  webp: 'image/webp', woff: 'font/woff', woff2: 'font/woff2', xml: 'text/xml', zip: 'application/zip'
}

/** The content type a file's name stands for, or `''` where it names none. */
export const typeOfPath = (path: string): string => TYPES[/\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''] ?? ''

const served = new WeakMap<Response, string>()

/** The site's address `response` was read from, where it is one the site serves and nothing has read its body. */
export function servedPath (response: Response): string | undefined {
  const path = served.get(response)
  return path === undefined || response.bodyUsed ? undefined : path
}

const missing = (): TypeError => new TypeError('net::ERR_FILE_NOT_FOUND')

/** Remembers that the site's answer `response` is the file at `path`. */
export function markServed (response: unknown, path: string): void {
  if (typeof response === 'object' && response !== null && (response as Response).ok) served.set(response as Response, path)
}

/** The file at `path`, a path of the realm's file system, as a response. Rejects as Chromium's request for a file that is not there. */
export async function fileResponse (deps: FileDeps, path: string, type = typeOfPath(path)): Promise<Response> {
  const own = path === USER_DATA_PATH || path.startsWith(`${USER_DATA_PATH}/`)
  const fs = deps.fs()
  if (fs === undefined) {
    // With no Node layer, the site is the one that can answer for its own files.
    const answer = own ? await deps.page(path.split('/').map(encodeURIComponent).join('/')).catch(() => undefined) : undefined
    if (answer?.ok !== true) throw missing()
    markServed(answer, path)
    return answer
  }
  let bytes: Uint8Array
  try { bytes = await fs.readFile(path) } catch { throw missing() }
  const answer = new Response(new Uint8Array(bytes), { headers: type === '' ? {} : { 'content-type': type } })
  // An element that shows or plays one of the app's own files is given the site's address for it, which answers
  // ranges; a script or a stylesheet cannot load that address, which the site redirects to a scheme its policy lets no
  // script come from.
  if (own && /^(image|video|audio)\//.test(type)) markServed(answer, path)
  return answer
}

/** The path a `file:` address names, its escapes read. As in Chromium, one with an encoded `/` or NUL names none. */
export function pathOfFileUrl (url: URL): string {
  if (/%(2f|00)/i.test(url.pathname)) throw missing()
  try { return decodeURIComponent(url.pathname) } catch { return url.pathname }
}
