// orivon.fs with what was seen of it remembered (seen.ts): a look, a listing or a failure the answer to which is known
// costs no call, and every change the family makes goes through here, so what is remembered follows it. A written file
// is looked at through its handle, which is free, before it is closed. Calls on an open handle cost nothing and are
// made as they are.

import { type DirectoryEntry, listKinds, removeFolder } from '../browser-members.js'
import type { FileHandle, FileStat } from '../../../../contracts/handles.js'
import { hasLongName } from '../../../fs/name-bytes.js'
import { heldAWhile, isHeld, tellHeld, TRIES_IN_A_SECOND } from '../../../fs/while-held.js'
import { LOCK_NAME } from '../../../fs/link-lock.js'
import { onMadeElsewhere, onStateDoubted, onStore, subscribeToRemember, tellOthers } from '../../../fs/notices.js'
import { dataIdOf, LINK_DIR } from '../../../fs/store-keys.js'
import { isKnown, namesOf, onBytesMoved } from '../../../fs/links.js'
import type { StoreFs } from '../../../fs/link-store.js'
import { CREATE_IN_PLACE } from '../../../fs/flags.js'
import { isPickedPath } from '../picked/place.js'
import { Overtaken } from './overtaken.js'
import { StatAhead } from './stat-ahead.js'
import { onWindows } from './system.js'
import { type Asked, askedNow, heardChange, namesTurn, othersWere, parentKey, Seen, weChanged } from './seen.js'

/** A refusal shaped as the broker's, for what is answered without asking it. */
function refusal (platformCode: 'ENOENT' | 'EEXIST' | 'ENAMETOOLONG', call: string, path: string): Error {
  const code = platformCode === 'ENOENT' ? 'notFound' : platformCode === 'EEXIST' ? 'exists' : 'internal'
  return Object.assign(new Error(`${platformCode}: ${call} '${path}'`), { name: 'OrivonError', code, platformCode })
}

const isMissing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'notFound'

/** The state of the store of links (fs/link-lock.ts): a site with a hard link asks it at each look at a path. */
const LINK_STATE = `${LINK_DIR}/${LOCK_NAME}/free`

/**
 * The shim's own files of links are asked each time, but for the state, whose every change is told: a link another program made has to be met at the next look
 * (fs/links.ts), and the store's lock is polled.
 */
const inStore = (key: string): boolean => key === LINK_DIR || key.startsWith(`${LINK_DIR}/`)

export interface Remembered extends StoreFs {
  /** Whether nothing is at `path`, by what was seen of it: false where the store would have to say. */
  readonly absent: (path: string) => boolean
  /** Whether something is at `path`, by what was seen of it: false where the store would have to say. */
  readonly present: (path: string) => boolean
  /** What is at `path` and in it is asked again. */
  readonly forget: (path: string) => void
  /** What `stat` would answer, where that is known (fs/link-store.ts). */
  readonly glance: NonNullable<StoreFs['glance']>
  readonly namesIn: NonNullable<StoreFs['namesIn']>
  readonly bytesOf: NonNullable<StoreFs['bytesOf']>
  readonly learn: NonNullable<StoreFs['learn']>
  /** Whether `path` was seen to be a folder: what a path goes through needs no times. */
  readonly knownFolder: (path: string) => boolean
  /** The names in a folder, with what each is where the browser says (../browser-members.ts). */
  readonly entries: (path: string) => Promise<{ readonly names: readonly string[], readonly kinds?: ReadonlyMap<string, DirectoryEntry> | undefined }>
  /** Removes an empty folder in one step; false where the browser cannot, with nothing done. */
  readonly removeFolder: (path: string) => Promise<boolean>
  /** The family is over: nothing more is heard of the site. */
  readonly release: () => void
}

/** Files on their way to be closed at once. */
const MOST_LEAVING = 32

const shared = new WeakMap<StoreFs, { readonly fs: Remembered, holders: number }>()

