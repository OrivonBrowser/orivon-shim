// The file a page's own address stands for. A bundled app's `import.meta.url` is where its script is served, not a
// `file:` URL, so an address of the page's own origin is read as the file at its path below the app's folder. A path made
// this way is remembered with its address, so `fork` and `new Worker` given the path load what is served there, query
// and all. Those addresses may come from data (a request's path), so only the latest are kept, and none takes the place
// of one the build registered.

import { VIRTUAL_ROOT } from '../virtual-root.js'

/** The key of the map from a file path to the address it is served at, shared by every copy of the shim in a realm. */
const SERVED = Symbol.for('orivon.shim.served')

/** The key of the map of those a conversion made, apart from the build's own. */
const CONVERTED = Symbol.for('orivon.shim.converted')

/** How many conversions are remembered: far more scripts than an app starts, at little memory. */
const CONVERTED_KEPT = 256

type Scope = { [SERVED]?: Map<string, string>, [CONVERTED]?: Map<string, string> }

/** The address the file at `path` is served at, where one is known. */
export function servedAddress (path: string): string | undefined {
  const scope = globalThis as unknown as Scope
  return scope[SERVED]?.get(path) ?? scope[CONVERTED]?.get(path)
}

/** Every file path this realm knows the address of, to hand to a realm that does not run the app's bundle. */
export function servedAddresses (): Array<[string, string]> {
  const scope = globalThis as unknown as Scope
  return [...new Map([...scope[CONVERTED] ?? [], ...scope[SERVED] ?? []])]
}

/** Takes the paths another realm knows the address of. */
export function addServedAddresses (entries: ReadonlyArray<readonly [string, string]>): void {
  const scope = globalThis as unknown as Scope
  for (const [path, address] of entries) (scope[SERVED] ??= new Map()).set(path, address)
}

/** True for an `http:` or `https:` address of the page's own origin. */
export function isOwnAddress (url: { readonly protocol: string, readonly href: string }): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin
  return origin !== undefined && new URL(url.href).origin === origin
}

/** The encoded path below the app's folder that the address's path names. A path already below it stays as it is. */
export function appPathname (url: { readonly pathname: string, readonly href: string }): string {
  const pathname = url.pathname
  if (pathname === VIRTUAL_ROOT || pathname.startsWith(`${VIRTUAL_ROOT}/`)) return pathname
  const under = `${VIRTUAL_ROOT}${pathname}`
  // Node refuses a path with an encoded slash, so there is nothing to remember for one.
  if (/%2f/i.test(under)) return under
  let path = under
  try { path = decodeURIComponent(under) } catch {}
  remember(path, url.href)
  return under
}

function remember (path: string, address: string): void {
  const kept = ((globalThis as unknown as Scope)[CONVERTED] ??= new Map())
  // The one used latest goes to the end, and the first of the others is dropped.
  kept.delete(path)
  kept.set(path, address)
  if (kept.size > CONVERTED_KEPT) kept.delete(kept.keys().next().value!)
}
