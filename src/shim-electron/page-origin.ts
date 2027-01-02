// The origin a window's page has on a desktop, for the app's own servers. Here every page of the app stands at the site's
// origin; there a page loaded from a file says `file://`, and an app's server may let in that one alone. The Node layer is
// another bundle than this folder may import, so they meet on a global: `src/shim/http/server-connection.ts` reads it.

export const PAGE_ORIGIN = Symbol.for('orivon.electron.pageOrigin')

/** The origin of a page loaded with `address`: `file://`, or the scheme and host; undefined before a load and for a page with no origin. */
export function desktopOrigin (address: string | undefined): string | undefined {
  if (address === undefined || !URL.canParse(address)) return undefined
  const { protocol, host } = new URL(address)
  return protocol === 'file:' ? 'file://' : host === '' ? undefined : `${protocol}//${host}`
}

/** Has `global` answer the origin of the app's first window, as it is when asked. */
export function tellPageOrigin (global: object, address: () => string | undefined): void {
  (global as { [PAGE_ORIGIN]?: () => string | undefined })[PAGE_ORIGIN] = () => desktopOrigin(address())
}
