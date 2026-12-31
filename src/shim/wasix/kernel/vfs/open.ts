// `open`: which orivon.fs flags a program's flags become, chosen so that an ordinary open is one call. A file that was
// only read is looked at through its handle, which answers the `fstat` that usually follows.

import { openControlling, openMaster, openSlave } from '../pty/registry.js'
import type { FileStat } from '../../../../contracts/handles.js'
import { inodeFor } from '../../../wasi/fds.js'
import { Oflags } from '../../../wasi/preview1/flags.js'
import { diskName } from '../../../fs/disk-names.js'
import { servedAt } from '../../../fs/link-store.js'
import { IN } from '../events/masks.js'
import { isPickedPath } from '../picked/place.js'
import { allows, MAY } from '../meta/access.js'
import { takeMode } from '../meta/create.js'
import { needWrite } from '../meta/permission.js'
import { keepCreated, newAt, recordAt, recordFor } from '../meta/record.js'
import type { Call, OpenFile } from '../types.js'
import { DeviceFile } from './devices.js'
import { DIRECTORY_RIGHTS } from './directory.js'
import { fail, isErrno } from './errno.js'
import { Filetypes } from './filestat.js'
import { openFifo } from './fifo.js'
import { BytesFile, type First, FIRST_READ, RegularFile, type Seen, ShippedFile } from './file.js'
import { linkAt } from './links.js'
import { findMade, hasFallback, madeStatOf, openMade } from './made/index.js'
import { type Followed, isGone, noteOpenedAt, noteReopened, originOfOpen, presentPath } from './made/opened.js'
import { MemoryFile } from './memory.js'
import type { PooledHandle } from './handles.js'
import { ask, statIfPresent } from './host.js'
import { afterStores, inOrder, toldResized } from './mapped.js'
import { intoExpected } from './names.js'
import type { Stamp } from './fresh.js'
import { changed } from './nodes.js'
import { eventPath, DEVICE_LINKS, placeOf } from './places.js'
import { PathFile } from './path-file.js'
import { Positioned, Right } from './positioned.js'
import { isSocketFile, mayBeSocket } from './socket-files.js'
import { isRunning } from './started-from.js'
import { steadyNow, tellOthers } from '../../../fs/notices.js'
import { HIDDEN_PREFIX, type Found, join, type Vfs } from './vfs.js'
import { SHIPPED_MS } from '../programs/format.js'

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
  /** The kernel's own, for a call that names a file: no watch hears of the open or the close. */
  readonly silent?: true
}

export async function openPath (vfs: Vfs, call: Call | undefined, request: OpenRequest): Promise<OpenFile> {
  const exclusive = (request.oflags & Oflags.CREAT) !== 0 && (request.oflags & Oflags.EXCL) !== 0
  const follow = request.follow && !exclusive
  return await vfs.at(request.base, request.path, follow, async (found) => {
    const made = { created: false }
    const file = await openFound(vfs, call, request, found, follow, made)
    // A regular file told the others as it was opened; anything else that is there is news as well.
    if (file !== undefined && !(file instanceof RegularFile)) vfs.fresh.heard()
    if (file !== undefined) {
      noteOpened(vfs, file, found, request, made.created)
      noteOpenedAt(file, namedByPid(found.path, call), followed(vfs, file, found.place))
    }
    return file ?? await openPath(vfs, call, request)
  }, call)
}

/**
 * A file the site ships, opened to be read, in this turn: undefined where anything else is asked, or the store has to say what
 * is there. A program that loads its modules opens hundreds of them one after another.
 */
export function openShipped (vfs: Vfs, call: Call, request: OpenRequest): OpenFile | undefined {
  const rights = request.rights & DIRECTORY_RIGHTS
  if (request.oflags !== 0 || (rights & Right.FD_WRITE) !== 0n) return undefined
  const stat = vfs.glance(request.base, request.path, call)
  if (stat?.filetype !== Filetypes.REGULAR_FILE) return undefined
  const path = request.path.startsWith('/') ? request.path : join(request.base, request.path)
  const place = placeOf(path)
  const bytes = place.kind === 'files' ? vfs.shippedBytes(place.key) : undefined
  if (place.kind !== 'files' || bytes === undefined || !allows(stat, MAY.READ)) return undefined
  const { size, mode } = stat
  const file = new ShippedFile(bytes, { size: Number(size), isFile: true, isDirectory: false, mtimeMs: SHIPPED_MS, uid: 0, ...(mode === undefined ? {} : { mode }) }, vfs.nodes.of(place.key), vfs.nodes, request.fdflags, rights, vfs.fresh, vfs.late)
  file.sharedFile = vfs.sharedFiles()?.places.get(diskName(place.key))
  noteOpened(vfs, file, { place }, request, false)
  noteOpenedAt(file, path, followed(vfs, file, place))
  return file
}

