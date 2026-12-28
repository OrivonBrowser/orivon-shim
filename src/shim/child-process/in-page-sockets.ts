// `inPage.sockets`, checked as the other options of in-page.ts are.

import { invalidOption } from '../arg-errors.js'
import type { PageSocket } from '../wasix/kernel/sockets/page-protocol.js'

/** `sun_path`, with its NUL. */
const MOST_PATH = 107
const MOST_SOCKETS = 16

const isSocketPath = (path: unknown): path is string => typeof path === 'string' && path.startsWith('/') && !path.includes('\0') &&
  new TextEncoder().encode(path).length <= MOST_PATH && path.slice(1).split('/').every((part) => part !== '' && part !== '.' && part !== '..')

export function socketsOption (value: unknown): readonly PageSocket[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw invalidOption('inPage.sockets', 'an instance of Array', value)
  if (value.length > MOST_SOCKETS) throw invalidOption('inPage.sockets', `a list of at most ${String(MOST_SOCKETS)}`, value)
  const sockets = value.map((entry: unknown, at): PageSocket => {
    const name = `inPage.sockets[${String(at)}]`
    if (entry === null || typeof entry !== 'object') throw invalidOption(name, 'of type object', entry)
    const { path, port } = entry as Record<string, unknown>
    if (!isSocketPath(path)) throw invalidOption(`${name}.path`, 'an absolute path of at most 107 bytes, in plain segments', path)
    if (!(port instanceof MessagePort)) throw invalidOption(`${name}.port`, 'an instance of MessagePort', port)
    return { path, port }
  })
  if (new Set(sockets.map((socket) => socket.path)).size !== sockets.length) throw invalidOption('inPage.sockets', 'a list with no path twice', value)
  return sockets.length === 0 ? undefined : sockets
}
