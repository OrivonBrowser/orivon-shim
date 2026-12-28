// Where a native addon's WebAssembly build is, for the `.node` path an app
// asks for: beside it on the app's origin, under the three names the build
// tools produce. The `.node` file itself is never fetched: machine code
// does not run here (ADR-0040).

import { VIRTUAL_ROOT } from '../virtual-root.js'

export const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const

/**
 * The addon's path on the app's origin, from the path or URL it was asked
 * for: `file:` and same-origin URLs give their path, and `.`/`..` segments
 * are resolved. A path below the app's folder, as `__dirname` and `createRequire`
 * give it, is served from the origin's root. Undefined for another origin, and
 * for any scheme but `file:`, `http:` and `https:`.
 */
export function addonPath (filename: string, origin: string): string | undefined {
  const url = /^[a-z][a-z0-9+.-]*:/i.test(filename) ? new URL(filename) : new URL(filename.startsWith('/') ? filename : `/${filename}`, origin)
  if (url.protocol !== 'file:' && ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== new URL(origin).origin)) return undefined
  const path = url.pathname.startsWith(`${VIRTUAL_ROOT}/`) ? url.pathname.slice(VIRTUAL_ROOT.length) : url.pathname
  // Two slashes at the start of an address name a host.
  return path.replace(/^\/+/, '/')
}

/** `file.node` -> `file.node.wasm`, `file.wasm` (emnapi), `file.wasm32-wasi.wasm` (napi-rs), for a path `addonPath` answered. */
export function urlsAt (path: string, origin: string): string[] {
  const url = new URL(path, origin)
  if (url.origin !== new URL(origin).origin) return []
  const exact = url.href
  const stem = exact.endsWith('.node') ? exact.slice(0, -'.node'.length) : exact
  return [...new Set([`${exact}.wasm`, `${stem}.wasm`, `${stem}.wasm32-wasi.wasm`])]
}

export function addonUrls (filename: string, origin: string): string[] {
  const path = addonPath(filename, origin)
  return path === undefined ? [] : urlsAt(path, origin)
}

export function isWasm (bytes: Uint8Array): boolean {
  return WASM_MAGIC.every((byte, index) => bytes[index] === byte)
}