/** What is open in `/proc/self` is the process's own, whoever looks. */
function namedByPid (path: string, call: Call | undefined): string {
  if (call === undefined || !path.startsWith('/proc/')) return path
  const pid = String(call.process.pid)
  return path.replace(/^\/proc\/self(?=\/|$)/, `/proc/${pid}`).replace(/^\/proc\/thread-self(?=\/|$)/, `/proc/${pid}/task/${String(call.thread.tid)}`)
}

/** What a rename changes of the path, where the file's place is a name in a store. */
function followed (vfs: Vfs, file: OpenFile, place: Found['place']): Followed | undefined {
  const now = vfs.events.follow(file)
  if (now === undefined || (place.kind !== 'files' && place.kind !== 'memory') || place.key === '' || place.key === '.') return undefined
  return { root: now().slice(0, -place.key.length), key: place.key, now }
}

/** Gives the file events what was opened, so its reads, writes and close are told. */
function noteOpened (vfs: Vfs, file: OpenFile, { place }: Pick<Found, 'place'>, request: OpenRequest, created: boolean): void {
  const path = eventPath(place)
  if (path === undefined || (file.kind !== 'file' && file.kind !== 'directory')) return
  const written = ((request.rights & DIRECTORY_RIGHTS & Right.FD_WRITE) !== 0n || (request.oflags & Oflags.TRUNC) !== 0) && file.kind === 'file'
  vfs.events.opened(file, path, file.kind === 'directory', written, request.silent)
  if (file instanceof Positioned) file.onUse = (mask) => { vfs.events.used(file, mask) }
  // Linux empties a file after it has opened it, and tells both in that order.
  if ((request.oflags & Oflags.TRUNC) !== 0 && !created && file.kind === 'file') vfs.events.used(file, IN.MODIFY)
}

/**
 * What `open` of a descriptor's path makes of `held`: a file is opened anew, with a position, an access and flags of its own, by the name
 * it has now or, once it has none, on the bytes that are still there. Anything else is the one that is open.
 */
export async function openAgain (vfs: Vfs, call: Call, held: OpenFile, request: OpenRequest): Promise<OpenFile> {
  const { fdflags } = request
  const rights = request.rights & DIRECTORY_RIGHTS
  if (held.kind === 'file' && (request.oflags & Oflags.DIRECTORY) !== 0) fail('ENOTDIR')
  if (held instanceof PathFile) {
    // It only names the file, which is opened now; a link it names is not followed.
    const origin = originOfOpen(held)
    if (origin === undefined) return held
    if (held.target !== undefined) fail('ELOOP')
    return await openPath(vfs, call, { ...request, base: '/', path: presentPath(origin), follow: true, oflags: request.oflags & ~(Oflags.CREAT | Oflags.EXCL) })
  }
  if (!(held instanceof Positioned)) return held
  const trunc = (request.oflags & Oflags.TRUNC) !== 0
  let again: Positioned
  if (held instanceof MemoryFile) again = held.again(fdflags, rights)
  else {
    const origin = originOfOpen(held)
    if (origin !== undefined && !isGone(origin) && !(held instanceof RegularFile && held.node.unnamed === true)) {
      const named = await openPath(vfs, call, { ...request, base: '/', path: presentPath(origin), follow: true, oflags: request.oflags & ~(Oflags.CREAT | Oflags.EXCL) })
        .catch((error: unknown) => { if (isErrno(error, 'ENOENT')) return undefined; throw error })
      if (named !== undefined) return named
    }
    if (!(held instanceof RegularFile)) return held
    // The handle is the one that was opened: what it may not do, no other may once the name is gone.
    if (((rights & Right.FD_WRITE) !== 0n || trunc) && !held.writable) fail('EACCES')
    if ((rights & Right.FD_READ) !== 0n && !held.readable) fail('EACCES')
    again = held.again(fdflags, rights)
  }
  noteReopened(again, held)
  if (trunc) await again.setSize(0)
  return again
}

