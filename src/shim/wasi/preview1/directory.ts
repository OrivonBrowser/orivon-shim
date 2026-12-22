// fd_readdir: a directory's entries packed as `dirent` records, resumable
// by cookie. The cookie is an index into a snapshot taken at cookie 0.

import { type HostContext, filestatOf } from '../context.js'
import { type Op, all, fsCall } from '../effects.js'
import { Errno, errnoFor } from '../errno.js'
import { type DirectoryEntry, type ListingEntry, inodeFor } from '../fds.js'
import { linkOf, loadLinks } from '../link-resolve.js'
import { Filetype, encodeDirent, encodeUtf8, unsigned } from '../memory.js'
import { isShimFolder, rootListing } from '../root-marks.js'
import type { ImportFamily } from './family.js'
import { Rights } from './flags.js'
import { denies } from './rights.js'

function childPath (dir: DirectoryEntry, name: string): string {
  return dir.path === '.' ? name : `${dir.path}/${name}`
}

/** The names in `dir`. The root's are the marked and the met ones where the broker does not list it. */
function * namesIn (ctx: HostContext, dir: DirectoryEntry): Op<readonly string[]> {
  if (dir.path !== '.') return yield * fsCall<readonly string[]>('readdir', dir.path)
  const { listed, names } = yield * rootListing(ctx.rootListable)
  ctx.rootListable = listed
  return listed ? names : [...new Set([...names, ...ctx.metAtRoot])].sort()
}

/** An entry's type, or unknown where the broker will not describe it; undefined when it has gone. */
function * typeOf (ctx: HostContext, path: string): Op<number | undefined> {
  try {
    const stat = yield * ctx.statIfExists(path)
    if (stat === undefined) return undefined
    return (yield * linkOf(path, stat)) !== undefined ? Filetype.SYMBOLIC_LINK : filestatOf(path, stat).filetype
  } catch (error) {
    if (errnoFor(error) !== Errno.ACCES && errnoFor(error) !== Errno.PERM) throw error
    return Filetype.UNKNOWN
  }
}

/** `.` and `..` first when `listsItself`, then each name with its type from a stat. */
function * snapshot (ctx: HostContext, dir: DirectoryEntry, listsItself: boolean): Op<readonly ListingEntry[]> {
  yield * loadLinks()
  const names = (yield * namesIn(ctx, dir)).filter((name) => !isShimFolder(childPath(dir, name)))
  const entries: ListingEntry[] = listsItself
    ? [
        { name: '.', filetype: Filetype.DIRECTORY, ino: inodeFor(dir.path) },
        { name: '..', filetype: Filetype.DIRECTORY, ino: 0n }
      ]
    : []
  const children = yield * all(names.map(function * (name): Op<ListingEntry | undefined> {
    const path = childPath(dir, name)
    const filetype = yield * typeOf(ctx, path)
    return filetype === undefined ? undefined : { name, filetype, ino: inodeFor(path) }
  }))
  return [...entries, ...children.filter((child): child is ListingEntry => child !== undefined)]
}

export function directoryFunctions (ctx: HostContext, listsItself: boolean): ImportFamily {
  return {
    sync: {},
    ops: {
      * fd_readdir (fd: number, rawBufPtr: number, rawBufLen: number, cookie: bigint, bufUsedPtr: number) {
        const bufPtr = unsigned(rawBufPtr)
        const bufLen = unsigned(rawBufLen)
        const dir = ctx.fds.get(fd)
        if (dir === undefined) return Errno.BADF
        if (dir.kind !== 'directory') return Errno.NOTDIR
        if (denies(dir, Rights.FD_READDIR)) return Errno.NOTCAPABLE
        if (cookie === 0n || dir.listing === undefined) dir.listing = yield * snapshot(ctx, dir, listsItself)
        const listing = dir.listing
        // A record cut off by the end of the buffer is still written: filling
        // the buffer exactly is how wasi-libc knows to call again with a larger one.
        let used = 0
        // The cookie is a u64 that reaches JavaScript as a signed i64.
        const start = BigInt.asUintN(64, cookie)
        for (let index = start < BigInt(listing.length) ? Number(start) : listing.length; index < listing.length && used < bufLen; index++) {
          const entry = listing[index] as ListingEntry
          const record = encodeDirent(BigInt(index + 1), entry.ino, encodeUtf8(entry.name), entry.filetype)
          const take = Math.min(record.length, bufLen - used)
          ctx.memory.bytes(bufPtr + used, take).set(record.subarray(0, take))
          used += take
        }
        ctx.memory.u32(bufUsedPtr, used)
        return Errno.SUCCESS
      }
    }
  }
}
