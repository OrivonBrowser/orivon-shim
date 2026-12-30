// The made files as the file system uses them: what they are to `stat`, `open`, `readlink` and a listing.

import type { Call, OpenFile } from '../../types.js'
import type { ListingEntry } from '../directory.js'
import { fail } from '../errno.js'
import { Filetypes, type FullFilestat } from '../filestat.js'
import { MadeFile, bytesOf, madeStat, unreadSize } from './file.js'
import type { MadeNode } from './node.js'
import { findMade, hasFallback, isHostOnly, madeNames } from './tree.js'
import { bytesOfText } from '../../../../fs/name-bytes.js'

export { findMade, hasFallback, isHostOnly, madeNames }


/** `stat`, or with `follow` false `lstat`. Undefined where the host makes nothing there. */
export async function madeStatOf (call: Call | undefined, path: string, follow: boolean): Promise<FullFilestat | undefined> {
  // A walk of the kernel's own asks as nobody: it is told that what is the host's is a folder.
  if (call === undefined) return isHostOnly(path) ? madeStat(path, Filetypes.DIRECTORY) : undefined
  const node = await findMade(call, path)
  return node === undefined ? undefined : await statNode(call, node, path, follow)
}

async function statNode (call: Call, node: MadeNode, path: string, follow: boolean): Promise<FullFilestat | undefined> {
  if (node.kind === 'dir') return { ...madeStat(path, Filetypes.DIRECTORY), ...node.about }
  if (node.kind === 'file') return { ...madeStat(path, Filetypes.REGULAR_FILE, node.sized === true ? bytesOf(await node.read(call)).length : unreadSize(path)), ...node.about }
  // Linux says no size of the links in /proc; those of descriptors have one of their own.
  if (!follow) return { ...madeStat(path, Filetypes.SYMBOLIC_LINK, path.startsWith('/proc/') ? 0 : bytesOfText(node.target(call)).length), ...node.about?.() }
  const open = node.file?.(call)
  if (open !== undefined) return await open.stat(call)
  const next = node.through?.(call)
  return next === undefined ? undefined : await statNode(call, next, path, follow)
}

export interface MadeOpen {
  readonly path: string
  readonly flags: number
  readonly rights: bigint
  readonly write: boolean
  readonly exclusive: boolean
  readonly follow: boolean
  readonly wantsDirectory: boolean
  readonly directory: (path: string) => OpenFile
}

export function openMade (call: Call, node: MadeNode, request: MadeOpen): OpenFile {
  const { path, write } = request
  if (request.exclusive) fail('EEXIST')
  if (node.kind === 'dir') {
    if (write) fail('EISDIR')
    return request.directory(node.canonical ?? path)
  }
  if (node.kind === 'link') {
    if (!request.follow) fail(request.wantsDirectory ? 'ENOTDIR' : 'ELOOP')
    const open = node.reopen?.(request.flags, request.rights) ?? node.file?.(call)
    if (open !== undefined) return open
    const next = node.through?.(call)
    return next === undefined ? fail('ENOENT') : openMade(call, next, request)
  }
  if (request.wantsDirectory) fail('ENOTDIR')
  if (node.secret === true || (write && node.write === undefined)) fail('EACCES')
  return new MadeFile(node, call, path, request.flags, request.rights)
}

/** The names of the folder at `path` with what each is, or nothing where the host makes no folder there. */
export async function madeEntries (call: Call, path: string): Promise<ListingEntry[]> {
  const out: ListingEntry[] = []
  for (const name of await madeNames(call, path)) {
    const at = path === '/' ? `/${name}` : `${path}/${name}`
    const node = await findMade(call, at)
    if (node !== undefined) out.push({ name, path: at, filetype: node.kind === 'dir' ? Filetypes.DIRECTORY : node.kind === 'link' ? Filetypes.SYMBOLIC_LINK : Filetypes.REGULAR_FILE })
  }
  return out
}

/** Where a path goes on through a link of `/proc` that leads to a path of the program's: `cwd`, `root`, a folder held open. */
export function procLinkTarget (call: Call | undefined, path: string): string | undefined {
  const found = call === undefined ? null : /^\/proc\/(self|thread-self|\d{1,7})\/(cwd|root|fd\/(\d{1,6}))$/.exec(path)
  if (found === null || call === undefined) return undefined
  const [, who, what, fd] = found
  const process = who === 'self' || who === 'thread-self' ? call.process : call.kernel.processes.get(Number(who))
  if (process === undefined) return undefined
  if (what === 'cwd') return process.cwd
  if (what === 'root') return '/'
  const open = process.fds.get(Number(fd))?.file
  return open?.kind === 'directory' ? (open as { readonly path?: string | undefined }).path : undefined
}
