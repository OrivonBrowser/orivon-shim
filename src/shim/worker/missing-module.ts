// The import of a forked module or a thread's script. The browser says only that it could not fetch it; where nothing is
// served at the address, the child fails with Node's error for a file that is not there.

import { VIRTUAL_ROOT } from '../virtual-root.js'

export async function loadModule (url: string, load: (url: string) => Promise<unknown>): Promise<void> {
  try {
    await load(url)
  } catch (error) {
    // The module ran and threw: its own error stands.
    const response = await fetch(url).catch(() => undefined)
    if (response === undefined || (response.ok && !(response.headers.get('content-type') ?? '').includes('text/html'))) throw error
    const { pathname } = new URL(url)
    const file = pathname.startsWith(`${VIRTUAL_ROOT}/`) ? pathname : `${VIRTUAL_ROOT}${pathname}`
    throw Object.assign(new Error(`Cannot find module '${decodeURIComponent(file)}'`), { code: 'MODULE_NOT_FOUND', requireStack: [] })
  }
}
