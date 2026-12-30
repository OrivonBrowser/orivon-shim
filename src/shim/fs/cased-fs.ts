// `orivon.fs` over a disk that may take two of Linux's names for one: `A` and `a` everywhere on Windows and on macOS as it
// comes, and on macOS a letter written whole and in parts. The names of a program stay as many files as it made:
//
// - The first of such names is on the disk under its own name. Only one that would meet another there is kept apart, as
//   case-names.ts says, and is read back under its own.
// - A name is there only where its folder lists exactly that name (name-lists.ts): no call is made for another file's.
// - A new file is made with a call that fails where the disk has one it takes for the name, so that nothing another program
//   made a moment ago is written over. A name taken by `rename`, and a file the page writes in synchronous code, whose
//   channel opens none, are looked for just before instead.
//
// A folder of the person's own (`userSelected`) keeps its disk's rules and does not come here (picked-case.ts).

import { isPickedPath } from '../worker/picked-client.js'
import { ownBytes } from './own-bytes.js'
import { SYNCHRONOUS } from '../worker/sync-channel.js'
import { apartSegment, mayMeetUnseen, meetingKey } from './case-names.js'
import { onWindows } from './host-system.js'
import { isShimFolder, ROOT_INDEX_DIR } from './shim-folders.js'
import { changedNames, type Drive, forgetEverywhere, isMissing, NameLists, notThere, partsOf, type Place, type RawFs, type Steps, under } from './name-lists.js'

/** How often a call begins again because the disk turned out other than what was remembered of it. */
const ROUNDS = 4
/** The same for a name that another program may be making and taking away all the time, as a lock is. */
const TURNS = 16
/** The flags that make a file, as those that only make one. */
const MAKING: Readonly<Record<string, string>> = { w: 'wx', 'w+': 'wx+', a: 'ax', 'a+': 'ax+' }

const isExists = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'exists'
const isFull = (error: unknown): boolean => (error as { platformCode?: unknown } | null)?.platformCode === 'EMFILE'

/** Runs `steps`, each call as soon as the one before has answered. */
function runNow<T> (steps: Steps<T>): T {
  for (let step = steps.next(); ;) {
    if (step.done === true) return step.value
    let answer: unknown
    try {
      answer = step.value()
    } catch (error) {
      step = steps.throw(error)
      continue
    }
    step = steps.next(answer)
  }
}

async function runLater<T> (steps: Steps<T>): Promise<T> {
  for (let step = steps.next(); ;) {
    if (step.done === true) return step.value
    let answer: unknown
    try {
      answer = await step.value()
    } catch (error) {
      step = steps.throw(error)
      continue
    }
    step = steps.next(answer)
  }
}

const listsOf = new WeakMap<object, NameLists>()

function listsFor (key: object): NameLists {
  let lists = listsOf.get(key)
  if (lists === undefined) listsOf.set(key, lists = new NameLists())
  return lists
}

/** Paths that came with the disk's names already, while the page answers a thread's call (`givenByDisk`): that thread has looked. */
let given: ReadonlyMap<string, string> | undefined

/** The shim's own folders have no two names that meet, but for the one that has the site's. */
const goesPlain = (path: string): boolean => {
  const parts = partsOf(path)
  const [first] = parts
  return first === undefined || parts.includes('..') || path.startsWith('/') || (isShimFolder(first) && first !== ROOT_INDEX_DIR) || isPickedPath(parts.join('/'))
}

class CasedFs {
  readonly fs: RawFs
  readonly lists: NameLists
  readonly blocking: boolean
  readonly #drive: Drive

  constructor (fs: RawFs, key: object, blocking: boolean) {
    this.fs = fs
    this.lists = listsFor(key)
    this.blocking = blocking
    this.#drive = blocking ? runNow : runLater
  }

  run<T> (steps: Steps<T>): T | Promise<T> { return this.#drive(steps) }

  * #ask (member: string, ...args: readonly unknown[]): Steps<any> {
    return (yield () => this.fs[member]!(...args))
  }

