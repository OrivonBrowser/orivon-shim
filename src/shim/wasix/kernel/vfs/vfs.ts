// The file system a family of programs sees, over the site's orivon.fs: absolute paths as a program writes them, what is
// at them, their listings and their times. Opening is open.ts; making and removing names is names.ts.

import type { FileStat } from '../../../../contracts/handles.js'
import { rootStat } from '../../../fs/root.js'
import { namedFs } from '../../../fs/named-fs.js'
import type { WasiFs } from '../../../wasi/context.js'
import { inodeFor } from '../../../wasi/fds.js'
import { msToNs } from '../../../wasi/time.js'
import { programFolders, type Served } from '../programs/served.js'
import type { Call } from '../types.js'
import { deviceStat } from './devices.js'
import { DirectoryFile, type ListingEntry } from './directory.js'
import { fail, isErrno } from './errno.js'
import { FILES_DEVICE, Filetypes, type FullFilestat } from './filestat.js'
import { fileStatOf } from './file.js'
import { Freshness } from './fresh.js'
import { Handles } from './handles.js'
import { ask, statIfPresent } from './host.js'
import { withLinuxNames } from './linux-names.js'
import { fileAt, linkAt, linkCount, Links, linksOver, loadLinks } from './links.js'
import { MemoryFs } from './memory.js'
import { type Times, Nodes, timesOf } from './nodes.js'
import { ABOVE_ROOT, DEVICE_NAMES, EXPECTED_FOLDERS, MEMORY_MOUNTS, type Place, placeOf } from './places.js'
import { RootNames } from './root-names.js'
import { type Walked, walk } from './walk.js'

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

export function virtualStat (path: string): FullFilestat {
  return { dev: FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.DIRECTORY, size: 0n, mtimNs: 0n }
}

export function join (folder: string, name: string): string {
  return folder === '/' ? `/${name}` : `${folder}/${name}`
}

export function parentOf (path: string): string {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}

const utf8 = new TextEncoder()

export class Vfs {
  readonly fs: WasiFs
  readonly nodes = new Nodes(fileAt)
  readonly fresh = new Freshness()
  readonly handles: Handles
  readonly links: Links
  readonly rootNames: RootNames
  readonly directories = new Set<DirectoryFile>()
  readonly #memory = new Map(MEMORY_MOUNTS.map((mount) => [mount, new MemoryFs()]))

  readonly served: Served | undefined

  /** Told when a rename moved a folder of the site, so that working folders follow it. */
  onMoved: (moved: (path: string) => string) => void = () => {}

  constructor (site: WasiFs, served?: Served) {
    linksOver(site)
    const fs = withLinuxNames(namedFs(site))
    this.served = served
    this.fs = fs
    this.rootNames = new RootNames(fs)
    this.handles = new Handles(fs, this.nodes)
    this.links = new Links(fs, this.fresh)
  }

  memory (place: { readonly mount: string }): MemoryFs {
    return this.#memory.get(place.mount) as MemoryFs
  }

  /** What is at `from`, folders open and working folders included, is now at `to`; both are absolute paths. */
  movedFolder (from: string, to: string): void {
    const source = placeOf(from)
    const target = placeOf(to)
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
    for (const directory of this.directories) if (directory.path === path) directory.path = undefined
  }

  /** A program the site serves in a folder programs are looked for in, where the site's files hold nothing. */
  async servedAt (path: string, key: string, call: Call | undefined): Promise<Uint8Array | undefined> {
    if (call === undefined || this.served === undefined) return undefined
    if (!programFolders(call.process).has(parentOf(path))) return undefined
    const found = await this.served.find(path)
    if (found === undefined || await statIfPresent(this.fs, key) !== undefined) return undefined
    return found.bytes
  }