/** One memory for each orivon.fs of a realm, which the families on it share. */
/** `raw` is `fs` before its names were turned into the disk's: what it knows without a call it is asked for by the program's. */
export function remembered (fs: StoreFs, raw: StoreFs = fs): Remembered {
  // A host given no files (one that runs programs on pipes alone) has nothing to remember, and no key to share it by.
  const key: StoreFs = typeof fs === 'object' && fs !== null ? fs : {} as StoreFs
  let held = shared.get(key)
  if (held === undefined) {
    held = { fs: over(fs, raw, () => { shared.delete(key) }, () => --held!.holders === 0), holders: 0 }
    shared.set(key, held)
  }
  held.holders++
  return held.fs
}

function over (fs: StoreFs, raw: StoreFs, forgotten: () => void, last: () => boolean): Remembered {
  const seen = new Seen()
  const overtaken = new Overtaken()
  // What another realm, or the page, changed through the shim: that path, its folder and what is inside are asked again.
  const changed = (paths: readonly string[]): void => {
    overtaken.happened(paths)
    for (const each of paths) {
      seen.forgetTree(each)
      unnamed((key) => key === each || key.startsWith(`${each}/`))
    }
  }
  const stopHearing = subscribeToRemember((path, _kind, others, family) => {
    if (family === true) return
    heardChange()
    changed([path, ...others ?? []])
  })
  const open = new Set<Tracked>()
  /**
   * Files on their way to be closed: all that was written of them is in the store, so whoever closed them does not wait. On Windows, which
   * may refuse to remove or rename an open file, what does that waits for them, and whoever closes a written one waits too: the page may be the next to move it.
   */
  const leaving = new Set<Promise<void>>()
  /** The last look at a written file that is being closed, by its path: whoever looks next waits for that one. */
  const lastLooks = new Map<string, Promise<unknown>>()
  // Those of now: a program that goes on opening and closing files leaves none to wait for in the end.
  const left = async (): Promise<void> => { await Promise.all([...leaving]) }
  const leftHere = async (): Promise<void> => { if (onWindows()) await left() }
  /** The open files whose names may be another's now: what they answer is no longer told of their paths. */
  const unnamed = (which: (key: string) => boolean): void => {
    for (const handle of open) if (handle.key !== undefined && which(handle.key)) handle.stale = true
  }
  // A file goes to and from the hidden one of its hard link with whatever has it open.
  onBytesMoved((from, to) => { for (const handle of open) if (handle.key === from) handle.key = to })
  /** The hidden file of a hard link that is no more, whose bytes are under a name again. */
  const isNobodys = (key: string | undefined): boolean => {
    const id = key === undefined ? undefined : dataIdOf(key)
    return id !== undefined && namesOf(id).length === 0
  }
  // A realm that changed the links says so: the state read before is old.
  // A read of the state on its way when this is heard may answer with the one before.
  const stateChanged = (): void => { heardChange(); overtaken.happened([LINK_STATE]); seen.forgetTree(LINK_STATE) }
  onStore((change) => {
    // This family's own change, whose paths it was told with the answer.
    if (change.kind === 'links') { if (!isKnown(change)) stateChanged() }
    // A mode that was set elsewhere: records.ts has it by now, and what threads were told of the file is old.
    else if (change.kind === 'record') namesTurn.over()
  })
  onStateDoubted(stateChanged)
  // A link or a rename of one that another realm made for this one may have changed any path.
  onMadeElsewhere((paths) => {
    heardChange()
    if (paths !== undefined) { changed(paths); return }
    overtaken.everything()
    seen.forgetAll()
    unnamed(() => true)
  })

  /** Whether the system would refuse to open or remove what is at `path` whoever has it open: a folder, or a file nobody may write. */
  const refusedForGood = async (path: string): Promise<boolean> => {
    const stat: (FileStat & { readonly mode?: number }) | undefined = await fs.stat(path).catch(() => undefined)
    return stat !== undefined && (stat.isDirectory || ((stat.mode ?? 0o200) & 0o200) === 0)
  }
  /** `run`, made again on Windows while somebody else has open what it opens, makes or removes: another program of the site, or one that looks at every new file. */
  const past = async <T>(path: string, run: () => Promise<T>, folder = false): Promise<T> => {
    let long = false
    const began = performance.now()
    const tell = (tried: number, done: boolean): void => { tellHeld(path, tried, began, done) }
    for (let tried = 0; ; tried++) {
      try {
        const answer = await run()
        tell(tried, true)
        return answer
      } catch (error) {
        if (!onWindows() || !isHeld(error) || isPickedPath(path) || (!folder && tried === 0 && await refusedForGood(path))) throw error
        // What is refused for a file somebody has open passes.
        if (tried === TRIES_IN_A_SECOND && !folder) long = await fs.stat(path).then((stat) => stat.isFile, () => false)
        if (await heldAWhile(tried, long)) continue
        tell(tried, false)
        throw error
      }
    }
  }

  /** What Linux says of `path`, at which nothing was seen to be: that a name on the way is too long, unless the folder it would be in is not there either. */
  const nothingAt = (call: string, path: string): Error => {
    if (hasLongName(path)) {
      const names = path.split('/')
      const above = names.slice(0, names.findIndex(hasLongName)).join('/')
      if (above === '' || seen.stat(above) !== null) return refusal('ENAMETOOLONG', call, path)
    }
    return refusal('ENOENT', call, path)
  }

  /** `keep` and `gone` are told when it was asked. */
  const look = async <T>(key: string, run: () => Promise<T>, keep: (answer: T, asked: Asked) => void, gone?: (asked: Asked) => void): Promise<T> => {
    const left = overtaken.look(key)
    const asked = askedNow()
    let answer: T
    try {
      answer = await run()
    } catch (error) {
      if (left.done() && gone !== undefined && isMissing(error)) gone(asked)
      throw error
    }
    if (left.done()) keep(answer, asked)
    return answer
  }

  /** `took` is the name that a change which succeeds took away, `gave` the one it made where nothing may have been. `names`: it is a change of names, which root-names.ts tells the watchers. */
  const change = async <T>(keys: readonly string[], run: () => Promise<T>, done: () => void, { took, gave, names = took !== undefined || gave !== undefined }: { readonly took?: string, readonly gave?: string, readonly names?: boolean } = {}): Promise<T> => {
    const end = overtaken.change(keys)
    const saw = new Map(keys.map((key) => [key, seen.saw(key)]))
    for (const key of keys) seen.written(key)
    try {
      const answer = await run()
      if ((took !== undefined && saw.get(took) !== true) || (gave !== undefined && saw.get(gave) === true)) othersWere()
      done()
      for (const key of keys) if (!inStore(key)) tellOthers(key, names)
      return answer
    } catch (error) {
      // Somebody else made what was seen not to be there, or took away what was: how a program learns that it is another's turn.
      const code = (error as { code?: unknown } | null)?.code
      if ((code === 'exists' && keys.some((key) => saw.get(key) === false)) || (code === 'notFound' && keys.some((key) => saw.get(key) === true))) othersWere()
      for (const key of keys) seen.forgetTree(key)
      if (gave !== undefined && code === 'exists') seen.noted(gave, true)
      if (took !== undefined && keys.length === 1 && code === 'notFound') seen.noted(took, false)
      throw error
    } finally {
      for (const key of keys) weChanged(key)
      end()
    }
  }

  interface Tracked { key: string | undefined, stale: boolean }

  /** Open files under a name that moved are under the new one; those that lost their name are under none. */
  const moved = (from: string, to: string | undefined): void => {
    for (const handle of open) {
      const { key } = handle
      if (key === undefined) continue
      if (key === from || key.startsWith(`${from}/`)) handle.key = to === undefined ? undefined : `${to}${key.slice(from.length)}`
      else if (to !== undefined && (key === to || key.startsWith(`${to}/`))) handle.key = undefined
    }
  }

  const tracked = (real: FileHandle, key: string, written: boolean, onlyRead = false): FileHandle => {
    const at: Tracked = { key, stale: false }
    open.add(at)
    let since = seen.date()
    let dirty = written
    /** Whether the handle was asked since it last wrote. */
    let looked = false
    const stat = async (): Promise<FileStat> => await look(at.key ?? '', async () => await real.stat(), (answer) => {
      if (at.key === undefined || at.stale || inStore(at.key)) return
      seen.fromHandle(at.key, answer, since)
      looked = true
    })
    const write = async <T>(run: () => Promise<T>): Promise<T> => {
      dirty = true
      looked = false
      const answer = await change(at.key === undefined ? [] : [at.key], run, () => { if (at.key !== undefined && !inStore(at.key)) seen.noted(at.key, true) })
      // Which names the file has now is not known: what was seen of any is old.
      if (at.stale || isNobodys(at.key)) othersWere()
      since = seen.date()
      return answer
    }
    return Object.assign(Object.create(real) as FileHandle, {
      id: real.id,
      closed: real.closed,
      read: async (opts: Parameters<FileHandle['read']>[0]) => await real.read(opts),
      write: async (opts: Parameters<FileHandle['write']>[0]) => await write(async () => await real.write(opts)),
      truncate: async (length: number) => { await write(async () => { await real.truncate(length) }) },
      sync: async () => { await real.sync() },
      stat,
      close: async () => {
        const { key } = at
        // What was written is looked at while the handle is there to ask, which costs nothing.
        let last: Promise<unknown> | undefined
        if (dirty && key !== undefined && !at.stale && !looked && !inStore(key)) {
          last = stat().catch(() => {}).finally(() => { if (lastLooks.get(key) === last) lastLooks.delete(key) })
          lastLooks.set(key, last)
        }
        const closed = (last === undefined ? real.close() : last.then(async () => { await real.close() })).finally(() => { open.delete(at) })
        if ((!onlyRead && onWindows()) || leaving.size >= MOST_LEAVING) { await closed; return }
        const gone = closed.catch(() => {}).finally(() => { leaving.delete(gone) })
        leaving.add(gone)
      }
    })
  }

  const opened = async (path: string, flags: string): Promise<FileHandle> => {
    try {
      return await past(path, async () => await fs.open(path, flags))
    } catch (error) {
      // The browser may count a file that is on its way out as open.
      if (leaving.size === 0 || (error as { code?: unknown } | null)?.code !== 'limit') throw error
      await left()
      return await fs.open(path, flags)
    }
  }

  const lookAt = async (path: string): Promise<FileStat> => await look(path, async () => await fs.stat(path), (answer, asked) => { if (!inStore(path)) seen.answered(path, answer, asked) },
    (asked) => { if (!inStore(path)) seen.answered(path, null, asked) })

  const entries = async (path: string): Promise<{ readonly names: readonly string[], readonly kinds?: ReadonlyMap<string, DirectoryEntry> | undefined }> => {
    const known = seen.names(path)
    if (known !== undefined) return { names: known, kinds: seen.kinds(path) }
    if (seen.stat(path) === null) throw nothingAt('readdir', path)
    return await look(path, async () => await listKinds(fs, path), (answer, asked) => { seen.listed(path, answer.names, answer.kinds, asked) },
      (asked) => { seen.answered(path, null, asked) })
  }

  /** The looks asked for ahead of the program, by path: one that comes there waits for the answer. */
  const looking = new Map<string, Promise<unknown>>()
  const ahead = new StatAhead({
    names: async (folder) => (await entries(folder)).names,
    known: (path) => looking.has(path) || seen.stat(path) !== undefined,
    look: async (path) => {
      const one = lookAt(path).catch(() => {}).finally(() => { looking.delete(path) })
      looking.set(path, one)
      await one
    }
  })

  return {
    async stat (path) {
      if (inStore(path)) return await lookAt(path)
      if (!isPickedPath(path)) ahead.looks(path)
      let known = seen.stat(path)
      const underway = known === undefined ? lastLooks.get(path) ?? looking.get(path) : undefined
      if (underway !== undefined) {
        await underway
        known = seen.stat(path)
      }
      if (known === null) throw nothingAt('stat', path)
      return known ?? await lookAt(path)
    },
    // The names alone, whatever is asked: `entries` is the one with kinds.
    readdir: (async (path: string) => {
      if (inStore(path)) return await fs.readdir(path)
      const known = seen.names(path)
      if (known !== undefined) return known
      if (seen.stat(path) === null) throw nothingAt('readdir', path)
      return await look(path, async () => await fs.readdir(path), (names, asked) => { seen.listed(path, names, undefined, asked) },
        (asked) => { seen.answered(path, null, asked) })
    }) as StoreFs['readdir'],
    entries,
    async removeFolder (path) {
      await leftHere()
      const end = overtaken.change([path])
      seen.written(path)
      try {
        if (!await past(path, async () => await removeFolder(fs, path), true)) return false
        seen.gone(path)
        moved(path, undefined)
        tellOthers(path, true)
        return true
      } catch (error) {
        seen.forgetTree(path)
        throw error
      } finally {
        weChanged(path)
        end()
      }
    },
    async readFile (path) {
      if (path !== LINK_STATE) return await fs.readFile(path)
      const held = seen.bytes(path)
      if (held !== undefined) return held
      return await look(path, async () => await fs.readFile(path), (data) => { seen.read(path, data) })
    },
    held: (path) => seen.bytes(path),
    hold (path, data) { seen.read(path, data) },
    async writeFile (path, data) {
      await change([path], async () => { await fs.writeFile(path, data) }, () => { seen.made(path) })
    },
    async mkdir (path, options) {
      const known = inStore(path) || options?.recursive === true ? undefined : seen.stat(path)
      if (known !== undefined && known !== null) throw refusal('EEXIST', 'mkdir', path)
      await change([path], async () => { await fs.mkdir(path, options) }, () => {
        if (options?.recursive !== true) { seen.madeFolder(path); return }
        for (let key = path; key !== '.'; key = parentKey(key)) { seen.made(key); weChanged(key) }
      }, options?.recursive === true ? { names: true } : { gave: path })
    },
    async rm (path, options) {
      if (!inStore(path) && seen.stat(path) === null) throw nothingAt('rm', path)
      await leftHere()
      await change([path], async () => { await past(path, async () => { await fs.rm(path, options) }, options?.recursive === true) }, () => {
        if (options?.recursive === true) seen.forgetTree(path)
        seen.gone(path)
        moved(path, undefined)
      }, { took: path })
    },
    async rename (from, to) {
      await leftHere()
      await change([from, to], async () => { await fs.rename(from, to) }, () => {
        if (from === to) return
        seen.forgetTree(from)
        seen.forgetTree(to)
        seen.made(to)
        seen.gone(from)
        moved(from, to)
      }, { took: from })
    },
    async open (path, flags) {
      const creates = /^[wa]/.test(flags) || flags === CREATE_IN_PLACE
      const known = inStore(path) ? undefined : seen.stat(path)
      if (known === null && !creates) throw nothingAt('open', path)
      if (known !== undefined && known !== null && flags.includes('x')) throw refusal('EEXIST', 'open', path)
      if (!creates) {
        const real = await look(path, async () => await opened(path, flags), () => { if (!inStore(path)) seen.met(path) }, (asked) => { if (!inStore(path)) seen.answered(path, null, asked) })
        return tracked(real, path, false, flags === 'r')
      }
      const real = await change([path], async () => await opened(path, flags), () => { seen.made(path) }, flags.includes('x') ? { gave: path } : { names: true })
      return tracked(real, path, flags.startsWith('w'))
    },
    glance (path) {
      if (inStore(path)) return undefined
      const known = seen.stat(path)
      return known === undefined ? raw.glance?.(path) : known
    },
    namesIn: (path) => raw.namesIn?.(path),
    bytesOf: (path) => raw.bytesOf?.(path),
    learn: (path) => raw.learn?.(path) ?? false,
    present: (path) => (seen.stat(path) ?? null) !== null,
    absent: (path) => seen.stat(path) === null && !hasLongName(path),
    forget (path) { seen.forgetTree(path) },
    knownFolder: (path) => seen.isFolder(path),
    serves: (path) => raw.serves?.(path),
    shared: () => raw.shared?.(),
    servedAtRoot: () => raw.servedAtRoot?.() ?? [],
    release () {
      if (!last()) return
      stopHearing()
      seen.forgetAll()
      forgotten()
    }
  }
}