  * place (path: string, sure = false, but?: string): Steps<Place> {
    const known = given?.get(path)
    if (known !== undefined || goesPlain(path)) return { path: known ?? path, folder: '', name: '', disk: '', state: 'unknown' }
    return yield * this.lists.place(this.fs, this.#drive, path, sure, but)
  }

  /** What the disk said does not fit what was remembered of the folder `path` is in: nothing is of one the shim's own rule names. */
  #doubt (place: Place): void { if (place.name !== '') this.lists.forget(place.lacking ?? place.folder) }

  /** Whether nothing was there, as far as is remembered: then an answer that something is may be of another file. */
  #lacks (place: Place): boolean { return place.state === 'absent' || place.lacking !== undefined }

  /** A call that only looks: made for the name the disk would have, and what it finds under one that was not listed is checked. */
  * look (path: string, member: string, args: readonly unknown[]): Steps<unknown> {
    for (let round = 1; ; round++) {
      const place = yield * this.place(path)
      if (place.state === 'meets' || place.state === 'nowhere') throw notThere(path)
      let answer: unknown
      try {
        answer = yield * this.#ask(member, place.path, ...args)
      } catch (error) {
        if (round === ROUNDS || place.state !== 'there' || !isMissing(error)) throw error
        // Gone since it was listed, or it has another name by now.
        this.#doubt(place)
        const now = yield * this.place(path)
        if (now.state !== 'there' || now.path === place.path) throw error
        continue
      }
      if (!this.#lacks(place)) return answer
      this.#doubt(place)
      let stands = false
      try {
        const now = yield * this.place(path)
        stands = (now.state === 'there' && now.path === place.path) || round === ROUNDS
      } finally {
        if (!stands && member === 'open') yield * this.#shut(answer)
      }
      if (stands) return answer
    }
  }

  * #shut (handle: unknown): Steps<void> {
    yield () => (handle as { close: () => unknown }).close()
  }

  /** Where `path` is, for a call that changes it: nothing is changed under a name that was not listed. */
  * #found (path: string): Steps<Place> {
    for (let round = 1; ; round++) {
      const place = yield * this.place(path)
      if (place.state === 'meets' || place.state === 'nowhere') throw notThere(path)
      if (!this.#lacks(place)) return place
      // Its refusal is the answer: there is nothing.
      yield * this.#ask('stat', place.path)
      if (round === ROUNDS) throw notThere(path)
      this.#doubt(place)
    }
  }

  * change (path: string, member: string, args: readonly unknown[]): Steps<unknown> {
    for (let round = 1; ; round++) {
      const place = yield * this.#found(path)
      try {
        // Else the hidden one would come back under the name just removed.
        if (member === 'rm' && place.hidden !== undefined) yield * this.#ask(member, under(place.folder, place.hidden), ...args)
        const answer = yield * this.#ask(member, place.path, ...args)
        if (member === 'rm' || member === 'rmdir') this.#gone(place)
        return answer
      } catch (error) {
        // A tree that could not be removed whole.
        if (member === 'rm') forgetEverywhere(place.path)
        if (round === ROUNDS || place.state !== 'there' || !isMissing(error)) throw error
        this.#doubt(place)
        if ((yield * this.place(path)).path === place.path) throw error
      }
    }
  }

  /** Told of a name in a folder that is not listed too: another realm may remember what was in the folder of that name. */
  #gone (place: Place): void {
    forgetEverywhere(place.path)
    if (place.name !== '') changedNames(place.folder, [{ name: place.name, disk: undefined }])
  }

  #came (place: Place, disk: string): void { if (place.name !== '') changedNames(place.folder, [{ name: place.name, disk }]) }

