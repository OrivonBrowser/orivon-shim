// The file system a family of programs sees, over the site's orivon.fs: absolute paths as a program writes them, what is
// at them, their listings and their times. Opening is open.ts; making and removing names is names.ts.

import { resolve } from 'path/posix'
import type { FileStat } from '../../../../contracts/handles.js'
import { rootStat } from '../../../fs/root.js'
import { diskNames } from '../../../fs/disk-names.js'
import { namedFs } from '../../../fs/named-fs.js'
import type { SharedFiles, StoreFs } from '../../../fs/link-store.js'
import type { WasiFs } from '../../../wasi/context.js'
import { inodeFor } from '../../../wasi/fds.js'
import { msToNs } from '../../../wasi/time.js'
import { needSearch } from '../meta/permission.js'
import { keepSiteTimes, recordedFields } from '../meta/record.js'
import { programFolders, type Served } from '../programs/served.js'
import type { Call } from '../types.js'
import { hasPty, ptyNumbers, ptyTty } from '../pty/registry.js'
import { deviceStat } from './devices.js'
import { DirectoryFile, type ListingEntry } from './directory.js'
import { fail, isErrno } from './errno.js'
import { Filetype } from '../../../wasi/memory.js'
import { FILES_DEVICE, Filetypes, type FullFilestat, PROC_DEVICE } from './filestat.js'
import { Fifos } from './fifo.js'
import { fileStatOf } from './file.js'
import { Freshness } from './fresh.js'
import { FileEvents } from '../events/file-events.js'
import { IN } from '../events/masks.js'
import { Handles } from './handles.js'
import { ask, statIfPresent } from './host.js'
import { LateWrites } from './late-writes.js'
import { withLinuxNames } from './linux-names.js'
import { fileAt, linkAt, linkCount, Links, linksOver, loadLinks, symbolicNames } from './links.js'
import { findMade, hasFallback, madeEntries, madeStatOf, procLinkTarget } from './made/index.js'
import { MemoryFs } from './memory.js'
import { holdTimes, type Times, Nodes, timesOf } from './nodes.js'
import { isPickedPath, onItsDevice } from '../picked/place.js'
import { PICKED_ROOT } from '../../../../shim-electron/picked-paths.js'
import { ABOVE_ROOT, DEVICE_LINKS, DEVICE_NAMES, eventPath, EXPECTED_FOLDERS, MEMORY_MOUNTS, type Place, placeOf } from './places.js'
import { type Remembered, remembered } from './remember.js'
import { RootNames } from './root-names.js'
import { isSocketFile } from './socket-files.js'
import { ThreadCopies } from './thread-copies.js'
import { type Walked, walk } from './walk.js'
import { bytesOfText } from '../../../fs/name-bytes.js'
import { hasEntry } from '../../../fs/links.js'
import { isShimFolder } from '../../../fs/shim-folders.js'
import type { DirectoryEntry } from '../browser-members.js'

export interface Found extends Walked {
  readonly place: Place
}

/** preview1's `fstflags`. */
const Fst = { ATIM: 1, ATIM_NOW: 2, MTIM: 4, MTIM_NOW: 8 } as const

export interface NewTimes {
  readonly atim: bigint
  readonly mtim: bigint
  readonly flags: number
}

/** The times `set` asks for, on a file that has `current`. */
export function timesAsked (current: Times, set: NewTimes): Times {
  const { flags } = set
  if ((flags & Fst.ATIM) !== 0 && (flags & Fst.ATIM_NOW) !== 0) fail('EINVAL')
  if ((flags & Fst.MTIM) !== 0 && (flags & Fst.MTIM_NOW) !== 0) fail('EINVAL')
  const now = BigInt(Date.now()) * 1_000_000n
  return {
    atimNs: (flags & Fst.ATIM) !== 0 ? set.atim : (flags & Fst.ATIM_NOW) !== 0 ? now : current.atimNs,
    mtimNs: (flags & Fst.MTIM) !== 0 ? set.mtim : (flags & Fst.MTIM_NOW) !== 0 ? now : current.mtimNs,
    ctimNs: now
  }
}