/** Undefined when the file turned out to be a link to follow. */
async function openFound (vfs: Vfs, call: Call | undefined, request: OpenRequest, found: Found, follow: boolean, outcome: { created: boolean }): Promise<OpenFile | undefined> {
  const { oflags, fdflags } = request
  const { place, path, trailingSlash } = found
  const creat = (oflags & Oflags.CREAT) !== 0
  const exclusive = creat && (oflags & Oflags.EXCL) !== 0
  const trunc = (oflags & Oflags.TRUNC) !== 0
  const wantsDirectory = (oflags & Oflags.DIRECTORY) !== 0 || trailingSlash
  const rights = request.rights & DIRECTORY_RIGHTS
  const write = (rights & Right.FD_WRITE) !== 0n || trunc
  const read = (rights & Right.FD_READ) !== 0n || !write

  const directory = async (): Promise<OpenFile> => {
    if (exclusive) fail('EEXIST')
    // Linux opens no folder that was asked to be made, even to read it.
    if (write || creat) fail('EISDIR')
    // A folder opened to be listed: one that may not be read is refused.
    if ((rights & Right.FD_READ) !== 0n) {
      const at = await vfs.stat('/', path, true, call)
      if (!allows(at, MAY.READ)) fail('EACCES')
    }
    return vfs.openDirectory(path, fdflags)
  }
  const asked = (): number => (read ? MAY.READ : 0) | (write ? MAY.WRITE : 0)
  /** The mode of what this open makes; taken here so that it is never left for a later one. */
  const mode = creat && call !== undefined ? takeMode(call, 0o666) : 0o644
  /** What is there is no folder. */
  const notDirectory = (): void => {
    if (wantsDirectory) fail('ENOTDIR')
    if (exclusive) fail('EEXIST')
  }

  const fifo = vfs.fifos.at(place)
  if (fifo !== undefined) {
    notDirectory()
    // `O_TRUNC` asks nothing of a FIFO, so it opens no second end.
    return await openFifo(fifo, call ?? fail('ENXIO'), read, (rights & Right.FD_WRITE) !== 0n, fdflags)
  }

  const madeRequest = { path, flags: fdflags, rights, write, exclusive, follow: request.follow, wantsDirectory, directory: (at: string) => vfs.openDirectory(at, fdflags) }

  // A link reached here was not to be followed.
  if (DEVICE_LINKS.has(path)) {
    if (exclusive) fail('EEXIST')
    fail(wantsDirectory ? 'ENOTDIR' : 'ELOOP')
  }

  switch (place.kind) {
    case 'virtual': return await directory()
    case 'made': {
      if (call === undefined) return fail('ENXIO')
      const node = await findMade(call, path)
      if (node === undefined) return fail(creat && path.startsWith('/sys/') && await madeStatOf(call, path.slice(0, path.lastIndexOf('/')), true) !== undefined ? 'EROFS' : 'ENOENT')
      const held = node.kind === 'link' && node.reopen === undefined && request.follow && !exclusive ? node.file?.(call) : undefined
      return held === undefined ? openMade(call, node, madeRequest) : await openAgain(vfs, call, held, request)
    }
    case 'device': {
      notDirectory()
      if (place.name === 'tty') return terminalOf(call, fdflags)
      return new DeviceFile(place.name, fdflags, rights)
    }
    case 'pty': {
      notDirectory()
      if (call === undefined) return fail('ENXIO')
      return place.number === undefined ? openMaster(call, fdflags) : openSlave(call, place.number, fdflags)
    }
    case 'descriptor': {
      const descriptor = call?.fds.get(place.fd) ?? fail('ENOENT')
      if (exclusive) fail('EEXIST')
      return await openAgain(vfs, call as Call, descriptor.file, request)
    }
    case 'none': return fail('ENOENT')
    case 'mqueue': {
      if (place.name === '') return directory()
      notDirectory()
      if (write) fail('EACCES')
      return new BytesFile(vfs.queues?.status(place.name) ?? fail('ENOENT'), inodeFor(path), fdflags, rights)
    }
    case 'memory': {
      const memory = vfs.memory(place)
      let node = memory.find(place.key)
      if (node === undefined) {
        if (!creat) memory.need(place.key)
        if (wantsDirectory) fail(creat ? 'EISDIR' : 'ENOENT')
        await needWrite((at) => vfs.memory(at), path)
        node = memory.create(place.key)
        if (mode !== 0o644) node.mode = mode
        outcome.created = true
        vfs.events.created(eventPath(place) as string, false)
      } else if (node.kind === 'directory') {
        return await directory()
      } else {
        notDirectory()
        // The last link is followed by the walk, so one found here is one that may not be.
        if (node.kind === 'link') fail('ELOOP')
        if (node.kind === 'file' && node.socket === true) fail('ENXIO')
        // Its own rights and no truncation: `O_TRUNC` means nothing on a device.
        if (node.kind === 'file' && node.device !== undefined) return node.device.open(fdflags)
        if (node.mode !== undefined && !allows({ mode: node.mode, filetype: Filetypes.REGULAR_FILE }, asked())) fail('EACCES')
        if (trunc) {
          const emptied = node
          await inOrder(emptied, async () => { memory.resize(emptied, 0); toldResized(emptied, 0) })
        }
      }
      return memory.open(node, fdflags, rights)
    }
  }

  const { key } = place
  if (key === '.') return await directory()
  await vfs.lookAbove(path, key)
  if (trailingSlash && creat) {
    // `file/.` is looked through before anything is made, `file/` is not.
    if (found.lastPart === '.' && !((await statIfPresent(vfs.fs, key) ?? fail('ENOENT')).isDirectory)) fail('ENOTDIR')
    fail('EISDIR')
  }
  if (vfs.nodes.find(key)?.socket === true && await statIfPresent(vfs.fs, key) !== undefined) fail(exclusive ? 'EEXIST' : wantsDirectory ? 'ENOTDIR' : 'ENXIO')

  // An exclusive create is refused by the store itself where anything, a link's own file too, has the name.
  if (!follow && !exclusive) {
    const stat = await statIfPresent(vfs.fs, key)
    if (stat !== undefined && await vfs.links.targetOf(key, stat) !== undefined) {
      fail(wantsDirectory ? 'ENOTDIR' : 'ELOOP')
    }
  }

  if (wantsDirectory) {
    const stat = await statIfPresent(vfs.fs, key)
    if (stat === undefined) {
      // A folder the host makes behind the site's files, which its listing names, opens like one of them.
      const made = call !== undefined && hasFallback(path) ? await findMade(call, path) : undefined
      return place.expected === true || made?.kind === 'dir' || vfs.served?.isFolder(key) === true ? await directory() : fail('ENOENT')
    }
    if (follow && await vfs.links.targetOf(key, stat) !== undefined) return undefined
    if (!stat.isDirectory) fail('ENOTDIR')
    return await directory()
  }

  if (call !== undefined && hasFallback(path) && await statIfPresent(vfs.fs, key) === undefined) {
    const node = await findMade(call, path)
    if (node !== undefined) return openMade(call, node, madeRequest)
  }

  // A program that writes its own file at one of the packaged paths gets it, as before there were any.
  const served = await vfs.servedAt(path, key, call, !creat || await vfs.isBrought(path, key, call))
  if (served !== undefined) {
    // The site's files are read and never changed through a program.
    if (exclusive) fail('EEXIST')
    if (write) fail('EACCES')
    return new BytesFile(served, inodeFor(path), fdflags, rights, async () => await vfs.stat('/', path, true, call))
  }

  const kept = exclusive || servedAt(key) ? undefined : (await recordFor(key))?.mode
  if (kept !== undefined && !allows({ mode: kept, filetype: Filetypes.REGULAR_FILE }, asked())) {
    const there = await statIfPresent(vfs.fs, key)
    // That a folder is not opened to be written comes before what its mode says.
    if (there !== undefined) fail(there.isDirectory && (write || creat) ? 'EISDIR' : 'EACCES')
  }
  if (write && !exclusive && call !== undefined) {
    const node = vfs.nodes.find(key)
    if (node !== undefined && isRunning(call.kernel, node) && await statIfPresent(vfs.fs, key) !== undefined) fail('ETXTBSY')
  }
  // A mode other than the usual one is kept only of a file this open makes.
  const keepMode = creat && mode !== 0o644 && (exclusive || await statIfPresent(vfs.fs, key) === undefined)

  // Where nothing was, a `w` open makes a file of its own and empties no link.
  const nothingThere = creat && trunc && vfs.absent(key)
  let existed = false
  const open = async (flags: string): Promise<PooledHandle> => await vfs.handles.open(key, flags)
  const create = async (flags: string): Promise<PooledHandle> => {
    // `w` does not say whether it made the file, so that is looked at first, while something watches or is kept at the name. Who watches elsewhere is told what is known without a call.
    const there = flags.startsWith('w') && !flags.includes('x') && (vfs.present(key) || ((vfs.events.watching || recordAt(key)) && await statIfPresent(vfs.fs, key) !== undefined))
    await needWrite((at) => vfs.memory(at), path)
    const made = await intoExpected(vfs, path, async () => await open(flags))
    if (there) {
      vfs.rootNames.meet(key)
      tellOthers(key)
    } else {
      await vfs.rootNames.made(key)
      newAt(key)
      outcome.created = true
      vfs.events.created(eventPath(place) as string, false)
    }
    return made
  }
  let handle: PooledHandle
  const opened = steadyNow()
  let began: Stamp | undefined
  let before = false
  if (exclusive) {
    handle = await create(read ? 'wx+' : 'wx')
  } else if (creat && trunc) {
    // A link's own file is empty: one that holds bytes just before it is opened is none, and the store need not be asked about it once it is emptied.
    // Not asked of a name nothing is known to be at: that would be one call more for each file that is made.
    if (follow && vfs.wasSeen(key)) before = await statIfPresent(vfs.fs, key).then((stat) => stat?.isFile === true && stat.size > 0, () => false)
    handle = await afterStores(vfs.nodes.find(key), 0, Infinity, async () => {
      const made = await create(read ? 'w+' : 'w')
      // `w` empties what another program may have made meanwhile, which a mapping of it has to hear: now, for a thread may make
      // the file long again and store in it before this open has answered.
      toldResized(vfs.nodes.find(key), 0)
      return made
    })
  } else {
    existed = true
    // Its first bytes may be asked for with the open itself (fs/named-fs.ts): what is written from here on is newer than those.
    began = vfs.fresh.stamp(vfs.nodes.changesOf(key))
    try {
      // A file known not to be there is made at once; one that somebody has made since is opened as any other.
      const first = creat && vfs.absent(key) ? await create(read ? 'wx+' : 'wx').catch((error: unknown) => { if (isErrno(error, 'EEXIST')) return undefined; throw error }) : undefined
      if (first !== undefined) existed = false
      handle = first ?? await open(write ? 'r+' : 'r')
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error
      if (!creat) return place.expected === true || vfs.served?.isFolder(key) === true ? await directory() : fail('ENOENT')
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
  let first: First | undefined
  try {
    // `w` emptied what may be a link another program made, which changes nothing there: its target is what was asked for.
    if (creat && trunc && !exclusive && follow && (!nothingThere || linkAt(key) !== undefined) && (linkAt(key) !== undefined || !before) && await vfs.links.targetOf(key, EMPTIED) !== undefined) {
      await handle.close()
      return undefined
    }
    if (existed) {
      const left = { ...vfs.fresh.stamp(vfs.nodes.changesOf(key)), ...(began === undefined ? {} : { changes: began.changes, news: began.news }) }
      // Who opens a file to read it reads it next: its first bytes are asked for with what it is. What the site serves is at hand anyway.
      // The bytes first: what somebody else wrote is then not read without the date that tells of it (seen.ts).
      if (read && !write && !servedAt(key) && !isPickedPath(key)) {
        first = { data: ask(async () => await handle.read({ position: 0, length: FIRST_READ })).catch(() => undefined), stamp: left }
      }
      const stat = await ask(async () => await handle.stat())
      if (stat.isDirectory) {
        await handle.close()
        return await directory()
      }
      if (follow && await vfs.links.targetOf(key, stat) !== undefined) {
        await handle.close()
        return undefined
      }
      if (mayBeSocket(stat) && await isSocketFile(vfs.fs, key, stat)) fail('ENXIO')
      if (!trunc) seen = { stat, stamp: vfs.fresh.arrived(left) }
    }
    // Not where another made the file between the look and the create.
    // Not asked of a file with no name: nothing shows it, and what is remembered of it would hide a later change.
    if (keepMode && !existed) await keepCreated(key, mode, key.includes(HIDDEN_PREFIX) ? undefined : async () => await ask(async () => await handle.stat()))
    handle.adopt(vfs.nodes.of(key))
    if (!existed) vfs.nodes.made(vfs.nodes.fileAt(key))
    if (trunc && !existed) changed(vfs.nodes.of(key))
    if (existed) {
      if (trunc) {
        await inOrder(vfs.nodes.find(key), async () => {
          await ask(async () => { await handle.truncate(0) })
          toldResized(vfs.nodes.find(key), 0)
        })
        changed(vfs.nodes.of(key))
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
  const file = new RegularFile(handle, vfs.nodes.of(key), fdflags, rights, vfs.fresh, seen, vfs.late, first, opened)
  if (seen !== undefined) vfs.copies.opened(file, seen.stat)
  if (!write) file.sharedFile = vfs.sharedFiles()?.places.get(diskName(key))
  return file
}

/** `/dev/tty`: the controlling terminal. Without one every open is ENXIO, and the program takes its way without one. */
function terminalOf (call: Call | undefined, fdflags: number): OpenFile {
  return (call === undefined ? undefined : openControlling(call, fdflags)) ?? fail('ENXIO')
}
