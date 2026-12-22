// The files of an extension as its contexts ask for them by `chrome-extension://` address: `fetch`, and the `data:`
// address an image takes. The browser has no such scheme, and the site's policy blocks its own file addresses in a
// frame, so both are read from the app's files.

import type { ExtensionFiles } from './manifest.js'

const TYPES: Readonly<Record<string, string>> = {
  html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', txt: 'text/plain',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', wasm: 'application/wasm'
}

export const typeOf = (path: string): string => TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'

export function dataAddress (files: ExtensionFiles, path: string): string | undefined {
  const bytes = files.bytes(path)
  if (bytes === undefined) return undefined
  let text = ''
  for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode(...bytes.subarray(at, at + 32768))
  return `data:${typeOf(path)};base64,${btoa(text)}`
}

/** `fetch` of `realm` that answers the extension's own addresses from its files, and every other as `own` does. */
export function fetchWith (realm: object, own: unknown, resolve: (address: string) => string | undefined, files: ExtensionFiles): (input: unknown, init?: unknown) => Promise<unknown> {
  return async (input, init) => {
    const address = typeof input === 'string' ? input : (input as { url?: string, href?: string }).url ?? (input as { href?: string }).href ?? ''
    const path = resolve(address)
    if (path === undefined) return await (own as (input: unknown, init?: unknown) => Promise<unknown>).call(realm, input, init)
    const bytes = files.bytes(path)
    if (bytes === undefined) throw new TypeError('Failed to fetch')
    const Answer = (realm as { Response?: typeof Response }).Response ?? Response
    return new Answer(bytes as BodyInit, { status: 200, headers: { 'content-type': typeOf(path), 'content-length': String(bytes.length) } })
  }
}