/** The folders everyone may make names in, which are root's. */
const STICKY = new Set(['/tmp', '/dev/shm'])

export function virtualStat (path: string): FullFilestat {
  const proc = path === '/proc' || path.startsWith('/proc/')
  return {
    dev: proc ? PROC_DEVICE : FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.DIRECTORY, size: 0n, mtimNs: 0n,
    mode: STICKY.has(path) ? 0o1777 : proc ? 0o555 : 0o755, uid: 0
  }
}

export function join (folder: string, name: string): string {
  return folder === '/' ? `/${name}` : `${folder}/${name}`
}

export function parentOf (path: string): string {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}


/** As for the Node side's fs (fs/paths.ts): a link kept in the app's files does not lead a program into what the person picked. */
function refuseLinkIntoPicked (followed: ReadonlySet<string>, written: string, leadsTo: string): void {
  if (!isPickedPath(leadsTo.slice(1)) || isPickedPath(written.slice(1))) return
  if ([...followed].some((key) => !isPickedPath(key))) fail('EACCES')
}

/** What a file made with no name is called until it is linked (anonymous.ts): no listing shows it. */
export const HIDDEN_PREFIX = '.#orivon-tmp-'
const shown = (name: string): boolean => !name.startsWith(HIDDEN_PREFIX)

/** A device, or a descriptor by its path: on the way to one there is no file of the site's, so no link of its either. */
const meetsNoFile = (path: string): boolean => path.startsWith('/dev/') && ['device', 'descriptor'].includes(placeOf(path).kind)

export class Vfs {
  readonly fs: WasiFs
  readonly nodes = new Nodes(fileAt)
  readonly fresh = new Freshness()
  readonly late = new LateWrites()
  readonly events = new FileEvents()
  /** What the program's threads read by themselves of the files it made. */
  readonly copies = new ThreadCopies(this.nodes, this.events)
  readonly handles: Handles
  readonly links: Links
  readonly rootNames: RootNames
  readonly fifos = new Fifos()
  readonly directories = new Set<DirectoryFile>()
  readonly #memory = new Map(MEMORY_MOUNTS.map((mount) => [mount, new MemoryFs()]))

  readonly served: Served | undefined

  /** The family's POSIX message queues, once it has made one: what `/dev/mqueue` lists. */
  queues: { names: () => string[], status: (name: string) => Uint8Array | undefined, remove: (name: string) => boolean } | undefined

  /** Told when a rename moved a folder of the site, so that working folders follow it. */
  onMoved: (moved: (path: string) => string) => void = () => {}
  /** Told when a folder is removed, which a working folder may be. */
  onRemoved: (path: string) => void = () => {}

  /** Removes an empty folder in one step, where the browser can. */
  readonly removeFolder: (key: string) => Promise<boolean>
  readonly #entries: Remembered['entries']
  /** A second name in a picked file's folder, which the page makes. */
  readonly linkPicked: ((from: string, to: string) => Promise<void>) | undefined

  /** The site's own files that lie in shared memory (shared-reads.ts). */
  readonly sharedFiles: () => SharedFiles | undefined
  /** Ends the family's part in what is remembered of the site's files. */
  readonly release: () => void
  /** Has the next look at `key` asked of the store. */
  readonly forget: (key: string) => void
  /** Whether `key` was seen to be a folder. */
  readonly knownFolder: (key: string) => boolean
  /** Whether nothing was at `key` when it was last seen, and nothing has been heard of since. */
  readonly absent: (key: string) => boolean

  constructor (given: StoreFs, served?: Served) {
    const site = remembered(diskNames(given), given)
    this.removeFolder = site.removeFolder
    this.linkPicked = (given as (StoreFs & { linkPicked?: (from: string, to: string) => Promise<void> }) | undefined)?.linkPicked
    this.#entries = site.entries
    this.release = () => { this.copies.release(); site.release() }
    this.sharedFiles = () => {
      const shared = site.shared?.()
      // A host whose files are still to come answers every call later (worker/wasix-held.ts).
      return shared instanceof Promise ? undefined : shared
    }
    this.forget = site.forget
    this.absent = site.absent
    this.knownFolder = site.knownFolder
    linksOver(site)
    const fs = withLinuxNames(namedFs(site))
    this.served = served
    this.fs = fs
    this.rootNames = new RootNames(fs)
    this.handles = new Handles(fs, this.nodes)
    this.links = new Links(fs, this.fresh)
  }