  /**
   * `make` with the place of a name that may not be there yet: `at` where it is (`there`) or goes, and the disk's name of
   * it. Where `make` finds that the disk has something it takes for the name, the folder is listed again. One that meets
   * nothing listed and is refused all the same is kept apart too where the disk may know more than the rule; else it was
   * that very name, gone again since, and two programs would both have the file that only one of them may make.
   */
  * #making<T> (path: string, make: (at: string, place: Place, disk: string) => Steps<T>, but?: string): Steps<T> {
    let failure: unknown
    for (let round = 1, most = ROUNDS; round <= most; round++) {
      const place = yield * this.place(path, true, but)
      if (place.state === 'nowhere') throw notThere(path)
      if (place.lacking !== undefined) {
        // The disk may find a folder of another case where one on the way is not listed, and would make the file in it.
        yield * this.#ask('stat', place.path.slice(0, place.path.lastIndexOf('/')))
        if (round >= ROUNDS) throw notThere(path)
        this.#doubt(place)
        continue
      }
      if (place.state === 'there' || place.state === 'unknown') return yield * make(place.path, place, place.disk)
      const unseen = mayMeetUnseen(place.disk)
      if (!unseen) most = TURNS
      const disk = place.state === 'meets' || (unseen && round > 2) ? apartSegment(place.disk) : place.disk
      this.lists.fits(disk, path)
      try {
        return yield * make(under(place.folder, disk), place, disk)
      } catch (error) {
        if (!isExists(error)) throw error
        failure = error
        this.lists.forget(place.folder)
      }
    }
    throw failure
  }

  /** Throws `exists` where the disk has something at `at`. */
  * #free (at: string): Steps<void> {
    try {
      yield * this.#ask('stat', at)
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
    throw Object.assign(new Error('EEXIST: the disk takes another name for this one'), { name: 'OrivonError', code: 'exists', platformCode: 'EEXIST' })
  }

  open (path: string, flags: string): Steps<unknown> {
    if (flags.startsWith('r')) return flags.includes('+') ? this.change(path, 'open', [flags]) : this.look(path, 'open', [flags])
    const cased = this
    return this.#making(path, function * (at, place, disk) {
      if (place.state === 'there' || place.state === 'unknown') {
        return yield * cased.#ask('open', at, flags)
      }
      const handle = yield * cased.#ask('open', at, MAKING[flags] ?? flags)
      cased.#came(place, disk)
      return handle
    })
  }

  writeFile (path: string, args: readonly unknown[]): Steps<void> {
    const cased = this
    return this.#making(path, function * (at, place, disk) {
      if (place.state !== 'there' && place.state !== 'unknown') {
        yield * cased.#claim(at)
        cased.#came(place, disk)
      }
      yield * cased.#ask('writeFile', at, ...args)
    })
  }

  /** Makes the empty file at `at`, or fails with `exists`; where no file can be opened, says whether the name is free. */
  * #claim (at: string): Steps<void> {
    if (typeof this.fs['open'] !== 'function') { yield * this.#free(at); return }
    let handle: unknown
    try {
      handle = yield * this.#ask('open', at, 'wx')
    } catch (error) {
      if (!isFull(error)) throw error
      yield * this.#free(at)
      return
    }
    yield * this.#shut(handle)
  }

  * mkdir (path: string, options: { readonly recursive?: boolean } | undefined): Steps<void> {
    if (options?.recursive !== true) { yield * this.#makeFolder(path, options); return }
    const known = given?.get(path)
    if (known !== undefined || goesPlain(path)) { yield * this.#ask('mkdir', known ?? path, options); return }
    const parts = partsOf(path)
    for (let end = 1, again = 0; end <= parts.length; end++) {
      const at = parts.slice(0, end).join('/')
      const place = yield * this.place(at, true)
      if (place.state === 'there' && end < parts.length) continue
      if (place.state === 'there' || place.state === 'unknown') {
        // What is no folder, or is not known: the disk makes the rest, or says why not. In a root that is not listed there are folders that are.
        const whole = end === parts.length ? place : yield * this.place(path, true)
        if (end < parts.length && (whole.state !== 'unknown' || whole.lacking !== undefined)) continue
        // Asked to make what is there, as a program asks before each write, the page would say to every realm that it is new.
        if (whole.state === 'there' && (yield * this.#isFolder(whole.path))) return
        yield * this.#ask('mkdir', whole.path, options)
        this.#came(place, place.disk)
        return
      }
      try {
        yield * this.#makeFolder(at, undefined)
      } catch (error) {
        // Another program made it meanwhile: as good, and if it is a file what comes next says so.
        if (!isExists(error) || ++again === ROUNDS) throw error
        end--
      }
    }
  }

  * #isFolder (at: string): Steps<boolean> {
    try {
      return ((yield * this.#ask('stat', at)) as { isDirectory: boolean }).isDirectory
    } catch (error) {
      if (isMissing(error)) return false
      throw error
    }
  }

  #makeFolder (path: string, options: object | undefined): Steps<void> {
    const cased = this
    return this.#making(path, function * (at, place, disk) {
      const folder = under(place.folder, disk)
      const stamp = cased.lists.stampNow()
      // What was in one of that name before is not in this one.
      if (place.state === 'absent' || place.state === 'meets') forgetEverywhere(folder)
      yield * cased.#ask('mkdir', at, ...options === undefined ? [] : [options])
      cased.#came(place, disk)
      if (place.state === 'absent' || place.state === 'meets') cased.lists.made(folder, stamp)
    })
  }

  /**
   * Windows renames by a handle on the file: of two renames of one name the second would take it from where the first has just
   * put it, and both would be told that they have it. So there the renames that share a name take turns, from before they look:
   * who waits for a name then has it before the one that gave it back takes it again. A blocking call cannot wait for a turn.
   */
  * rename (from: string, to: string): Steps<void> {
    const names = this.blocking || !onWindows() ? [] : [from, to].map((path) => meetingKey(partsOf(path).join('/')))
    const held: Array<() => void> = []
    try {
      // In one order, so that no two wait for each other.
      for (const name of [...new Set(names)].sort()) held.push((yield () => alone('moved', name)) as () => void)
      yield * this.#rename(from, to)
    } finally {
      for (const release of held) release()
    }
  }

  * #rename (from: string, to: string): Steps<void> {
    let source: Place
    try {
      source = yield * this.#found(from)
      // What is wrong with the first name is said before anything of the second.
      if (source.state === 'unknown') yield * this.#ask('stat', source.path)
    } catch (error) {
      if (isMissing(error)) yield * this.#goesThroughFile(from, to)
      throw error
    }
    const cased = this
    const moved = function * (at: string, target: Place, disk: string): Steps<void> {
      yield * cased.#ask('rename', source.path, at)
      for (const each of [source.path, at]) forgetEverywhere(each)
      if (source.state === 'there' && source.folder === target.folder && source.name === target.name) return
      cased.#gone(source)
      cased.#came(target, disk)
    }
    // A name that only its own case changes meets nothing but itself.
    const own = under(source.folder, source.disk)
    yield * this.#making(to, function * (at, target, disk) {
      if (target.state === 'there' || target.state === 'unknown') { yield * moved(at, target, disk); return }
      const release = (yield () => cased.blocking ? undefined : alone('name', at)) as (() => void) | undefined
      try {
        // The disk would find the file itself there.
        const itself = source.folder === target.folder && meetingKey(source.disk) === meetingKey(disk)
        if (!itself) yield * cased.#free(at)
        yield * moved(at, target, disk)
      } finally {
        release?.()
      }
    }, own)
  }

  /** Linux looks at the folders of both names before it looks for the first: throws where `path` goes through a file, unless the folder of `from` is missing itself. */
  * #goesThroughFile (from: string, path: string): Steps<void> {
    const [first, above] = [from, path].map((each) => partsOf(each).slice(0, -1).join('/')) as [string, string]
    if (above === '' || (first !== '' && (yield * this.place(first)).state !== 'there')) return
    const place = yield * this.place(above)
    if (place.state !== 'there') return
    const { isDirectory } = (yield * this.#ask('stat', place.path)) as { isDirectory: boolean }
    if (!isDirectory) throw Object.assign(new Error(`ENOTDIR: not a directory, rename '${path}'`), { name: 'OrivonError', code: 'internal', platformCode: 'ENOTDIR' })
  }

  * readdir (path: string, args: readonly unknown[]): Steps<unknown> {
    for (let round = 1; ; round++) {
      const place = partsOf(path).length === 0 ? undefined : yield * this.place(path)
      if (place?.state === 'meets' || place?.state === 'nowhere') throw notThere(path)
      // The shim's own, or the disk's names asked for: as they are.
      if (place !== undefined && place.name === '') return yield * this.#ask('readdir', place.path, ...args)
      const folder = place === undefined ? '' : partsOf(place.path).join('/')
      try {
        const { list, answer } = yield * this.lists.read(this.fs, folder, args)
        if (place !== undefined && this.#lacks(place) && round < ROUNDS) {
          this.#doubt(place)
          const now = yield * this.place(path)
          if (now.state !== 'there' || now.path !== place.path) continue
        }
        return answer.flatMap((entry) => {
          const name = this.lists.shown(list, typeof entry === 'string' ? entry : entry.name)
          return name === undefined ? [] : [typeof entry === 'string' ? name : { ...entry, name }]
        })
      } catch (error) {
        if (round === ROUNDS || place?.state !== 'there' || !isMissing(error)) throw error
        this.#doubt(place)
      }
    }
  }
}

