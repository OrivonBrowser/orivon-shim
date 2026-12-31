// The app's files with what else a `spawn` gives its program from the site, as read-only files, and with the folders above
// them and the program's own folder there whether or not the app has made them. A program or a script among them may be
// run, as in the package of a Linux program.

import type { DirectoryEntry } from '../../contracts/fs-entries.js'
import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { OrivonError, OrivonErrorCode } from '../../contracts/errors.js'
import { diskName, diskPathApart, diskPathsOf, programName } from '../fs/disk-names.js'
import { hasLongName } from '../fs/name-bytes.js'
// Who takes a whole file may give it away, and a view of a pack is the pack.
import { ownBytes as owned } from '../fs/own-bytes.js'
import { onMadeElsewhere, subscribeToRemember } from '../fs/notices.js'
import type { Serves, SharedFiles, StoreFs } from '../fs/link-store.js'
import type { StatWithMode } from '../wasix/kernel/meta/record.js'
import { SHIPPED_MS, shippedMode } from '../wasix/kernel/programs/format.js'
import { askedNow, parentKey, Seen, tellShipped, weChanged } from '../wasix/kernel/vfs/seen.js'
import { mayBeSocket } from '../fs/socket-entries.js'
import { type ShippedFile, ShippedNames } from '../wasix/shipped-names.js'
import { isShared } from '../wasix/shared-bytes.js'
import { LEAST_BYTES, type SharedPart } from '../wasix/shared-reads.js'
import type { LaterFiles } from './later-files.js'
import type { LaterFile, ServedFile } from './protocol.js'

const orivonError = (code: OrivonErrorCode, message: string): OrivonError => Object.assign(new Error(message), { name: 'OrivonError', code })
/** Names of the app's own in one shipped folder that threads are told of: they ask about a folder with more. */
const MOST_OWN = 256
const READ_ONLY = 'a file the site serves a program is read-only'
const thereAlready = (): OrivonError => Object.assign(orivonError('exists', 'it is there'), { platformCode: 'EEXIST' })

/** What a shipped file is read from: its bytes in hand, or whoever fetches them. */
export interface Source {
  readonly stat: StatWithMode
  read (position: number, length: number): Promise<Uint8Array>
  close?: () => void
  /** Told when it is opened. */
  opened?: () => void
  /** All of it, where it is in hand. */
  readonly bytes?: Uint8Array
}

const held = (bytes: Uint8Array, stat: FileStat): Source => ({ stat, bytes, read: async (position, length) => bytes.slice(position, position + length) })

function fileOf ({ stat, read, close }: Source): FileHandle {
  let closed = false
  const refuse = async (): Promise<never> => { throw orivonError('denied', READ_ONLY) }
  return {
    id: 'served-file',
    closed: new Promise(() => {}),
    close: async () => {
      if (!closed) close?.()
      closed = true
    },
    read: async ({ position, length }) => await read(position, length),
    stat: async () => stat,
    sync: async () => {},
    write: refuse,
    truncate: refuse,
    readable: ({ start = 0, end = stat.size } = {}) => new ReadableStream({
      start: async (controller) => {
        if (end > start) controller.enqueue(owned(await read(start, end - start)))
        controller.close()
      }
    }),
    writable: () => new WritableStream({ write: refuse })
  }
}

async function unlessMissing<T> (work: Promise<T>, missing: T): Promise<T> {
  try {
    return await work
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'notFound') throw error
    return missing
  }
}

/** Files that are fetched when first opened, with who fetches them. */
export interface Later { readonly files: readonly LaterFile[], readonly fetched: LaterFiles }

const shipped = (size: number, mode: number, mtimeMs = SHIPPED_MS): StatWithMode => ({ size, isFile: true, isDirectory: false, mtimeMs, mode, uid: 0 })

export const laterSource = (file: LaterFile, fetched: LaterFiles): Source => ({
  stat: shipped(file.size, file.executable === true ? 0o755 : 0o644, file.mtime),
  read: async (position, length) => await fetched.read(file, position, length),
  close: () => { fetched.closed(file) },
  opened: () => { fetched.opened(file) }
})