  #linkTarget (place: Place): string | undefined {
    if (place.kind === 'memory') return this.memory(place).targetOf(place.key)
    return place.kind === 'files' ? linkAt(place.key) : undefined
  }

  async resolve (base: string, path: string, followLast: boolean): Promise<Found> {
    await loadLinks()
    // A link followed may have been changed, and a folder passed through may be a link made since: then walked again.
    for (let round = 0; ; round++) {
      const followed = new Set<string>()
      const walked = walk(base, path, followLast, (place) => {
        const target = this.#linkTarget(place)
        if (target !== undefined && place.kind === 'files') followed.add(place.key)
        return target
      })
      const last = round >= 2
      if (!last && await this.links.recheck(followed)) continue
      if (!await this.#areFolders(walked.folders, last)) continue
      return { ...walked, place: placeOf(walked.path) }
    }
  }

  /** Refuses a `..` taken after what is no folder, as Linux does. False when one of them is a link not yet followed. */
  async #areFolders (folders: readonly string[], last: boolean): Promise<boolean> {
    for (const path of folders) {
      const place = placeOf(path)
      if (place.kind === 'none') fail('ENOENT')
      if (place.kind === 'device' || place.kind === 'exe') fail('ENOTDIR')
      if (place.kind === 'memory' && this.memory(place).need(place.key).kind !== 'directory') fail('ENOTDIR')
      if (place.kind !== 'files' || place.key === '.') continue
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) {
        if (place.expected === true) continue
        fail('ENOENT')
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
  async at<T> (base: string, path: string, followLast: boolean, run: (found: Found) => Promise<T>): Promise<T> {
    const found = await this.resolve(base, path, followLast)
    try {
      return await run(found)
    } catch (error) {
      if (!isErrno(error, 'ENOTDIR') || !await this.#meetLinksOn(found)) throw error
      return await run(await this.resolve(base, path, followLast))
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

  /** The folder a descriptor or a preopen is: `path` is absolute. */
  openDirectory (path: string, flags = 0): DirectoryFile {
    return new DirectoryFile(path, flags, this.directories, async (now) => await this.stat('/', now, true))
  }

  /** `stat`, or with `follow` false `lstat`. `call` answers for the descriptors and the program behind `/dev` and `/proc`. */
  async stat (base: string, path: string, follow: boolean, call?: Call, storedOnly = false): Promise<FullFilestat> {
    return await this.at(base, path, follow, async (found) => {
      const stat = await this.#statFound(found, follow, call, storedOnly)
      if (stat === undefined) return await this.stat(base, path, follow, call, storedOnly)
      if (found.trailingSlash && stat.filetype !== Filetypes.DIRECTORY) fail('ENOTDIR')
      return stat
    })
  }

  /** Undefined when what is there turned out to be a link to follow. */
  async #statFound ({ place, path, trailingSlash }: Found, follow: boolean, call: Call | undefined, storedOnly: boolean): Promise<FullFilestat | undefined> {
    switch (place.kind) {
      case 'virtual': return virtualStat(path)
      case 'device': return deviceStat(path)
      case 'exe': {
        const bytes = call?.process.program.bytes ?? fail('ENOENT')
        return { dev: FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.REGULAR_FILE, size: BigInt(bytes.length), mtimNs: 0n }
      }
      case 'descriptor': {
        const descriptor = call?.fds.get(place.fd) ?? fail('ENOENT')
        return await descriptor.file.stat(call as Call)
      }
      case 'none': return fail('ENOENT')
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
      if (served !== undefined) return { dev: FILES_DEVICE, ino: inodeFor(path), filetype: Filetypes.REGULAR_FILE, size: BigInt(served.length), mtimNs: 0n }
      return place.expected === true ? virtualStat(path) : fail('ENOENT')
    }
    this.rootNames.meet(key)
    if (stat.isDirectory) return this.#directoryStat(key, stat)
    const target = await this.links.targetOf(key, stat)
    const names = BigInt(linkCount(fileAt(key)))
    if (target === undefined) return fileStatOf(this.nodes.find(key), this.nodes.inoOf(key), stat, names)
    if (follow || trailingSlash) return undefined
    return {
      ...fileStatOf(this.nodes.find(key), this.nodes.inoOf(key), stat),
      filetype: Filetypes.SYMBOLIC_LINK,
      size: BigInt(utf8.encode(target).length)
    }
  }

  #directoryStat (key: string, stat: FileStat): FullFilestat {
    const times = timesOf(this.nodes.find(key), stat)
    return {
      dev: FILES_DEVICE,
      ino: this.nodes.inoOf(key),
      filetype: Filetypes.DIRECTORY,
      size: BigInt(stat.size),
      ...times,
      mtimNs: stat.mtimeMs === 0 ? msToNs(0) : times.mtimNs
    }
  }

  async readlink (base: string, path: string, call: Call): Promise<string> {
    return await this.at(base, path, false, async ({ place }) => {
      if (place.kind === 'exe') return call.process.program.path
      if (place.kind === 'none') fail('ENOENT')
      if (place.kind === 'memory') {
        const node = this.memory(place).need(place.key)
        return node.kind === 'link' ? node.target : fail('EINVAL')
      }
      if (place.kind !== 'files' || place.key === '.') fail('EINVAL')
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) fail(place.expected === true ? 'EINVAL' : 'ENOENT')
      return await this.links.targetOf(place.key, stat) ?? fail('EINVAL')
    })
  }

  /** orivon.fs has no call that sets a time, so the times are kept here and hold until the file is next written. */
  async setTimes (base: string, path: string, follow: boolean, set: NewTimes): Promise<void> {
    await this.at(base, path, follow, async ({ place }) => {
      if (place.kind === 'none') fail('ENOENT')
      if (place.kind === 'memory') {
        const node = this.memory(place).need(place.key)
        node.times = timesAsked(node.times, set)
        return
      }
      if (place.kind !== 'files' || place.key === '.') return
      const stat = await statIfPresent(this.fs, place.key)
      if (stat === undefined) {
        if (place.expected !== true) fail('ENOENT')
        return
      }
      if (follow && await this.links.targetOf(place.key, stat) !== undefined) return await this.setTimes(base, path, follow, set)
      const node = this.nodes.of(place.key)
      node.set = { ...timesAsked(timesOf(node, stat), set), size: stat.size, hostMtimeMs: stat.mtimeMs }
    })
  }

  /** The names in the folder at `path`, `.` and `..` first. */
  async list (path: string, call: Call): Promise<ListingEntry[]> {
    const entry = (name: string): ListingEntry => ({ name, path: join(path, name) })
    const dots: ListingEntry[] = [
      { name: '.', path, filetype: Filetypes.DIRECTORY },
      { name: '..', path: parentOf(path), filetype: Filetypes.DIRECTORY }
    ]
    const place = placeOf(path)
    if (place.kind === 'virtual') return [...dots, ...this.#virtualNames(path, call).map((name) => entry(name))]
    if (place.kind === 'memory') return [...dots, ...this.memory(place).names(place.key).map((name) => entry(name))]
    if (place.kind !== 'files') fail('ENOTDIR')
    if (place.key !== '.') {
      const names = await ask(async () => await this.fs.readdir(place.key)).catch((error: unknown) => {
        if (place.expected === true && isErrno(error, 'ENOENT')) return [] as readonly string[]
        throw error
      })
      const served = programFolders(call.process).has(path) ? this.served?.names(path) ?? [] : []
      return [...dots, ...[...new Set([...names, ...served])].map((name) => entry(name))]
    }
    const names = new Set(await this.rootNames.list())
    if (path === '/') for (const name of ['dev', ...EXPECTED_FOLDERS, ABOVE_ROOT.slice(1)]) names.add(name)
    return [...dots, ...[...names].map((name) => entry(name))]
  }

  #virtualNames (path: string, call: Call): string[] {
    if (path === ABOVE_ROOT) return ['app']
    if (path === '/dev') return [...DEVICE_NAMES, 'fd', 'shm']
    if (path === '/proc') return ['self']
    if (path === '/proc/self') return ['exe', 'fd']
    return [...call.fds.entries()].map(([fd]) => String(fd))
  }
}
