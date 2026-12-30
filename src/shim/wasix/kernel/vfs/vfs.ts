// The file system a family of programs sees, over the site's orivon.fs: absolute paths as a program writes them, what is
// at them, their listings and their times. Opening is open.ts; making and removing names is names.ts.

import { BetweenNames } from './between-names.js'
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
import { hasRecords, keepSiteTimes, modeSaid, passable, recordAt, recordedFields, recordFor, type StatWithMode } from '../meta/record.js'
import { PLAIN_PATH } from '../../names-known.js'
import { SHIPPED_MS } from '../programs/format.js'
import { programFolders, type Served } from '../programs/served.js'
import type { Call } from '../types.js'
import type { KernelProcess } from '../process.js'
import { USER } from '../../../user.js'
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
import { type LinuxNames, withLinuxNames } from './linux-names.js'
import { waitingForHeld } from './past-held.js'
import { fileAt, linkAt, linkCount, Links, linksOver, loadLinks, symbolicNames } from './links.js'
import { findMade, hasFallback, madeEntries, madeStatOf, procLinkTarget } from './made/index.js'
import type { Brought } from './made/brought.js'
import { MemoryFs } from './memory.js'
import { holdTimes, type Times, Nodes, timesOf } from './nodes.js'
import { isPickedPath, onItsDevice } from '../picked/place.js'
import { PICKED_ROOT } from '../../../../shim-electron/picked-paths.js'
import { ABOVE_ROOT, DEVICE_LINKS, DEVICE_NAMES, eventPath, EXPECTED_FOLDERS, MEMORY_MOUNTS, type Place, placeOf } from './places.js'
import { type Remembered, remembered } from './remember.js'
import { RootNames } from './root-names.js'
import { isSocketFile, mayBeSocket } from './socket-files.js'
import { ThreadCopies } from './thread-copies.js'
import { MAX_PATH, type Walked, walk } from './walk.js'
import { bytesOfText, hasLongName } from '../../../fs/name-bytes.js'
import { parentKey } from './seen.js'
import { VIRTUAL_ROOT } from '../../../virtual-root.js'
import { recordedPaths } from '../../../fs/records.js'
import { deadEntries, hasEntry, hasLinks, liveEntries, linksAreRead, linksIn } from '../../../fs/links.js'
import { isShimFolder, UNNAMED_PREFIX } from '../../../fs/shim-folders.js'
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

/**
 * The instant "now" is for a file last written at `mtimNs`. The clock here counts whole milliseconds and the disk finer:
 * never before the file's own last write, so that a touched file is not older than it was and its times stay one instant.
 */
export function nowFor (mtimNs: bigint): bigint {
  const clock = BigInt(Date.now()) * 1_000_000n
  return mtimNs > clock && mtimNs - clock < 1_000_000n ? mtimNs : clock
}