  memory (place: { readonly mount: string }): MemoryFs {
    let found = this.#memory.get(place.mount)
    // A folder mounted after this file system was made.
    if (found === undefined) this.#memory.set(place.mount, found = new MemoryFs())
    return found
  }

  /** What is at `from`, folders open and working folders included, is now at `to`; both are absolute paths. */
  movedFolder (from: string, to: string): void {
    const source = placeOf(from)
    const target = placeOf(to)
    this.fifos.moveFolder(source, target)
    const moved = source.kind === 'files' && target.kind === 'files'
      // By the key in the site's files: the root has two spellings, and what is open keeps its own.
      ? (path: string) => {
          const place = placeOf(path)
          if (place.kind !== 'files' || (place.key !== source.key && !place.key.startsWith(`${source.key}/`))) return path
          return `${path.slice(0, path.length - place.key.length)}${target.key}${place.key.slice(source.key.length)}`
        }
      : (path: string) => path === from || path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path
    for (const directory of this.directories) if (directory.path !== undefined) directory.path = moved(directory.path)
    this.onMoved(moved)
  }

  /** The folder at `path` is gone: what had it open has no folder to resolve a path in. */
  removedDirectory (path: string): void {
    this.onRemoved(path)
    for (const directory of this.directories) if (directory.path === path) directory.path = undefined
  }

  /** A program the site serves in a folder programs are looked for in, where the site's files hold nothing. */
  async servedAt (path: string, key: string, call: Call | undefined, carried = true): Promise<Uint8Array | undefined> {
    if (call === undefined || this.served === undefined) return undefined
    if (!programFolders(call.process).has(parentOf(path))) return undefined
    const found = await this.served.find(path) ?? (carried ? await this.served.packaged(path) : undefined)
    if (found === undefined || await statIfPresent(this.fs, key) !== undefined) return undefined
    return found.bytes
  }

