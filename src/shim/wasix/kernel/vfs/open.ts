// `open`: which orivon.fs flags a program's flags become, chosen so that an ordinary open is one call. A file that was
// only read is looked at through its handle, which answers the `fstat` that usually follows.

import type { FileStat } from '../../../../contracts/handles.js'
import { inodeFor } from '../../../wasi/fds.js'
import { Oflags } from '../../../wasi/preview1/flags.js'
import type { Call, OpenFile } from '../types.js'
import { DeviceFile } from './devices.js'
import { DIRECTORY_RIGHTS } from './directory.js'
import { fail, isErrno } from './errno.js'
import { BytesFile, RegularFile, type Seen } from './file.js'
import type { PooledHandle } from './handles.js'
import { ask, statIfPresent } from './host.js'
import { intoExpected } from './names.js'
import { Right } from './positioned.js'
import type { Found, Vfs } from './vfs.js'

/** What a file just made or emptied looks like, which a link's own file looks like too. */
const EMPTIED: FileStat = { isFile: true, isDirectory: false, size: 0, mtimeMs: 0 }

export interface OpenRequest {
  readonly base: string
  readonly path: string
  /** `LOOKUPFLAGS_SYMLINK_FOLLOW`: the C library leaves it out for `O_NOFOLLOW`. */
  readonly follow: boolean
  readonly oflags: number
  readonly rights: bigint
  readonly fdflags: number
}

export async function openPath (vfs: Vfs, call: Call | undefined, request: OpenRequest): Promise<OpenFile> {
  const exclusive = (request.oflags & Oflags.CREAT) !== 0 && (request.oflags & Oflags.EXCL) !== 0
  const follow = request.follow && !exclusive
  return await vfs.at(request.base, request.path, follow, async (found) => {
    const file = await openFound(vfs, call, request, found, follow)
    // A regular file told the others as it was opened; anything else that is there is news as well.
    if (file !== undefined && !(file instanceof RegularFile)) vfs.fresh.heard()
    return file ?? await openPath(vfs, call, request)
  })
}