/** The last of each turn on its way here, where the realm has no locks. */
const turns = new Map<string, Promise<void>>()

/**
 * One rename at a time, in every realm of the page: `name`, to names that meet, where each looks whether its name is free and
 * then takes it; `moved`, of or to one name.
 */
async function alone (what: 'name' | 'moved', at: string): Promise<() => void> {
  const name = `orivon.${what}:${meetingKey(at)}`
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks
  return await new Promise((resolve, reject) => {
    const held = async (): Promise<void> => { await new Promise<void>((release) => { resolve(release) }) }
    if (locks !== undefined) { locks.request(name, held).catch(reject); return }
    const turn = (turns.get(name) ?? Promise.resolve()).then(held)
    turns.set(name, turn)
    void turn.then(() => { if (turns.get(name) === turn) turns.delete(name) })
  })
}

const made = new WeakMap<object, CasedFs>()

/** `fs` under the program's names. `of` is what the names seen are remembered for; `blocking` says that its calls answer at once. */
export function casedFs<T extends object> (fs: T, of: object, blocking: boolean): T {
  const own = fs as unknown as RawFs
  const cased = new CasedFs(own, of, blocking)
  const calls: Record<string, (path: string, ...args: any[]) => Steps<unknown>> = {
    stat: (path, ...args) => cased.look(path, 'stat', args),
    readFile: (path, ...args) => cased.look(path, 'readFile', args),
    open: (path, flags) => cased.open(path, String(flags)),
    writeFile: (path, data, ...args) => cased.writeFile(path, [ArrayBuffer.isView(data) ? ownBytes(data as Uint8Array) : data, ...args]),
    mkdir: (path, options) => cased.mkdir(path, options),
    readdir: (path, ...args) => cased.readdir(path ?? '.', args),
    rm: (path, ...args) => cased.change(path, 'rm', args),
    rmdir: (path, ...args) => cased.change(path, 'rmdir', args),
    utimes: (path, ...args) => cased.change(path, 'utimes', args),
    chmod: (path, ...args) => cased.change(path, 'chmod', args),
    rename: (from, to) => cased.rename(from, to)
  }
  const out = {}
  // Looked up when asked for: a host's stand-in may refuse the look itself, and what `fs` lacks stays lacking.
  // orivon:locked-global -- `out` is the wrapper this function builds, never a page global
  const member = (name: string, get: () => unknown): void => { Object.defineProperty(out, name, { enumerable: true, get }) }
  for (const [name, call] of Object.entries(calls)) {
    member(name, () => typeof own[name] === 'function' ? (path: string, ...args: unknown[]) => cased.run(call(path, ...args)) : own[name])
  }
  member('readFileSync', () => typeof own['readFileSync'] === 'function' ? (path: string) => readNow(own, of, path) : own['readFileSync'])
  member('userSelected', () => typeof own['userSelected'] === 'function' ? (...args: unknown[]) => own['userSelected']!(...args) : own['userSelected'])
  made.set(out, cased)
  return out as T
}