  #linkTarget (place: Place, path: string, call: Call | undefined): string | undefined {
    const led = DEVICE_LINKS.get(path)
    if (led !== undefined) return led
    if (place.kind === 'made' || place.kind === 'descriptor') return procLinkTarget(call, path)
    if (place.kind === 'memory') return this.memory(place).targetOf(place.key)
    return place.kind === 'files' ? linkAt(place.key) : undefined
  }

  async resolve (base: string, path: string, followLast: boolean, call: Call | undefined): Promise<Found> {
    // No link of the site's leads out of what the person picked, and a site with no files of its own may not read them.
    if (!meetsNoFile(path) && !isPickedPath(resolve(base, path).slice(1))) await loadLinks()
    // A link followed may have been changed, and a folder passed through may be a link made since: then walked again.
    for (let round = 0; ; round++) {
      const followed = new Set<string>()
      const walked = walk(base, path, followLast, (place, at) => {
        const target = this.#linkTarget(place, at, call)
        if (target !== undefined && place.kind === 'files') followed.add(place.key)
        return target
      })
      const last = round >= 2
      if (!last && await this.links.recheck(followed)) continue
      refuseLinkIntoPicked(followed, resolve(base, path), walked.path)
      if (!await this.#areFolders(walked.folders, last, call)) continue
      for (const reached of [walked.path, ...walked.links]) {
        const from = !path.startsWith('/') && reached.startsWith(`${base}/`) ? base : ''
        await needSearch((at) => this.memory(at), reached, from, async (at) => await this.#isFolder(at))
      }
      return { ...walked, place: placeOf(walked.path) }
    }
  }

  async #isFolder (place: Place): Promise<boolean> {
    if (place.kind === 'memory') return this.memory(place).find(place.key)?.kind === 'directory'
    return place.kind === 'files' && (this.knownFolder(place.key) || (await statIfPresent(this.fs, place.key))?.isDirectory === true)
  }

  /** Refuses a `..` taken after what is no folder, as Linux does. False when one of them is a link not yet followed. */
  async #areFolders (folders: readonly string[], last: boolean, call: Call | undefined): Promise<boolean> {
    for (const path of folders) {
      const place = placeOf(path)
      if (place.kind === 'none') fail('ENOENT')
      if (place.kind === 'device' || place.kind === 'exe' || place.kind === 'pty' || (place.kind === 'mqueue' && place.name !== '')) fail('ENOTDIR')
      if (place.kind === 'memory' && this.memory(place).need(place.key).kind !== 'directory') fail('ENOTDIR')
      if (place.kind === 'made' && call !== undefined) {
        const node = await findMade(call, path) ?? fail('ENOENT')
        if (node.kind === 'file') fail('ENOTDIR')
      }
      if (place.kind !== 'files' || place.key === '.' || this.knownFolder(place.key)) continue
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) {
        if (place.expected === true) continue
        const made = call !== undefined && hasFallback(path) ? await findMade(call, path) : undefined
        if (made === undefined) fail('ENOENT')
        if (made.kind === 'file') fail('ENOTDIR')
        continue
      }
      if (stat.isDirectory) continue
      if (!last && await this.links.targetOf(place.key, stat) !== undefined) return false
      fail('ENOTDIR')
    }
    return true
  }

  /**
   * Runs `run` on where `path` leads. A link another part of the site made since the links were read shows as a file where a
   * folder should be, so then each folder on the way is looked at once, and `run` again.
   */
  async at<T> (base: string, path: string, followLast: boolean, run: (found: Found) => Promise<T>, call: Call | undefined): Promise<T> {
    const found = await this.resolve(base, path, followLast, call)
    try {
      return await run(found)
    } catch (error) {
      if (!isErrno(error, 'ENOTDIR') || !await this.#meetLinksOn(found)) throw error
      return await run(await this.resolve(base, path, followLast, call))
    }
  }

  async #meetLinksOn ({ path }: Found): Promise<boolean> {
    for (let end = path.indexOf('/', 1); end !== -1; end = path.indexOf('/', end + 1)) {
      const place = placeOf(path.slice(0, end))
      if (place.kind !== 'files' || place.key === '.') continue
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) return false
      if (stat.isDirectory) continue
      return await this.links.targetOf(place.key, stat) !== undefined
    }
    return false
  }

  /** What a name of a listing is, read from the store with no walk, so with no permission asked of the folders above it. */
  async listedKind (path: string): Promise<number> {
    const place = placeOf(path)
    if (place.kind !== 'files') return Filetype.UNKNOWN
    // The store may refuse the name itself too, such as a link of the host system that leads out: then no kind.
    const stat = await statIfPresent(this.fs, place.key).catch((error: unknown) => { if (isErrno(error, 'EACCES')) return undefined; throw error })
    if (stat === undefined) return Filetype.UNKNOWN
    if (await this.links.targetOf(place.key, stat) !== undefined) return Filetypes.SYMBOLIC_LINK
    return stat.isDirectory ? Filetypes.DIRECTORY : stat.isFile ? Filetypes.REGULAR_FILE : Filetype.UNKNOWN
  }

  /** The folder a descriptor or a preopen is: `path` is absolute. */
  openDirectory (path: string, flags = 0): DirectoryFile {
    return new DirectoryFile(path, flags, this.directories, async (now) => await this.stat('/', now, true, undefined))
  }

  /** `stat`, or with `follow` false `lstat`. `call` answers for the descriptors and the program behind `/dev` and `/proc`. */
  async stat (base: string, path: string, follow: boolean, call: Call | undefined, storedOnly = false): Promise<FullFilestat> {
    return await this.at(base, path, follow, async (found) => {
      const stat = onItsDevice(found.place.kind === 'files' ? found.place.key : undefined, await this.#statFound(found, follow, call, storedOnly))
      if (stat === undefined) return await this.stat(base, path, follow, call, storedOnly)
      if (found.trailingSlash && stat.filetype !== Filetypes.DIRECTORY) fail('ENOTDIR')
      return stat
    }, call)
  }

  /** Undefined when what is there turned out to be a link to follow. */
  async #statFound ({ place, path, trailingSlash }: Found, follow: boolean, call: Call | undefined, storedOnly: boolean): Promise<FullFilestat | undefined> {
    const led = follow ? undefined : DEVICE_LINKS.get(path)
    if (led !== undefined) return { ...deviceStat(path), filetype: Filetypes.SYMBOLIC_LINK, mode: 0o777, rdev: 0n, size: BigInt(led.length) }
    const fifo = this.fifos.at(place)
    if (fifo !== undefined) return fifo.stat()
    switch (place.kind) {
      case 'virtual': return virtualStat(path)
      case 'made': return await madeStatOf(call, path, follow) ?? fail('ENOENT')
      case 'device': {
        // Linux's `/dev/stdin` and its two neighbours are links to the descriptor, so following one answers for that.
        const fd = place.name === 'stdin' ? 0 : place.name === 'stdout' ? 1 : place.name === 'stderr' ? 2 : undefined
        if (fd === undefined || !follow) return deviceStat(path)
        const descriptor = call?.fds.get(fd) ?? fail('ENOENT')
        return await descriptor.file.stat(call as Call)
      }
      case 'pty': {
        if (place.number === undefined) return deviceStat(path)
        if (call === undefined || !hasPty(call.kernel, place.number)) fail('ENOENT')
        return { ...deviceStat(path), mode: ptyTty(call.kernel, place.number)?.mode ?? 0o620 }
      }
      case 'exe': {
        if (!follow) return await madeStatOf(call, path, false) ?? fail('ENOENT')
        const bytes = call?.process.program.bytes ?? fail('ENOENT')
        return { dev: FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.REGULAR_FILE, size: BigInt(bytes.length), mtimNs: 0n, mode: 0o755 }
      }
      case 'descriptor': {
        if (!follow && path.startsWith('/proc/')) return await madeStatOf(call, path, false) ?? fail('ENOENT')
        const descriptor = call?.fds.get(place.fd) ?? fail('ENOENT')
        return await descriptor.file.stat(call as Call)
      }
      case 'none': return fail('ENOENT')
      case 'mqueue': {
        if (place.name === '') return virtualStat(path)
        if (this.queues?.status(place.name) === undefined) fail('ENOENT')
        return { dev: FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.REGULAR_FILE, size: 80n, mtimNs: 0n }
      }
      case 'memory': {
        const memory = this.memory(place)
        return memory.statOf(memory.need(place.key))
      }
    }
    const { key } = place
    if (key === '.') return this.#directoryStat(key, rootStat())
    const stat = await statIfPresent(this.fs, key)
    if (stat === undefined) {
      const served = storedOnly ? undefined : await this.servedAt(path, key, call)
      // What the site serves may be run and read, and never written.
      if (served !== undefined) return { dev: FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.REGULAR_FILE, size: BigInt(served.length), mtimNs: 0n, mode: 0o555, readOnly: true }
      const made = hasFallback(path) ? await madeStatOf(call, path, follow) : undefined
      return made ?? (place.expected === true ? virtualStat(path) : fail('ENOENT'))
    }
    this.rootNames.meet(key)
    if (stat.isDirectory) return this.#directoryStat(key, stat)
    const target = await this.links.targetOf(key, stat)
    const names = BigInt(linkCount(fileAt(key)))
    if (target === undefined) {
      const node = this.nodes.find(key)
      // A file the host says may be run, as one the site serves a program; a mode the program set itself wins.
      const runs = (stat.mode ?? 0) & 0o111 ? { mode: stat.mode as number } : {}
      const about = fileStatOf(node, this.nodes.inoOf(key), stat, names, { ...runs, ...await recordedFields(key, stat) })
      // One that another part of the app bound, or a run before this one.
      return node?.socket !== true && await isSocketFile(this.fs, key, stat) ? { ...about, filetype: Filetypes.SOCKET, size: 0n } : about
    }
    if (follow || trailingSlash) return undefined
    const { mode: _ignored, ...times } = await recordedFields(key, stat)
    const one = symbolicNames(key)
    return {
      ...fileStatOf(this.nodes.find(key), this.nodes.inoOf(one.identity), stat, BigInt(one.names), times),
      filetype: Filetypes.SYMBOLIC_LINK,
      size: BigInt(bytesOfText(target).length)
    }
  }

  async #directoryStat (key: string, stat: FileStat): Promise<FullFilestat> {
    const times = timesOf(this.nodes.find(key), stat)
    const recorded = key === '.' ? {} : await recordedFields(key, stat)
    const shared = key === 'tmp' && recorded.mode === undefined ? { mode: 0o1777, uid: 0 } : {}
    return {
      dev: FILES_DEVICE,
      ino: this.nodes.inoOf(key),
      filetype: Filetypes.DIRECTORY,
      size: BigInt(stat.size),
      ...times,
      mtimNs: stat.mtimeMs === 0 ? msToNs(0) : times.mtimNs,
      ...recorded,
      ...shared
    }
  }

  async readlink (base: string, path: string, call: Call): Promise<string> {
    // A name that ends in a slash is followed, and what it leads to is a folder, never a link.
    if (/[^/]\/+\.?$/.test(path)) {
      await this.stat(base, path, true, call)
      fail('EINVAL')
    }
    return await this.at(base, path, false, async ({ place, path: at }) => {
      const led = DEVICE_LINKS.get(at)
      if (led !== undefined) return led
      if (place.kind === 'made' || (place.kind === 'descriptor' && at.startsWith('/proc/'))) {
        const node = await findMade(call, at) ?? fail('ENOENT')
        return node.kind === 'link' ? node.target(call) : fail('EINVAL')
      }
      if (place.kind === 'exe') return call.process.program.path
      if (place.kind === 'none') fail('ENOENT')
      if (place.kind === 'memory') {
        const node = this.memory(place).need(place.key)
        return node.kind === 'link' ? node.target : fail('EINVAL')
      }
      if (place.kind !== 'files' || place.key === '.') fail('EINVAL')
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) {
        const made = hasFallback(at) ? await findMade(call, at) : undefined
        if (made?.kind === 'link') return made.target(call)
        fail(place.expected === true || made !== undefined ? 'EINVAL' : 'ENOENT')
      }
      return await this.links.targetOf(place.key, stat) ?? fail('EINVAL')
    }, call)
  }

  /** orivon.fs has no call that sets a time, so the times are kept here and hold until the file is next written. */
  async setTimes (base: string, path: string, follow: boolean, set: NewTimes, call: Call | undefined): Promise<void> {
    await this.at(base, path, follow, async ({ place }) => {
      if (place.kind === 'none') fail('ENOENT')
      if (place.kind === 'memory') {
        const node = this.memory(place).need(place.key)
        node.times = timesAsked(node.times, set)
        this.events.happened(eventPath(place) as string, node.kind === 'directory', IN.ATTRIB)
        return
      }
      if (place.kind !== 'files' || place.key === '.') return
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) {
        if (place.expected !== true) fail('ENOENT')
        return
      }
      if (follow && await this.links.targetOf(place.key, stat) !== undefined) return await this.setTimes(base, path, follow, set, call)
      const { atimNs, mtimNs } = timesAsked(timesOf(undefined, stat), set)
      const asked = (bit: number): boolean => (set.flags & bit) !== 0
      const atime = asked(Fst.ATIM | Fst.ATIM_NOW) ? atimNs : undefined
      const mtime = asked(Fst.MTIM | Fst.MTIM_NOW) ? mtimNs : undefined
      if (isPickedPath(place.key)) holdTimes(this.nodes.of(place.key), stat, atime, mtime)
      else await keepSiteTimes(place.key, stat, atime, mtime)
      this.events.happened(eventPath(place) as string, stat.isDirectory, IN.ATTRIB)
    }, call)
  }

  /** The names in the folder at `path`, `.` and `..` first. */
  async list (path: string, call: Call): Promise<ListingEntry[]> {
    const entry = (name: string): ListingEntry => ({ name, path: join(path, name) })
    const dots: ListingEntry[] = [
      { name: '.', path, filetype: Filetypes.DIRECTORY },
      { name: '..', path: parentOf(path), filetype: Filetypes.DIRECTORY }
    ]
    const place = placeOf(path)
    if (place.kind === 'made') return [...dots, ...await madeEntries(call, path)]
    if (place.kind === 'virtual') return [...dots, ...this.#virtualNames(path, call).map((name) => entry(name))]
    if (place.kind === 'memory') return [...dots, ...[...this.memory(place).names(place.key), ...this.fifos.namesIn(place)].filter(shown).map((name) => entry(name))]
    if (place.kind === 'mqueue' && place.name === '') return [...dots, ...(this.queues?.names() ?? []).map((name) => entry(name))]
    if (place.kind !== 'files') fail('ENOTDIR')
    if (place.key !== '.') {
      const made = hasFallback(path) ? await madeEntries(call, path) : []
      const listed = await ask(async () => await this.#entries(place.key)).catch(async (error: unknown) => {
        const there = place.expected === true || (hasFallback(path) && (await findMade(call, path))?.kind === 'dir')
        if (there && isErrno(error, 'ENOENT')) return { names: [] as readonly string[], kinds: undefined }
        throw error
      })
      const { names } = listed
      const served = programFolders(call.process).has(path) ? this.served?.names(path) ?? [] : []
      const own = [...new Set([...names, ...served, ...this.fifos.namesIn(place)])].filter(shown)
      const known = await this.#known(place.key, listed.kinds)
      return [...dots, ...own.map((name) => known(entry(name))), ...made.filter((each) => !own.includes(each.name))]
    }
    const listed = await this.#rootEntries()
    const names = new Set(listed.names)
    for (const name of this.fifos.namesIn(place)) names.add(name)
    // The virtual root is this folder again, so it is not listed: a walk of the tree would meet itself.
    if (path === '/') for (const name of ['dev', 'proc', 'sys', 'usr', 'var', 'run', ...EXPECTED_FOLDERS]) names.add(name)
    const known = await this.#known('.', listed.kinds)
    return [...dots, ...[...names].filter(shown).map((name) => known(entry(name)))]
  }

  /** The top folder's names: the browser's own list, else the ones the shim keeps marks of. */
  async #rootEntries (): Promise<{ readonly names: readonly string[], readonly kinds?: ReadonlyMap<string, DirectoryEntry> | undefined }> {
    try {
      const listed = await ask(async () => await this.#entries('.'))
      if (listed.kinds !== undefined) return { names: listed.names.filter((name) => !isShimFolder(name)), kinds: listed.kinds }
    } catch (error) {
      if (!isErrno(error, 'EACCES')) throw error
    }
    return { names: await this.rootNames.list() }
  }

  /**
   * Gives an entry the kind the listing said. A folder is one; a file is one unless the store holds a link's entry for it,
   * which only a look tells apart. Anything else is looked at.
   */
  async #known (folder: string, kinds: ReadonlyMap<string, DirectoryEntry> | undefined): Promise<(entry: ListingEntry) => ListingEntry> {
    if (kinds === undefined) return (entry) => entry
    await loadLinks()
    return (entry) => {
      const kind = kinds.get(entry.name)
      const key = folder === '.' ? entry.name : `${folder}/${entry.name}`
      if (kind?.isDirectory === true) return { ...entry, filetype: Filetypes.DIRECTORY, stored: key }
      return kind?.isFile === true && !hasEntry(key) ? { ...entry, filetype: Filetypes.REGULAR_FILE, stored: key } : entry
    }
  }

  #virtualNames (path: string, call: Call): string[] {
    if (path === ABOVE_ROOT) return ['app', PICKED_ROOT.slice(ABOVE_ROOT.length + 1)]
    if (path === '/dev') return [...DEVICE_NAMES, 'fd', 'mqueue', 'ptmx', 'pts', 'shm', ...(this.#memory.has('/dev/input') ? ['input'] : [])]
    if (path === '/dev/pts') return ['ptmx', ...ptyNumbers(call.kernel).map(String)]
    return [...call.fds.entries()].map(([fd]) => String(fd))
  }
}