/** Undefined when the file turned out to be a link to follow. */
async function openFound (vfs: Vfs, call: Call | undefined, request: OpenRequest, found: Found, follow: boolean): Promise<OpenFile | undefined> {
  const { oflags, fdflags } = request
  const { place, path, trailingSlash } = found
  const creat = (oflags & Oflags.CREAT) !== 0
  const exclusive = creat && (oflags & Oflags.EXCL) !== 0
  const trunc = (oflags & Oflags.TRUNC) !== 0
  const wantsDirectory = (oflags & Oflags.DIRECTORY) !== 0 || trailingSlash
  const rights = request.rights & DIRECTORY_RIGHTS
  const write = (rights & Right.FD_WRITE) !== 0n || trunc
  const read = (rights & Right.FD_READ) !== 0n || !write

  const directory = (): OpenFile => {
    if (exclusive) fail('EEXIST')
    if (write) fail('EISDIR')
    return vfs.openDirectory(path, fdflags)
  }
  /** What is there is no folder. */
  const notDirectory = (): void => {
    if (wantsDirectory) fail('ENOTDIR')
    if (exclusive) fail('EEXIST')
  }

  switch (place.kind) {
    case 'virtual': return directory()
    case 'device': {
      notDirectory()
      const fd = place.name === 'stdin' ? 0 : place.name === 'stdout' ? 1 : place.name === 'stderr' ? 2 : undefined
      if (fd !== undefined) return call?.process.fds.need(fd).file ?? fail('ENXIO')
      if (place.name === 'tty') return terminalOf(call)
      return new DeviceFile(place.name, fdflags, rights)
    }
    case 'descriptor': {
      const descriptor = call?.process.fds.get(place.fd) ?? fail('ENOENT')
      return descriptor.file
    }
    case 'exe': {
      notDirectory()
      if (write) fail('EACCES')
      return new BytesFile(call?.process.program.bytes ?? fail('ENOENT'), inodeFor(path), fdflags, rights)
    }
    case 'none': return fail('ENOENT')
    case 'memory': {
      const memory = vfs.memory(place)
      let node = memory.find(place.key)
      if (node === undefined) {
        if (!creat) memory.need(place.key)
        if (wantsDirectory) fail(creat ? 'EISDIR' : 'ENOENT')
        node = memory.create(place.key)
      } else if (node.kind === 'directory') {
        return directory()
      } else {
        notDirectory()
        // The last link is followed by the walk, so one found here is one that may not be.
        if (node.kind === 'link') fail('ELOOP')
        if (trunc) memory.resize(node, 0)
      }
      return memory.open(node, fdflags, rights)
    }
  }

  const { key } = place
  if (key === '.') return directory()
  if (trailingSlash && creat) fail('EISDIR')

  if (!follow) {
    const stat = await statIfPresent(vfs.fs, key)
    if (stat !== undefined && await vfs.links.targetOf(key, stat) !== undefined) {
      if (exclusive) fail('EEXIST')
      fail(wantsDirectory ? 'ENOTDIR' : 'ELOOP')
    }
  }

  if (wantsDirectory) {
    const stat = await statIfPresent(vfs.fs, key)
    if (stat === undefined) return place.expected === true ? directory() : fail('ENOENT')
    if (follow && await vfs.links.targetOf(key, stat) !== undefined) return undefined
    if (!stat.isDirectory) fail('ENOTDIR')
    return directory()
  }

  const served = await vfs.servedAt(path, key, call)
  if (served !== undefined) {
    // The site's files are read and never changed through a program.
    if (exclusive) fail('EEXIST')
    if (write) fail('EROFS')
    return new BytesFile(served, inodeFor(path), fdflags, rights)
  }

  let existed = false
  const open = async (flags: string): Promise<PooledHandle> => await vfs.handles.open(key, flags)
  const create = async (flags: string): Promise<PooledHandle> => {
    const made = await intoExpected(vfs, path, async () => await open(flags))
    await vfs.rootNames.made(key)
    return made
  }
  let handle: PooledHandle
  if (exclusive) {
    handle = await create(read ? 'wx+' : 'wx')
  } else if (creat && trunc) {
    handle = await create(read ? 'w+' : 'w')
  } else {
    existed = true
    try {
      handle = await open(write ? 'r+' : 'r')
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error
      if (!creat) return place.expected === true ? directory() : fail('ENOENT')
      existed = false
      try {
        handle = await create(read ? 'wx+' : 'wx')
      } catch (raced) {
        if (!isErrno(raced, 'EEXIST')) throw raced
        existed = true
        handle = await open(write ? 'r+' : 'r')
      }
    }
  }

  let seen: Seen | undefined
  try {
    // `w` emptied what may be a link another program made, which changes nothing there: its target is what was asked for.
    if (creat && trunc && !exclusive && follow && await vfs.links.targetOf(key, EMPTIED) !== undefined) {
      await handle.close()
      return undefined
    }
    if (existed) {
      const left = vfs.fresh.stamp(vfs.nodes.find(key)?.changes ?? 0)
      const stat = await ask(async () => await handle.stat())
      if (stat.isDirectory) {
        await handle.close()
        return directory()
      }
      if (follow && await vfs.links.targetOf(key, stat) !== undefined) {
        await handle.close()
        return undefined
      }
      if (!trunc) seen = { stat, stamp: vfs.fresh.arrived(left) }
    }
    handle.adopt(vfs.nodes.of(key))
    if (trunc && !existed) vfs.nodes.of(key).changes++
    if (existed) {
      if (trunc) {
        await ask(async () => { await handle.truncate(0) })
        vfs.nodes.of(key).changes++
        seen = undefined
      }
      vfs.rootNames.meet(key)
    }
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
  // What opening found is news to the other open files.
  if (seen === undefined) vfs.fresh.heard()
  return new RegularFile(handle, vfs.nodes.of(key), fdflags, rights, vfs.fresh, seen)
}

/** `/dev/tty`: the terminal where the program has one, and otherwise its output, so what it writes there is seen. */
function terminalOf (call: Call | undefined): OpenFile {
  if (call === undefined) return fail('ENXIO')
  const standard = [0, 1, 2].map((fd) => call.process.fds.get(fd)?.file)
  return standard.find((file) => file?.kind === 'terminal') ?? call.process.fds.need(1).file
}
