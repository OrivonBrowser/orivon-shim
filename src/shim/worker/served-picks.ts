// The page's end of a Worker's calls on a file or folder the person picked. The pick's handles and the table of stand-in
// paths (../../shim-electron/picked-paths.ts) live in the page that ran the dialog, so a forked child or a worker thread
// names the pick by its id and the call is made here (../fs/picked-elsewhere.ts is the other end). A server that is itself
// a Worker asks the one above it for a pick it does not have, and a child host asks the page (./picked-link.ts).

import { PICKED_ROOT, resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { PICKS, type PickCalls } from './symbols.js'

/** What a Worker may call on each kind of pick. */
const DIRECTORY: ReadonlySet<string> = new Set(['stat', 'readdir', 'mkdir', 'rm', 'rmdir', 'rename', 'readFile', 'writeFile', 'open', 'watch'])
const FILE: ReadonlySet<string> = new Set(['stat', 'read', 'write', 'truncate', 'sync'])

export async function servePicked (orivon: object, member: string, [id, ...args]: readonly unknown[], picks?: PickCalls): Promise<unknown> {
  const found = resolvePickedPath(`${PICKED_ROOT}/${String(id)}`)
  if (found?.status !== 'pick') {
    const above = (orivon as { [PICKS]?: PickCalls })[PICKS] ?? picks
    if (above !== undefined) return await above(String(id), member, args)
    throw Object.assign(new Error('the pick is gone'), { code: 'notFound', platformCode: 'ENOENT' })
  }
  const { entry } = found
  if (member === 'kind') return entry.kind === 'file' ? { kind: 'file', name: entry.name } : { kind: 'directory' }
  const handle = entry.handle as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>
  const call = (entry.kind === 'file' ? FILE : DIRECTORY).has(member) ? handle[member] : undefined
  if (typeof call !== 'function') throw new TypeError(`the pick has no method ${member}`)
  return await call.apply(handle, args)
}