/** `orivon.fs.readFileSync`, with its folders listed through the blocking twin; without one the disk is taken at its word. */
function readNow (own: RawFs, of: object, path: string): unknown {
  const twin = (of as { [SYNCHRONOUS]?: { fs: RawFs } })[SYNCHRONOUS]?.fs
  if (twin === undefined) return own['readFileSync']!(goesPlain(path) ? path : listsFor(of).known(path))
  const cased = new CasedFs({ stat: (at: string) => twin['stat']!(at), readdir: (at: string) => twin['readdir']!(at), readFile: (at: string) => own['readFileSync']!(at) }, of, true)
  return runNow(cased.look(path, 'readFile', []))
}

/** What a path that a program on the disk's side was given is on the disk: `named` is what `casedFs` made. A new file's name is where it would go. */
export function casedPath (named: object, path: string): string {
  const cased = made.get(named)
  if (cased === undefined || !cased.blocking) return path
  const place = runNow(cased.place(path, true))
  if (place.state === 'there' || place.state === 'unknown') return place.path
  cased.lists.forget(place.folder)
  return place.state === 'meets' ? under(place.folder, apartSegment(place.disk)) : place.path
}

/** `fs`, which has the program's names, for paths with the disk's (`members` are its calls): each goes through it as it came. */
export function givenByDisk<T extends object> (fs: T, members: readonly string[], programPath: (path: string) => string): T {
  const own = fs as unknown as RawFs
  const out = {}
  for (const name of members) {
    // orivon:locked-global -- `out` is the wrapper this function builds, never a page global
    Object.defineProperty(out, name, {
      enumerable: true,
      get: () => typeof own[name] !== 'function' ? own[name] : (...args: unknown[]) => {
        const paths = args.slice(0, name === 'rename' ? 2 : 1) as string[]
        const names = paths.map(programPath)
        const before = given
        given = new Map(names.map((path, at) => [path, paths[at] as string]))
        try {
          return own[name]!(...names, ...args.slice(paths.length))
        } finally {
          given = before
        }
      }
    })
  }
  return out as T
}