/** The blocks of shared memory the files lie in, each once, and where in them each file is. */
function sharedOf (given: readonly ServedFile[]): SharedFiles | undefined {
  const blocks = new Map<ArrayBufferLike, number>()
  const places = new Map<string, SharedPart>()
  for (const { path, bytes } of given) {
    if (!isShared(bytes) || bytes.buffer.byteLength < LEAST_BYTES) continue
    const file = blocks.get(bytes.buffer) ?? blocks.size
    blocks.set(bytes.buffer, file)
    places.set(diskName(path), { file, from: bytes.byteOffset, size: bytes.length })
  }
  return blocks.size === 0 ? undefined : { files: [...blocks.keys()].map((block) => new Uint8Array(block)), places }
}

/** The files' paths and `folder` are from the root of the app's files, as the program names them; `folder` is `.` for the root itself. */
export function servedFilesFs (fs: StoreFs, given: readonly ServedFile[], from: string, later?: Later): StoreFs & Serves {
  // The kernel asks for each path under the name the disk has for it.
  const served = new Map<string, Source>(given.map(({ path, bytes, mode }) => [diskName(path), held(bytes, shipped(bytes.length, shippedMode(bytes, mode)))]))
  for (const file of later?.files ?? []) served.set(diskName(file.path), laterSource(file, (later as Later).fetched))
  const folder = diskName(from)
  /** What is served in each folder, by its path: looked up at every listing, so never searched for. */
  const inside = new Map<string, Map<string, DirectoryEntry>>()
  /** Lists `path` in the folder it is in, and that one in its own. */
  const list = (path: string, isFile: boolean): void => {
    for (let at = path, file = isFile; at !== '.'; file = false) {
      const slash = at.lastIndexOf('/')
      const parent = slash === -1 ? '.' : at.slice(0, slash)
      const name = at.slice(slash + 1)
      const known = inside.get(parent)
      if (known === undefined) inside.set(parent, new Map([[name, { name, isFile: file, isDirectory: !file }]]))
      else if (!known.has(name)) known.set(name, { name, isFile: file, isDirectory: !file })
      else return
      at = parent
    }
  }
  for (const path of served.keys()) list(path, true)
  /** Folders with shipped files in them, themselves or further in. */
  const holding: ReadonlySet<string> = new Set(inside.keys())
  if (folder !== '.') list(folder, false)
  const folders: ReadonlySet<string> = new Set([...inside.keys(), ...(folder === '.' ? [] : [folder])])
  const directory: FileStat = { size: 0, isFile: false, isDirectory: true, mtimeMs: SHIPPED_MS }
  const children = (of: string): DirectoryEntry[] => [...inside.get(of)?.values() ?? []]
  const lying = sharedOf(given)
  const names = lying === undefined ? undefined : ShippedNames.of([...served].map(([path, { stat }]): ShippedFile => {
    const part = lying.places.get(path)
    return { path: programName(path), size: stat.size, mode: stat.mode ?? 0o644, block: part?.file ?? 0, from: part?.from ?? 0, ask: part === undefined || stat.size === 0 || mayBeSocket(stat) || programName(path) !== path }
  }), [...folders].map((path) => programName(path)))
  if (names !== undefined) tellShipped(names)
  const shared = lying === undefined ? undefined : { ...lying, names }
  // A browser without it has the caller remove a folder in steps.
  const { rmdir } = fs as { readonly rmdir?: (path: string) => Promise<void> }
  const keep = (path: string): void => {
    if (served.has(path)) throw orivonError('denied', READ_ONLY)
  }
  /** A folder with shipped files in it stays: they would be left behind. */
  const stay = (path: string): void => {
    keep(path)
    if (holding.has(path)) throw orivonError('denied', 'the site serves files in this folder')
  }
  /** What the app's own folder was seen not to have: the folders of a project are mostly not there, and asking for each is a call to the page. */
  const seen = new Seen()
  let changes = 0
  /** Whether a folder above `path` was seen not to be there: then more has changed than the name. */
  const inNothing = (path: string): boolean => {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) if (seen.stat(path.slice(0, end)) === null) return true
    return false
  }
  /** Whether a change at `path`, which is no shipped folder, may give a shipped one a name that threads are not told to ask about. */
  const isNews = (path: string): boolean => {
    let above = path.lastIndexOf('/')
    while (above > 0 && !folders.has(path.slice(0, above))) above = path.lastIndexOf('/', above - 1)
    if (above <= 0) return false
    const below = path.indexOf('/', above + 1)
    return below === -1 || names?.asks(programName(path.slice(0, below))) !== true
  }
  /** What was seen of these paths is old, with the folders they are in; without any, all that was seen. */
  const changed = (...paths: string[]): void => {
    changes++
    if (names !== undefined) {
      if (paths.length === 0 || paths.some((path) => folders.has(path))) names.otherFolders()
      else if (paths.some(isNews)) names.over()
    }
    if (paths.length === 0 || paths.some(inNothing)) seen.forgetAll()
    else for (const path of paths) seen.forgetTree(path)
  }
  // A notice has the program's names.
  subscribeToRemember((path, _kind, others) => { changed(...[path, ...others ?? []].flatMap(diskPathsOf)) })
  onMadeElsewhere(() => { changed() })
  /** `run`, an answer of the app's own folder about `path`, or `missing`. Kept where nothing changed meanwhile. */
  const own = async <T>(path: string, run: () => Promise<T>, missing: T): Promise<T> => {
    const [before, asked] = [changes, askedNow()]
    const answer = await unlessMissing<T | undefined>(run(), undefined)
    if (answer !== undefined) return answer
    if (before === changes) seen.answered(path, null, asked)
    return missing
  }
  /** The names the app's own folder has at `path`. */
  const namesOf = async (path: string): Promise<readonly string[]> => {
    const known = seen.names(path)
    if (known !== undefined) return known
    const [before, asked] = [changes, askedNow()]
    const names = await own<readonly string[]>(path, async () => await fs.readdir(path), [])
    if (before === changes && seen.stat(path) !== null) seen.listed(path, names, undefined, asked)
    return names
  }
  /**
   * What `changes` was at when a folder was last listed for the sake of one name, and how many names in it are asked about one by one before it is
   * again, where something has changed since: a program that looks for each file it writes would else have ten thousand names listed for every one.
   */
  const lists = new Map<string, { readonly changes: number, left: number }>()
  const listFor = async (folder: string): Promise<void> => {
    const last = lists.get(folder)
    if (last !== undefined && last.changes !== changes && last.left-- > 0) return
    const before = changes
    const names = await namesOf(folder).catch(() => [])
    lists.set(folder, { changes: before, left: names.length >> 6 })
  }
  /** Whether the app has none of the served folder `path`, as far as the folders above it say: asked about from the top. */
  const lacks = async (path: string): Promise<boolean> => {
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      const at = path.slice(0, end)
      const known = seen.stat(at)
      if (known === null) return true
      if (known !== undefined) continue
      const [before, asked] = [changes, askedNow()]
      const real = await own(at, async () => await fs.stat(at), undefined)
      if (real === undefined) return true
      if (before === changes) seen.answered(at, real, asked)
    }
    const slash = path.lastIndexOf('/')
    // A folder it has too is listed once, which says it of every name in it: a call for each name else.
    if (slash !== -1 && seen.stat(path) === undefined) await listFor(path.slice(0, slash))
    return seen.stat(path) === null
  }
  // What a site ships is as old at every run, folders too: a cache made of it, fontconfig's, stays good. A folder the app
  // has put something of its own in keeps the time of its last change.
  const holdsOnlyShipped = async (path: string): Promise<boolean> => {
    const names = inside.get(path)
    return (await namesOf(path)).every((name) => names?.has(name) === true)
  }
  /** Whether nothing is at `path`, which the site does not serve, in a folder it serves files in: a program that looks for a module asks for a dozen such names in a row. */
  const missing = async (path: string): Promise<boolean> => {
    const slash = path.lastIndexOf('/')
    if (slash === -1 || !folders.has(path.slice(0, slash))) return false
    // Whether the app has the folder or not: it is there, and Linux looks for no such name in it.
    if (hasLongName(path)) throw Object.assign(orivonError('internal', `ENAMETOOLONG: name too long, '${path}'`), { platformCode: 'ENAMETOOLONG' })
    return await lacks(path)
  }
  /** The folder at `path` that the site serves, as the app's own there makes it look; undefined where the browser has to say. */
  const folderAt = (path: string): FileStat | undefined => {
    const real = seen.stat(path)
    if (real === null) return directory
    const names = real?.isDirectory === true ? seen.names(path) : undefined
    if (real === undefined || names === undefined) return undefined
    const served = inside.get(path)
    return holding.has(path) && names.every((name) => served?.has(name) === true) ? { ...real, mtimeMs: SHIPPED_MS } : real
  }
  /** Whether nothing of the app's is at `path`, under the name of its own that a disk may have it under beside another's either. */
  const isGone = (path: string): boolean => {
    if (seen.stat(path) !== null) return false
    const apart = diskPathApart(path)
    return apart === undefined || seen.stat(apart) === null
  }
  const glance = (name: string): StatWithMode | null | undefined => {
    const path = diskName(name)
    // The served folder that `path` is in, or that something it is in is missing from.
    let above = '.'
    let bare = false
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      const at = path.slice(0, end)
      if (!folders.has(at)) {
        // What lies in a file is no missing file.
        return served.has(at) || above === '.' || !(bare || isGone(at)) ? undefined : null
      }
      const known = bare ? null : seen.stat(at)
      if (known === null) bare = true
      else if (known?.isDirectory !== true) return undefined
      above = at
    }
    if (above === '.') return undefined
    const file = served.get(path)
    if (file !== undefined) return file.stat
    if (folders.has(path)) return bare ? directory : folderAt(path)
    return bare || isGone(path) ? null : undefined
  }
  const namesIn: Serves['namesIn'] = (name) => {
    const path = diskName(name)
    // The app has nothing of its own there: neither the folder nor, then, anything in it.
    let bare = false
    let age = 0
    for (let end = path.indexOf('/'); ; end = path.indexOf('/', end + 1)) {
      const at = end === -1 ? path : path.slice(0, end)
      if (!folders.has(at)) return undefined
      const known = bare ? null : seen.stat(at)
      if (!bare) age = Math.max(age, seen.age(at))
      if (known === null) bare = true
      else if (known?.isDirectory !== true) return undefined
      if (end === -1) break
    }
    const own = bare ? [] : seen.names(path)
    return own === undefined ? undefined : { names: [...new Set([...inside.get(path)?.keys() ?? [], ...own])].map((each) => programName(each)), age }
  }
  /** Asks what the app has at the served folder `path`, for what `seen` says of it. */
  const sees = async (path: string): Promise<void> => {
    if (await lacks(path) || seen.stat(path) !== undefined) return
    const [before, asked] = [changes, askedNow()]
    const real = await own(path, async () => await fs.stat(path), undefined)
    if (real !== undefined && before === changes) seen.answered(path, real, asked)
  }
  const learn = (name: string): boolean => {
    const path = diskName(name)
    if (names === undefined || !folders.has(path.split('/', 1)[0] as string)) return false
    const { turn } = names
    let age = 0
    for (let end = path.indexOf('/'); ; end = path.indexOf('/', end + 1)) {
      const at = end === -1 ? path : path.slice(0, end)
      if (!folders.has(at)) return true
      const known = seen.stat(at)
      // For the next look: what is asked of a file the site ships asks nothing of the folders above it.
      if (known === undefined) { void sees(at).catch(() => {}); return true }
      age = Math.max(age, seen.age(at))
      if (known === null) { names.stamp(programName(at), turn, age, undefined); return true }
      if (!known.isDirectory) { names.off(); return true }
      const own = seen.names(at)
      if (own !== undefined && own.length <= MOST_OWN) names.stamp(programName(at), turn, age, own.map((each) => programName(each)))
      if (end === -1) return true
    }
  }
  const notThere = (path: string): OrivonError => Object.assign(orivonError('notFound', `ENOENT: no such file or directory, '${path}'`), { platformCode: 'ENOENT' })
  /** Refuses a path that goes through a file the site ships, as the app's own folder, which knows nothing of that file, would not. */
  const notThroughFile = (path: string): void => {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      if (served.has(path.slice(0, end))) throw Object.assign(orivonError('internal', `ENOTDIR: not a directory, '${path}'`), { platformCode: 'ENOTDIR' })
    }
  }
  const changing = async <T>(paths: readonly string[], run: () => Promise<T>): Promise<T> => {
    changed(...paths)
    try { return await run() } finally { changed(...paths) }
  }
  /**
   * As `changing`, for what is made at `path`: a folder that the site alone has files in is missing from the store, which gets it when something
   * is made there. `moved` is what `path` is made of, where that has to be there.
   */
  const making = async <T>(path: string, paths: readonly string[], run: () => Promise<T>, moved?: string): Promise<T> => {
    try {
      return await changing(paths, run)
    } catch (error) {
      const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')))
      if ((error as { code?: unknown }).code !== 'notFound' || !folders.has(parent) || await unlessMissing(fs.stat(parent), undefined) !== undefined) throw error
      if (moved !== undefined && await unlessMissing(fs.stat(moved), undefined) === undefined) throw error
      return await changing([parent, ...paths], async () => {
        await fs.mkdir(parent, { recursive: true })
        for (let made = parent; made !== '.'; made = parentKey(made)) weChanged(made)
        return await run()
      })
    }
  }
  return {
    shared: () => shared,
    glance,
    namesIn,
    learn,
    bytesOf: (name) => served.get(diskName(name))?.bytes,
    serves: (name) => {
      const path = diskName(name)
      return served.has(path) ? 'file' : holding.has(path) ? 'folder' : undefined
    },
    servedAtRoot: () => children('.').map(({ name }) => programName(name)),
    stat: async (path) => {
      const file = served.get(path)
      if (file !== undefined) return file.stat
      if (!folders.has(path)) {
        if (await missing(path)) throw notThere(path)
        notThroughFile(path)
        return await fs.stat(path)
      }
      if (await lacks(path)) return directory
      const real = await own(path, async () => await fs.stat(path), directory)
      if (!real.isDirectory) return directory
      return real !== directory && holding.has(path) && await holdsOnlyShipped(path) ? { ...real, mtimeMs: SHIPPED_MS } : real
    },
    readdir: (async (path: string, ...options: [{ kinds: true }]) => {
      if (!folders.has(path)) {
        // The app's own folder has no such file: what it says would be taken for the file's not being there.
        notThroughFile(path + '/')
        return await fs.readdir(path, ...options)
      }
      const listed = await lacks(path) ? Promise.resolve([]) : own<ReadonlyArray<string | DirectoryEntry>>(path, async () => await fs.readdir(path, ...options), [])
      const real = await listed.catch(async (error: unknown) => {
        // The app has a file of its own where the site serves a folder.
        if ((await fs.stat(path)).isDirectory) throw error
        return []
      })
      const added = children(path)
      const names = new Set(added.map(({ name }) => name))
      return [...real.filter((entry) => !names.has(typeof entry === 'string' ? entry : entry.name)), ...(options[0]?.kinds === true ? added : added.map(({ name }) => name))]
    }) as StoreFs['readdir'],
    open: async (path, flags) => {
      const file = served.get(path)
      if (file === undefined) {
        if (!folders.has(path)) {
          notThroughFile(path)
          if (flags === 'r+') return await changing([path], async () => await fs.open(path, flags))
          if (flags !== 'r') return await making(path, [path], async () => await fs.open(path, flags))
          if (await missing(path)) throw notThere(path)
          return await fs.open(path, flags)
        }
        // A folder the app has not made opens as one it has: a program that lists it may open it before it asks what it is, and
        // a refusal would be remembered for every later look.
        if (flags.includes('x')) throw thereAlready()
        if (flags !== 'r') throw Object.assign(orivonError('internal', 'a folder is not written to'), { platformCode: 'EISDIR' })
        const real = await lacks(path) ? undefined : await own<FileHandle | undefined>(path, async () => await fs.open(path, flags), undefined)
        if (real !== undefined && (await real.stat()).isDirectory) return real
        await real?.close()
        return fileOf(held(new Uint8Array(0), directory))
      }
      if (flags.includes('x')) throw thereAlready()
      if (flags !== 'r') keep(path)
      file.opened?.()
      return fileOf(file)
    },
    readFile: async (path) => {
      const file = served.get(path)
      if (file === undefined && !folders.has(path) && await missing(path)) throw notThere(path)
      return file === undefined ? await fs.readFile(path) : owned(await file.read(0, file.stat.size))
    },
    writeFile: async (path, data) => { keep(path); await making(path, [path], async () => { await fs.writeFile(path, data) }) },
    mkdir: async (path, options) => {
      if (served.has(path)) throw thereAlready()
      if (folders.has(path) && options?.recursive !== true) throw thereAlready()
      await making(path, [path], async () => { await fs.mkdir(path, options) })
    },
    rm: async (path, options) => { keep(path); await changing([path], async () => { await fs.rm(path, options) }) },
    rename: async (from, to) => { stay(from); stay(to); await making(to, [from, to], async () => { await fs.rename(from, to) }, from) },
    ...(typeof rmdir === 'function' ? { rmdir: async (path: string) => { keep(path); await changing([path], async () => { await rmdir.call(fs, path) }) } } : {})
  }
}