/** The times `set` asks for, on a file that has `current`. */
export function timesAsked (current: Times, set: NewTimes): Times {
  const { flags } = set
  if ((flags & Fst.ATIM) !== 0 && (flags & Fst.ATIM_NOW) !== 0) fail('EINVAL')
  if ((flags & Fst.MTIM) !== 0 && (flags & Fst.MTIM_NOW) !== 0) fail('EINVAL')
  const now = nowFor(current.mtimNs)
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
export const HIDDEN_PREFIX = UNNAMED_PREFIX
const shown = (name: string): boolean => !name.startsWith(HIDDEN_PREFIX)

/** A device, or a descriptor by its path: on the way to one there is no file of the site's, so no link of its either. */
const meetsNoFile = (path: string): boolean => path.startsWith('/dev/') && ['device', 'descriptor'].includes(placeOf(path).kind)

/** Where the site's files are, as a program names them. */
const ROOT = `${VIRTUAL_ROOT}/`
/** Records of modes and dates that are read ahead of the threads' own looks: with more they ask the kernel. */
const MOST_RECORDS = 4096

export class Vfs {
  readonly fs: WasiFs
  readonly nodes = new Nodes(fileAt)
  readonly fresh = new Freshness()
  readonly late = new LateWrites()
  readonly events = new FileEvents()
  /** What the program's threads read by themselves of the files it made. */
  readonly copies = new ThreadCopies(this.nodes, this.events, this.fresh)
  readonly handles: Handles
  readonly links: Links
  readonly rootNames: RootNames
  readonly fifos = new Fifos()
  readonly directories = new Set<DirectoryFile>()
  readonly #memory = new Map(MEMORY_MOUNTS.map((mount) => [mount, new MemoryFs()]))

  readonly served: Served | undefined
  /** The files the program brings outside the site's folder, which nothing removes. */
  brought: Brought | undefined

  /** The family's POSIX message queues, once it has made one: what `/dev/mqueue` lists. */
  queues: { names: () => string[], status: (name: string) => Uint8Array | undefined, remove: (name: string) => boolean } | undefined

  /** The databases locked as SQLite does, which have a folder of the kernel's beside them (../database/). */
  databases: { hides (key: string): boolean, leaveIn (folder: string): Promise<void> } | undefined

  /** Told when a rename moved a folder of the site, so that working folders follow it. */
  onMoved: (moved: (path: string) => string) => void = () => {}
  /** Told when a folder is removed, which a working folder may be. */
  onRemoved: (path: string) => void = () => {}

  /** Removes an empty folder in one step, where the browser can. */
  readonly removeFolder: (key: string) => Promise<boolean>
  readonly #entries: Remembered['entries']
  /** A second name in a picked file's folder, which the page makes. */
  readonly linkPicked: ((from: string, to: string) => Promise<void>) | undefined
  readonly #servedAtRoot: () => readonly string[] | Promise<readonly string[]>

  /** The site's own files that lie in shared memory (shared-reads.ts). */
  readonly sharedFiles: () => SharedFiles | undefined
  /** Ends the family's part in what is remembered of the site's files. */
  readonly release: () => void
  /** Has the next look at `key` asked of the store. */
  readonly forget: (key: string) => void
  /** Whether `key` was seen to be a folder. */
  readonly knownFolder: (key: string) => boolean
  readonly #glance: Remembered['glance']
  readonly #isMissing: LinuxNames['isMissing']
  readonly #namesIn: Remembered['namesIn']
  readonly #learn: Remembered['learn']
  readonly #serves: NonNullable<Remembered['serves']>
  /** The bytes of a file the site ships in its folder, where they are at hand. */
  readonly shippedBytes: Remembered['bytesOf']
  /** Whether nothing was at `key` when it was last seen, and nothing has been heard of since. */
  readonly absent: (key: string) => boolean
  readonly present: (key: string) => boolean
  /** Whether something was at `key` when the store last said, however long ago. */
  readonly wasSeen: (key: string) => boolean
  readonly betweenNames = new BetweenNames()
  /** `fs` without its waits for a name that a rename is taking: for that rename alone. */
  readonly ownFs: LinuxNames

  constructor (given: StoreFs, served?: Served) {
    const site = remembered(diskNames(given), given)
    this.linkPicked = (given as (StoreFs & { linkPicked?: (from: string, to: string) => Promise<void> }) | undefined)?.linkPicked
    this.#entries = site.entries
    this.#servedAtRoot = () => site.servedAtRoot?.() ?? []
    this.release = () => { this.copies.release(); site.release() }
    this.sharedFiles = () => {
      const shared = site.shared?.()
      // A host whose files are still to come answers every call later (worker/wasix-held.ts).
      return shared instanceof Promise ? undefined : shared
    }
    this.forget = site.forget
    this.absent = (key) => !this.betweenNames.has(key) && site.absent(key)
    this.present = site.present
    this.wasSeen = site.wasSeen
    this.#glance = (key) => this.betweenNames.has(key) ? undefined : site.glance(key)
    this.#namesIn = site.namesIn
    this.#learn = site.learn
    this.#serves = (key) => site.serves?.(key)
    this.shippedBytes = site.bytesOf
    this.knownFolder = site.knownFolder
    linksOver(site)
    this.ownFs = withLinuxNames(waitingForHeld(namedFs(site, true)))
    const fs = this.betweenNames.over(this.ownFs)
    this.#isMissing = this.ownFs.isMissing
    this.removeFolder = async (key) => { try { return await site.removeFolder(key) } finally { this.ownFs.folderGone?.() } }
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

  /**
   * The folders above a file the program brought are asked about first, from the top: where the site has none of them, all
   * that is brought there costs that one call and not one for each file.
   */
  async lookAbove (path: string, key: string): Promise<void> {
    if (this.brought?.has(path) !== true) return
    for (let end = key.indexOf('/'); end !== -1; end = key.indexOf('/', end + 1)) if (this.absent(key.slice(0, end)) || await statIfPresent(this.fs, key.slice(0, end)) === undefined) return
  }

  /**
   * Whether what is at `path` is a file or a folder the site serves the program outside the files it keeps for it, with nothing of
   * those over it: it is read, and nothing changes it or takes its name.
   */
  async isBrought (path: string, key: string, call: Call | undefined): Promise<boolean> {
    if (this.brought?.has(path) === true || this.served?.has(key) === true) return await statIfPresent(this.fs, key) === undefined
    if (await this.servedAt(path, key, call) === undefined) return false
    // A program this package carries gives way to one the app puts in a folder of its own.
    return this.served?.has(key) === true || await statIfPresent(this.fs, parentKey(key)) === undefined
  }

  /** Whether there are files the site serves in the folder at `path`, or further in: it is there, whoever made it, and stays. */
  holdsServed (path: string, key: string): boolean { return this.brought?.isFolder(path) === true || this.served?.isFolder(key) === true }

  /** A program the site serves in a folder programs are looked for in, where the site's files hold nothing. */
  async servedAt (path: string, key: string, call: Call | undefined, carried = true): Promise<Uint8Array | undefined> {
    if (call === undefined || this.served === undefined) return undefined
    if (!programFolders(call.process).has(parentOf(path)) && !this.served.has(key)) return undefined
    if (this.served.isFolder(key)) return undefined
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
      const search = async (reached: string): Promise<void> => {
        const from = !path.startsWith('/') && reached.startsWith(`${base}/`) ? base : ''
        await needSearch((at) => this.memory(at), reached, from, async (at) => await this.#isFolder(at))
      }
      let walked: Walked
      try {
        walked = walk(base, path, followLast, (place, at) => {
          const target = this.#linkTarget(place, at, call)
          if (target !== undefined && place.kind === 'files') followed.add(place.key)
          return target
        })
      } catch (error) {
        // Links that lead to each other are met by who may enter their folder alone.
        if (isErrno(error, 'ELOOP')) await search(resolve(base, path))
        throw error
      }
      const last = round >= 2
      if (!last && await this.links.recheck(followed)) continue
      refuseLinkIntoPicked(followed, resolve(base, path), walked.path)
      // A folder that a `..` leaves is searched for it, and refused before what lies in it is looked at.
      for (const left of walked.folders) await search(`${left}/`)
      if (!path.startsWith('/') && !walked.path.startsWith(`${base}/`)) await search(`${base}/`)
      if (!await this.#areFolders(walked.folders, last, call)) continue
      for (const reached of [walked.lastPart === '.' ? `${walked.path}/` : walked.path, ...walked.links]) await search(reached)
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
      if (place.kind === 'device' || place.kind === 'pty' || (place.kind === 'mqueue' && place.name !== '')) fail('ENOTDIR')
      if (place.kind === 'memory' && this.memory(place).need(place.key).kind !== 'directory') fail('ENOTDIR')
      if (place.kind === 'made' && call !== undefined) {
        const node = await findMade(call, path) ?? fail('ENOENT')
        if (node.kind === 'file') fail('ENOTDIR')
      }
      if (place.kind !== 'files' || place.key === '.' || this.knownFolder(place.key)) continue
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) {
        if (place.expected === true || this.served?.isFolder(place.key) === true) continue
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
      const process = call?.process as KernelProcess | undefined
      const about = this.#statFound(found, follow, call, storedOnly).catch((error: unknown) => {
        // A working folder that was removed is still there for who stands in it and asks from there: it has no name.
        if (found.lastPart !== '.' || process?.cwdRemoved !== found.path || !isErrno(error, 'ENOENT')) throw error
        return { ...virtualStat(found.path), uid: USER.uid, nlink: 0n }
      })
      const stat = onItsDevice(found.place.kind === 'files' ? found.place.key : undefined, await about)
      if (stat === undefined) return await this.stat(base, path, follow, call, storedOnly)
      if (found.trailingSlash && stat.filetype !== Filetypes.DIRECTORY) fail('ENOTDIR')
      return stat
    }, call)
  }

  /**
   * What `stat` answers for a path as programs mostly write them, where everything it asks is known already: null for nothing
   * there, undefined where it has to go the whole way. A program that loads a few hundred modules looks at thousands of names,
   * and an answer in the same turn is one its thread does not sleep for.
   */
  glance (base: string, path: string, call: Call): FullFilestat | null | undefined {
    const whole = path.startsWith('/') ? path : join(base, path)
    if (path === '' || whole.length > MAX_PATH || /\/\/|\/\.\.?(?:\/|$)|\/$|\0/.test(whole) || hasLongName(whole)) return undefined
    const place = placeOf(whole)
    if (place.kind !== 'files' || place.key === '.' || place.expected === true || isPickedPath(place.key)) return undefined
    const { key } = place
    const found = this.#glance(key)
    // An empty file may be a link, and one of the size of a socket's mark a socket.
    if (found === undefined || (found?.isFile === true && (found.size === 0 || mayBeSocket(found))) || !linksAreRead() || this.fifos.at(place) !== undefined) return undefined
    if (hasLinks() || hasRecords()) {
      for (let end = key.indexOf('/'); ; end = key.indexOf('/', end + 1)) {
        if (end === -1) {
          if (linkAt(key) !== undefined || recordAt(key)) return undefined
          break
        }
        const at = key.slice(0, end)
        if (linkAt(at) !== undefined || !passable(at)) return undefined
      }
    }
    if (found === null) return hasFallback(whole) || (whole !== path && (call.process as KernelProcess).cwdRemoved === whole) || this.served?.has(key) === true || this.#programFolders(call.process).has(parentOf(whole)) || this.#isMissing?.(key, this.#knownAbove) === false ? undefined : null
    const node = this.nodes.find(key)
    if (node?.socket === true) return undefined
    this.rootNames.meet(key)
    if (found.isDirectory) return this.#folderStat(key, found, {})
    return fileStatOf(node, this.nodes.inoOf(key), found, BigInt(linkCount(fileAt(key))), modeSaid(found))
  }

  /** Whether a folder is at `key`, null for nothing there, by what is known without a call. */
  readonly #knownAbove = (key: string): boolean | null | undefined => {
    if (this.#serves(key) === 'folder') return true
    const found = this.#glance(key)
    return found === null ? null : found?.isDirectory
  }

  /**
   * Every name in the folder at `path`, one the site ships files in, for a thread that will ask about them (../../names-known.ts): what is not among them is not
   * there. Undefined where `glance` would not say so of each name that is missing. With each goes what `stat` says, for the first `most` and
   * where it is the site's: of a file of the app's own the store is asked. `age` is how many ms ago the store said so.
   */
  namesIn (path: string, call: Call, most: number): { readonly names: ReadonlyArray<{ readonly name: string, readonly stat: FullFilestat | undefined }>, readonly age: number } | undefined {
    // A file system in memory that is mounted there is none of the store's names.
    if (MEMORY_MOUNTS.some((mount) => parentOf(mount) === path) || !PLAIN_PATH.test(path) || hasFallback(path) || !linksAreRead() || !this.fifos.empty) return undefined
    const place = placeOf(path)
    if (place.kind !== 'files' || place.key === '.' || isPickedPath(place.key) || linksIn(place.key) || !this.#plainWay(place.key) || this.#programFolders(call.process).has(path) || this.served?.isFolder(place.key) === true) return undefined
    const known = this.#namesIn(place.key)
    if (known === undefined) return undefined
    const { names, age } = known
    return {
      age,
      names: names.map((name) => {
        const found = names.length > most || this.#serves(join(place.key, name)) === undefined ? undefined : this.glance('/', join(path, name), call)
        return { name, stat: found ?? undefined }
      })
    }
  }

  /** Whether nothing that is kept of `folder` or of a folder it is in changes who may look at a name in it. */
  #plainWay (folder: string): boolean {
    if (!hasRecords()) return true
    for (let end = folder.indexOf('/'); end !== -1; end = folder.indexOf('/', end + 1)) if (!passable(folder.slice(0, end))) return false
    return passable(folder)
  }

  #prepares = false
  /** Has threads told what is known by now of the folders `path` is in (../../shipped-names.ts); false where it lies in none the site ships files in. */
  learn (path: string): boolean {
    if (!path.startsWith(ROOT) || !linksAreRead()) return false
    if (!this.#prepares) { this.#prepares = true; void this.#prepareNames() }
    // A pipe with a name is in no store.
    return this.fifos.empty && this.#learn(path.slice(ROOT.length))
  }

  /** Threads look for names once they know of which paths something is kept beside what the site ships. */
  async #prepareNames (): Promise<void> {
    const names = this.sharedFiles()?.names
    if (names === undefined) return
    const recorded = await recordedPaths(MOST_RECORDS)
    if (recorded === undefined) { names.off(); return }
    for (const [path, mode] of recorded) names.ask(path, mode)
    for (const links of [liveEntries(), deadEntries()]) for (const path of links.keys()) names.ask(path)
    this.served?.onFound((key) => { names.also(key) })
    names.ready()
  }

  /** `programFolders` of the process that asked last: hundreds of names in a row are its own. */
  #folders: { readonly env: readonly string[], readonly cwd: string, readonly found: ReadonlySet<string> } | undefined
  #programFolders (process: Call['process']): ReadonlySet<string> {
    const { env, cwd } = process
    if (this.#folders?.env !== env || this.#folders.cwd !== cwd) this.#folders = { env, cwd, found: programFolders(process) }
    return this.#folders.found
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
    await this.lookAbove(path, key)
    const stat = this.brought?.has(path) === true && this.absent(key) ? undefined : await statIfPresent(this.fs, key)
    if (stat === undefined) {
      const served = storedOnly ? undefined : await this.servedAt(path, key, call)
      if (served !== undefined) return { dev: FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.REGULAR_FILE, size: BigInt(served.length), mtimNs: msToNs(SHIPPED_MS), mode: 0o755, uid: 0 }
      const made = hasFallback(path) ? await madeStatOf(call, path, follow) : undefined
      return made ?? (place.expected === true || this.served?.isFolder(key) === true ? virtualStat(path) : fail('ENOENT'))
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
    const { mode: _made, ...unsaid } = stat as StatWithMode
    // What the disk says of `/tmp` is the mode it was made with there, not one a program set.
    return this.#folderStat(key, stat, key === '.' ? {} : await recordedFields(key, key === 'tmp' ? unsaid : stat))
  }

  #folderStat (key: string, stat: FileStat, recorded: Partial<FullFilestat>): FullFilestat {
    const times = timesOf(this.nodes.find(key), stat)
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
      // The kernel holds a FIFO: the site's files know no such name.
      if (this.fifos.at(place) !== undefined) fail('EINVAL')
      if (place.kind === 'made' || (place.kind === 'descriptor' && at.startsWith('/proc/'))) {
        const node = await findMade(call, at) ?? fail('ENOENT')
        return node.kind === 'link' ? node.target(call) : fail('EINVAL')
      }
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
        fail(place.expected === true || made !== undefined || this.served?.has(place.key) === true ? 'EINVAL' : 'ENOENT')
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
      if (this.#serves(place.key) === 'file') fail('EACCES')
      if (follow && await this.links.targetOf(place.key, stat) !== undefined) return await this.setTimes(base, path, follow, set, call)
      const { atimNs, mtimNs, ctimNs } = timesAsked(timesOf(undefined, stat), set)
      const asked = (bit: number): boolean => (set.flags & bit) !== 0
      const atime = asked(Fst.ATIM | Fst.ATIM_NOW) ? atimNs : undefined
      const mtime = asked(Fst.MTIM | Fst.MTIM_NOW) ? mtimNs : undefined
      if (isPickedPath(place.key)) holdTimes(this.nodes.of(place.key), stat, atime, mtime)
      else await keepSiteTimes(place.key, stat, atime, mtime, ctimNs)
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
      await this.lookAbove(path, place.key)
      const made = hasFallback(path) ? await madeEntries(call, path) : []
      const listed = await ask(async () => await this.#entries(place.key)).catch(async (error: unknown) => {
        const there = place.expected === true || this.served?.isFolder(place.key) === true || (hasFallback(path) && (await findMade(call, path))?.kind === 'dir')
        if (there && isErrno(error, 'ENOENT')) return { names: [], kinds: undefined }
        throw error
      })
      const { names } = listed
      const served = [...this.served?.inside(place.key) ?? [], ...programFolders(call.process).has(path) ? this.served?.names(path) ?? [] : []]
      const own = [...new Set([...names, ...served, ...this.fifos.namesIn(place)])].filter((name) => shown(name) && this.databases?.hides(`${place.key}/${name}`) !== true)
      const known = await this.#known(place.key, listed.kinds)
      return [...dots, ...own.map((name) => known(entry(name))), ...made.filter((each) => !own.includes(each.name))]
    }
    const listed = await this.#rootEntries()
    const names = new Set(listed.names)
    for (const name of this.fifos.namesIn(place)) names.add(name)
    // Every folder that opens from `/` is listed. A walk of the tree meets the site's files a second time, below the folder
    // the virtual root is in, and no further: the virtual root does not list that folder.
    if (path === '/') for (const name of ['dev', 'proc', 'sys', 'usr', 'var', 'run', ABOVE_ROOT.slice(1), ...EXPECTED_FOLDERS]) names.add(name)
    const known = await this.#known('.', listed.kinds)
    return [...dots, ...[...names].filter((name) => shown(name) && this.databases?.hides(name) !== true).map((name) => known(entry(name)))]
  }

  /** The top folder's names: the browser's own list, else the ones the shim keeps marks of. */
  async #rootEntries (): Promise<{ readonly names: readonly string[], readonly kinds?: ReadonlyMap<string, DirectoryEntry> | undefined }> {
    try {
      const listed = await ask(async () => await this.#entries('.'))
      if (listed.kinds !== undefined) return { names: listed.names.filter((name) => !isShimFolder(name)), kinds: listed.kinds }
    } catch (error) {
      if (!isErrno(error, 'EACCES')) throw error
    }
    return { names: [...new Set([...await this.rootNames.list(), ...await this.#servedAtRoot()])] }
  }

  /**
   * Gives an entry the kind the listing said. A folder is one; a file is one unless the store holds a link's entry for it,
   * which only a look tells apart. Anything else is looked at.
   */
  async #known (folder: string, kinds: ReadonlyMap<string, DirectoryEntry> | undefined): Promise<(entry: ListingEntry) => ListingEntry> {
    if (kinds === undefined) return (entry) => entry
    await loadLinks()
    const keyIn = (name: string): string => folder === '.' ? name : `${folder}/${name}`
    // A socket's file is one to the browser: its record says to look.
    const sockets = new Set<string>()
    await Promise.all([...kinds].map(async ([name, kind]) => { if (kind.isFile && recordAt(keyIn(name)) && (await recordFor(keyIn(name)))?.socket === true) sockets.add(name) }))
    return (entry) => {
      const kind = kinds.get(entry.name)
      const key = keyIn(entry.name)
      if (sockets.has(entry.name)) return entry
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
