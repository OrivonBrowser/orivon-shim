// Libraries loaded while a program runs: the kernel's half of dlopen. It finds and reads the files, hands out handles, and
// keeps the record (guest/dynamic/log.ts) that every thread of a process repeats, so that all hold the same libraries at
// the same places. One thread at a time adds to the record, and waits for no other: a thread that computes may not look for
// hours, and does as the record says when it calls through a slot it has nothing in (call-casts.ts). A program whose calls
// cannot ask that way (ORIVON_CALL_CASTS=0) waits until every thread that runs has caught up.

import { dirname } from 'path/posix'
import { PathError } from '../../../wasi/fds.js'
import { DATA_BYTES, Flag } from '../../channel.js'
import {
  MAIN_HANDLE, packed, entriesOf, RTLD_DEEPBIND, RTLD_GLOBAL, RTLD_NODELETE, RTLD_NOLOAD, RTLD_NOW,
  type LinkEntry, type LoadPlan, type Placed, type TakenSlot
} from '../../guest/dynamic/log.js'
import { Ranges } from '../../guest/dynamic/ranges.js'
import { type Opened, Scopes } from '../../guest/dynamic/scopes.js'
import { E, fail } from '../errno.js'
import { Gone, live } from '../call.js'
import { fetchesSlots } from '../../call-casts.js'
import { LIMITS } from '../limits.js'
import { NEVER, type Call, type CallFamily, type Process, type Program, type Thread } from '../types.js'
import { LibraryFailure, plan, SYSTEM_LIBRARIES, type Found, type Known, type Request } from './libraries-search.js'
import { definedByBoth, interposedNames } from './libraries-names.js'
import { programInterposed } from '../programs/index.js'
import { usesArena } from '../shared/program.js'
import { programPlace } from '../vfs/started-from.js'
import type { LinuxCalls } from './linux.js'
import { pathText, text } from '../programs/arguments.js'

/** A wait for other threads looks again this often: a thread that parks on a futex tells nobody. */
const LOOK_MS = 2
/**
 * And so long at the most for threads that could ask, in a program that writes code of its own: that code's calls are run as written,
 * and one through a slot its thread has nothing in traps. A thread that did not look in that time is not waited for again until it does.
 */
const CODE_WAIT_MS = 200
const PAGE = 65_536
const DATA = DATA_BYTES
/** What a library's place adds to its entry in the record. */
const PLACE_BYTES = 200
/** The most one run of slots takes in a plan. */
const RUN_BYTES = 24
const MOST_VALUES = 1000
const MOST_CLOSURES = 1 << 16
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** How many runs of free table slots a thread is told of, and how many functions go in one entry of the record. */
const MOST_RUNS = 256
const NOTHING: LinkEntry = Object.freeze({ op: 'nothing', count: 1 })

interface Library {
  readonly path: string
  readonly program: Program
  readonly needs: readonly number[]
  readonly preload?: boolean | undefined
  readonly contents?: string | undefined
  memoryBase: number
  tableBase: number
}

/** Libraries that are closed, and slots of closures that were freed, whose places nobody gets until all threads have let go of them. */
interface Leaving {
  /** The entry that says so. */
  readonly at: number
  readonly libraries: ReadonlySet<number>
}

interface State {
  program: Program
  /** Whether a thread that calls through a slot it has nothing in looks at the record. */
  fetches: boolean
  /** Whether the program writes code while it runs, whose calls cannot. */
  readonly makesCode: boolean
  /** Threads that compute and were waited for in vain, with how far each was. */
  readonly computing: WeakMap<Thread, number>
  leaving: Leaving[]
  owner: Thread | undefined
  depth: number
  readonly log: LinkEntry[]
  readonly libraries: Map<number, Library>
  readonly known: Known
  /** The place in the log of what each closure slot holds. */
  readonly closures: Map<number, number>
  /** The place in the log of the last time each slot was freed for another thread. */
  readonly frees: Map<number, number>
  /** How often each library was opened and not closed again (`dlclose`). */
  readonly opened: Map<number, number>
  /** Opened with RTLD_NODELETE. */
  readonly kept: Set<number>
  /** Where names are looked for among what is committed. */
  readonly scopes: Scopes
  /** Places that closed libraries had. */
  readonly memory: Ranges
  readonly slots: Ranges
  /** Entries that unload, until every thread has done so. */
  unloads: number[]
  /** The places in the log of what tells of libraries and their functions. */
  readonly entries: Set<number>
  /** How long the table is in the thread that has the longest, and the entry that says so to a thread that starts. */
  tableEnd: number
  tableEndAt: number | undefined
  /** Found for the thread that holds the lock, not yet committed, and how it was asked for. */
  pending: Found[]
  pendingAs: Opened & { readonly needs?: readonly number[] | undefined }
  /** How far each thread has done what the record says, and how far it was told. */
  readonly applied: WeakMap<Thread, number>
  readonly told: WeakMap<Thread, number>
}

const AS_PROGRAM = { root: MAIN_HANDLE, global: true } as const

const states = new WeakMap<Process, State>()

function newState (program: Program, from?: State): State {
  const libraries = new Map([...from?.libraries ?? []].map(([handle, library]) => [handle, { ...library }]))
  const known = from?.known
  return {
    program,
    fetches: fetchesSlots(program.info),
    makesCode: program.info.imports.some(({ name }) => name === 'code_install' || name === 'code_keep'),
    computing: new WeakMap(),
    leaving: [...from?.leaving ?? []],
    owner: undefined,
    depth: 0,
    log: [...from?.log ?? []],
    libraries,
    known: { names: new Map(known?.names), paths: new Map(known?.paths), next: known?.next ?? MAIN_HANDLE + 1, held: libraries },
    closures: new Map(from?.closures),
    frees: new Map(from?.frees),
    opened: new Map(from?.opened),
    kept: new Set(from?.kept),
    scopes: new Scopes(from?.scopes),
    memory: new Ranges(from?.memory),
    slots: new Ranges(from?.slots),
    unloads: [...from?.unloads ?? []],
    entries: new Set(from?.entries),
    tableEnd: from?.tableEnd ?? 0,
    tableEndAt: from?.tableEndAt,
    pending: [],
    pendingAs: AS_PROGRAM,
    applied: new WeakMap(),
    told: new WeakMap()
  }
}

function stateOf (process: Process): State {
  let state = states.get(process)
  if (state === undefined || state.program !== process.program) states.set(process, state = newState(process.program))
  return state
}

/** A forked child has its parent's libraries: the record it replays, and what it needs to add to it. */
export function forkLibraries (parent: Process, child: Process): void {
  const state = states.get(parent)
  if (state !== undefined) states.set(child, newState(child.program, state))
}

/**
 * What a thread that starts now has to repeat, sent with its start: it takes all of it before it runs anything of the program,
 * so it counts as done from here on. For a program without libraries, whose record is table slots and closures alone.
 */
export function recordFor (process: Process, thread: Thread): readonly LinkEntry[] {
  const { log, applied, told } = stateOf(process)
  applied.set(thread, log.length)
  told.set(thread, log.length)
  return packed(log)
}

/** The same program compiled again (with the arena): its record stands, and its libraries are compiled again too. */
export function rebuiltLibraries (process: Process, program: Program): void {
  const state = states.get(process)
  if (state === undefined) return
  state.program = program
  state.fetches = fetchesSlots(program.info)
  process.libraries = []
}

const pause = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, LOOK_MS))

/** Waits until `done`, past signals: a library half loaded would leave the program broken. */
async function until (call: Call, done: () => boolean): Promise<void> {
  while (!done()) {
    if (call.thread.ended) throw new Gone()
    await pause()
  }
}

/**
 * How far every other thread of the process has done what the record says; one that waits counts as level, as it does so when it
 * wakes. With `strict` one that waits in the middle of doing it does not: what it was told of may be about to go.
 */
function levelOf (call: Call, state: State, strict: boolean, but?: (thread: Thread) => boolean): number {
  let level = state.log.length
  for (const thread of call.process.threads.values()) {
    const applied = state.applied.get(thread) ?? 0
    if (thread === call.thread || applied >= level || but?.(thread) === true) continue
    const waits = thread.channel.read() !== undefined || thread.channel.futex !== undefined
    if (!waits || (strict && (state.told.get(thread) ?? 0) > applied)) level = applied
  }
  return level
}

/** Gives the places of what is closed to whoever asks next, once no thread has anything there or is told of it any more. */
function settle (call: Call, state: State): void {
  if (state.leaving.length === 0) return
  const level = levelOf(call, state, true)
  const settled = state.leaving.filter(({ at }) => at < level)
  if (settled.length === 0) return
  state.leaving = state.leaving.filter(({ at }) => at >= level)
  for (const { at, libraries } of settled) {
    if (libraries.size === 0) state.log[at] = NOTHING
    else letGo(state, at, libraries)
  }
}

/** The end of the table once `entry` is done. */
function tableEndOf (state: State, entry: LinkEntry): number {
  if (entry.op === 'slots') return entry.base + entry.count
  if (entry.op === 'functions') return Math.max(0, ...entry.slots.map(([slot]) => slot + 1))
  if (entry.op === 'load') return Math.max(0, ...entry.libraries.map(({ handle, tableBase }) => tableBase + (state.libraries.get(handle)?.program.info.dynamic?.tableSize ?? 0)))
  return 0
}

/** With `last` the other threads are told; they are waited for where a call through a slot they lack could not ask. */
async function record (call: Call, state: State, entry: LinkEntry, last = true, waits = !state.fetches): Promise<void> {
  const { log, applied, told } = state
  // The thread that did it holds the lock, so it was level with the record before.
  log.push(entry)
  if (entry.op === 'load' || entry.op === 'functions' || entry.op === 'global') state.entries.add(log.length - 1)
  state.tableEnd = Math.max(state.tableEnd, tableEndOf(state, entry))
  applied.set(call.thread, log.length)
  told.set(call.thread, log.length)
  // Whoever starts from here on is never told of what is gone, so an unloading that all have done says nothing any more.
  state.unloads = state.unloads.filter((at) => {
    if ([...call.process.threads.values()].some((thread) => (applied.get(thread) ?? 0) <= at)) return true
    // What is gone made the table longer, and the free places among the slots are of the longer one.
    if (state.tableEndAt !== undefined) log[state.tableEndAt] = NOTHING
    log[at] = { op: 'slots', base: 0, count: state.tableEnd }
    state.tableEndAt = at
    return false
  })
  if (!last) return
  for (const thread of call.process.threads.values()) {
    if (thread !== call.thread) thread.channel.raiseFlag(Flag.LINK)
  }
  // Nobody asks for what is let go of, and its places wait by themselves (`settle`).
  if (entry.op === 'unload' || entry.op === 'clear') return
  const { length } = log
  if (waits) await until(call, () => levelOf(call, state, false) >= length)
  else if (state.makesCode && entry.op !== 'slots' && entry.op !== 'free') {
    const end = performance.now() + CODE_WAIT_MS
    const deaf = (thread: Thread): boolean => state.computing.get(thread) === (applied.get(thread) ?? 0)
    await until(call, () => {
      if (levelOf(call, state, false, deaf) >= length) return true
      if (performance.now() < end) return false
      for (const thread of call.process.threads.values()) if ((applied.get(thread) ?? 0) < length) state.computing.set(thread, applied.get(thread) ?? 0)
      return true
    })
  }
}

/** Answers with bytes, which only the thread's channel can carry. */
function answer (call: Call, data: Uint8Array, errno = E.SUCCESS): typeof NEVER {
  // A failure's words may be cut; what the guest parses is refused before it is this long (`fits`).
  if (!call.thread.ended) call.thread.channel.answer(errno, errno !== E.SUCCESS && data.length > DATA ? data.subarray(0, DATA) : data)
  return NEVER
}

/** What came with a call of the guest's own. */
const told = <T>(call: Call, length: number): T => JSON.parse(decoder.decode(call.thread.channel.told(length))) as T

const json = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value))

function planned (state: State, as: State['pendingAs'], found: readonly Found[], now = false): LoadPlan {
  const libraries = found.map(({ handle, program, preload, needs }) => {
    const place = state.libraries.get(handle)
    return { handle, path: program.path, preload, needs, contents: place?.contents, memoryBase: place?.memoryBase || undefined, tableBase: place?.tableBase || undefined }
  })
  return { ...as, libraries, now, slots: found.length === 0 ? [] : state.slots.list(MOST_RUNS), tableEnd: state.tableEnd }
}

/** Whether the plan, and the record it becomes, fit in one answer: a cut one is not read by the guest. */
function fits (plan: LoadPlan): boolean {
  return json({ ...plan, slots: [] }).length + plan.libraries.length * PLACE_BYTES + MOST_RUNS * RUN_BYTES <= DATA
}

/** Nothing leads to these any more: the next `dlopen` of their paths reads the files. */
function unknow (state: State, handles: ReadonlySet<number>): void {
  for (const map of [state.known.names, state.known.paths]) for (const [key, handle] of map) if (handles.has(handle)) map.delete(key)
}

/** The handles of a plan that was not committed are given up, with the places kept for them. */
function forget (state: State, found: readonly Found[]): void {
  unknow(state, new Set(found.map(({ handle }) => handle)))
  for (const { handle } of found) {
    freePlaces(state, state.libraries.get(handle))
    state.libraries.delete(handle)
    state.opened.delete(handle)
    state.kept.delete(handle)
  }
}

const memoryOf = ({ program }: { readonly program: Program }): number => Math.ceil((program.info.dynamic?.memorySize ?? 0) / PAGE) * PAGE

function freePlaces (state: State, library: Library | undefined): void {
  if (library === undefined) return
  if (library.memoryBase !== 0) state.memory.give(library.memoryBase, memoryOf(library))
  if (library.tableBase !== 0) state.slots.give(library.tableBase, library.program.info.dynamic?.tableSize ?? 0)
}

/** One `dlclose`: whether the handle was open. */
function closeOnce (state: State, handle: number): boolean {
  const left = (state.opened.get(handle) ?? 0) - 1
  if (left < 0) return false
  if (left === 0) state.opened.delete(handle)
  else state.opened.set(handle, left)
  return true
}

/**
 * What the program holds libraries by: what it opened and has not closed, and what may never go. A thread_local object's destructor
 * runs when its thread ends, wherever that is, so a library that has them stays, as glibc keeps it until they have run.
 */
function holding (state: State): number[] {
  const never = [...state.libraries].filter(([, { program, preload }]) => preload === true || hasThreadDestructors(program)).map(([handle]) => handle)
  return [...state.opened.keys(), ...state.kept, ...never]
}

/** What the entry at `at` closed is gone from every thread: its places are free, and a thread that starts is not told of it. */
function letGo (state: State, at: number, gone: ReadonlySet<number>): void {
  state.unloads.push(at)
  // No thread is in the middle of what is taken out now, so none asks for the bytes of a library that is not there.
  for (const index of state.entries) {
    const entry = state.log[index] as LinkEntry
    if (entry.op === 'load' && entry.libraries.some(({ handle }) => gone.has(handle))) {
      const libraries = entry.libraries.filter(({ handle }) => !gone.has(handle))
      state.log[index] = libraries.length === 0 ? NOTHING : { ...entry, libraries }
    } else if (entry.op === 'functions' && entry.slots.some(([, handle]) => gone.has(handle))) {
      for (const [slot, handle] of entry.slots) if (gone.has(handle)) state.slots.give(slot, 1)
      const slots = entry.slots.filter(([, handle]) => !gone.has(handle))
      state.log[index] = slots.length === 0 ? NOTHING : { ...entry, slots }
    } else if (entry.op === 'global' && gone.has(entry.handle)) state.log[index] = NOTHING
    if (state.log[index] === NOTHING) state.entries.delete(index)
  }
  for (const handle of gone) {
    freePlaces(state, state.libraries.get(handle))
    state.libraries.delete(handle)
    state.opened.delete(handle)
    state.kept.delete(handle)
  }
}

const THREAD_DESTRUCTOR = '__cxa_thread_atexit'
const threadDestructors = new WeakMap<Program['info'], boolean>()

function hasThreadDestructors ({ info }: Program): boolean {
  let has = threadDestructors.get(info)
  if (has === undefined) threadDestructors.set(info, has = [...info.imports, ...info.exports].some(({ name }) => name === THREAD_DESTRUCTOR))
  return has
}

/**
 * 10040 `(handle)`, `dlclose` of a program whose C library does not ask for more (`dl_close`): 0, or -EBADF for what is no library. One
 * closed as often as it was opened is a stranger to the next `dlopen` of its path, which reads the file and gives a library with its
 * first values, as on Linux. The code and memory of the old one stay.
 */
function close (call: Call, handle: bigint): number {
  const state = stateOf(call.process)
  const number = Number(handle)
  if (number === MAIN_HANDLE) return 0
  if (!state.libraries.has(number) || !closeOnce(state, number)) return -E.BADF
  if (!state.opened.has(number) && !state.scopes.kept(holding(state), () => []).has(number)) unknow(state, new Set([number]))
  return 0
}

export const linuxLibraries: LinuxCalls = { 10040: close }

function discard (state: State): void {
  forget(state, state.pending)
  state.pending = []
}

/** Holds what was found for the thread that asked, with a place for each where closed libraries left one. */
function keep (state: State, found: Found[], as: State['pendingAs']): void {
  state.pending = found
  state.pendingAs = as
  for (const { handle, program, preload, needs } of found) {
    const { tableSize = 0, tableAlignment = 0 } = program.info.dynamic ?? {}
    const memoryBase = state.memory.take(memoryOf({ program }), PAGE) ?? 0
    const tableBase = state.slots.take(tableSize, 2 ** tableAlignment) ?? 0
    state.libraries.set(handle, { path: program.path, program, preload, needs, contents: program.contents, memoryBase, tableBase })
  }
}

/** Makes a library's calls of what another module defines before it go there (interposed.ts). */
async function interpose (call: Call, state: State, found: readonly Found[], as: State['pendingAs']): Promise<void> {
  if (found.length === 0) return
  const scopes = new Scopes(state.scopes)
  if (as.needs !== undefined) scopes.start(found, as.needs)
  else scopes.add(found, as)
  const infos = new Map([[MAIN_HANDLE, call.process.program.info], ...[...state.libraries].map(([handle, { program }]) => [handle, program.info] as const), ...found.map(({ handle, program }) => [handle, program.info] as const)])
  for (const library of found) {
    const names = interposedNames(library.handle, scopes.order(library.handle), infos, as.needs !== undefined)
    if (names.length > 0) library.program = await programInterposed(call.kernel, library.program, names, usesArena(call.process.program))
  }
}

async function needed (call: Call): Promise<typeof NEVER> {
  const state = stateOf(call.process)
  const { program } = call.process
  const dynamic = program.info.dynamic as NonNullable<Program['info']['dynamic']>
  const found: Found[] = []
  const needs: number[] = []
  const request = { cwd: call.process.cwd, libraryPath: libraryPathOf(call.process.env), runtimePath: dynamic.runtimePath, origin: dirname(programPlace(program)), call }
  try {
    await preload(call, request, state.known, found)
    for (const name of dynamic.needed) needs.push(await plan(call.kernel, name, request, state.known, found))
    await interpose(call, state, found, { ...AS_PROGRAM, needs })
    if (!fits(planned(state, { ...AS_PROGRAM, needs }, found))) throw new LibraryFailure('too many libraries for one program')
  } catch (error) {
    if (!(error instanceof LibraryFailure)) throw error
    await complain(call, `error: Linker error: ${error.message}\n`)
    live(call)
    call.kernel.endProcess(call.process, { code: 1 })
    return NEVER
  }
  const as = { ...AS_PROGRAM, needs }
  keep(state, found, as)
  return answer(call, json(planned(state, as, found)))
}

/** What LD_PRELOAD names is placed first. One that cannot be is said and left out, as glibc does. */
async function preload (call: Call, request: Request, known: Known, found: Found[]): Promise<void> {
  const names = call.process.env.find((line) => line.startsWith('LD_PRELOAD='))?.slice('LD_PRELOAD='.length).split(/[ :]+/, LIMITS.searchFolders) ?? []
  for (const name of names.filter((entry) => entry !== '')) {
    const before = found.length
    try {
      await plan(call.kernel, name, request, known, found)
      for (const added of found.slice(before)) added.preload = true
      const kept = definedByBoth(call.process.program.info, found.slice(before).map(({ program }) => program.info))
      if (kept.length > 0) console.warn(`orivon WASIX host: LD_PRELOAD=${name}: the program itself goes on calling its own ${kept.slice(0, 5).join(', ')}; only its libraries reach the preloaded ones`)
    } catch (error) {
      if (!(error instanceof LibraryFailure)) throw error
      await complain(call, `ERROR: ld.so: object '${name}' from LD_PRELOAD cannot be preloaded: ignored.\n`)
    }
  }
}

function libraryPathOf (env: readonly string[]): string[] {
  return env.find((line) => line.startsWith('LD_LIBRARY_PATH='))?.slice('LD_LIBRARY_PATH='.length).split(':', LIMITS.searchFolders) ?? []
}

async function complain (call: Call, message: string): Promise<void> {
  const file = call.fds.get(2)?.file
  const bytes = encoder.encode(message)
  if (file !== undefined) await file.write(call, bytes).catch(() => {})
  else await Promise.resolve(call.kernel.options.errors(bytes)).catch(() => {})
}

export const librariesCalls: CallFamily = {
  $dl_lock: async (call) => {
    const state = stateOf(call.process)
    // Taken in the same step as it is found free: two threads served in one turn would both find it so.
    await until(call, () => {
      if (state.owner === call.thread) return true
      if (state.owner !== undefined && !state.owner.ended) return false
      discard(state)
      state.depth = 0
      state.owner = call.thread
      return true
    })
    state.depth++
    settle(call, state)
    return E.SUCCESS
  },
  $dl_unlock: (call) => {
    const state = stateOf(call.process)
    if (state.owner !== call.thread) return E.PERM
    discard(state)
    if (--state.depth === 0) state.owner = undefined
    return E.SUCCESS
  },
  $dl_needed: needed,
  $dl_open: async (call, pathPtr: number, pathLength: number, libraryPathPtr: number, libraryPathLength: number, flags: number): Promise<number | typeof NEVER> => {
    const state = stateOf(call.process)
    let name: string
    let libraryPath: string[]
    try {
      name = pathText(call.memory, pathPtr, pathLength)
      libraryPath = libraryPathLength === 0 ? libraryPathOf(call.process.env) : text(call.memory, libraryPathPtr, libraryPathLength).split(':', LIMITS.searchFolders)
    } catch (error) {
      if (!(error instanceof PathError)) throw error
      return answer(call, encoder.encode('failed to load module: a name or a library path is too long'), error.errno)
    }
    const nothing = { slots: [], libraries: [], tableEnd: 0 }
    const found: Found[] = []
    let root: number
    const now = (flags & RTLD_NOW) !== 0 || call.process.env.some((line) => line.startsWith('LD_BIND_NOW=') && line !== 'LD_BIND_NOW=')
    const as = (root: number): Opened => ({ root, global: (flags & RTLD_GLOBAL) !== 0, deep: (flags & RTLD_DEEPBIND) !== 0 })
    try {
      // The program's run path and folder, as for a library the program itself opens on Linux.
      const { program } = call.process
      root = await plan(call.kernel, name, { cwd: call.process.cwd, libraryPath, runtimePath: program.info.dynamic?.runtimePath ?? [], origin: dirname(programPlace(program)), call }, state.known, found)
      if ((flags & RTLD_NOLOAD) !== 0 && found.length > 0) throw new LibraryFailure(`${name} is not loaded`)
      if (!fits(planned(state, as(root), found))) throw new LibraryFailure(`too many libraries for one call at ${name}`)
      await interpose(call, state, found, as(root))
    } catch (error) {
      // What this plan found was never loaded.
      forget(state, found)
      if (!(error instanceof LibraryFailure)) throw error
      // The C library and its parts are in the program: their names open it, unless the site has a file of that name.
      if (SYSTEM_LIBRARIES.test(name)) return answer(call, json({ ...as(MAIN_HANDLE), ...nothing } satisfies LoadPlan))
      return answer(call, encoder.encode(`failed to load module: ${error.message}`), E.NOEXEC)
    }
    live(call)
    if (root === MAIN_HANDLE) return answer(call, json({ ...as(root), ...nothing } satisfies LoadPlan))
    keep(state, found, as(root))
    state.opened.set(root, (state.opened.get(root) ?? 0) + 1)
    if ((flags & RTLD_NODELETE) !== 0) state.kept.add(root)
    // The thread that asks does so by itself.
    if (found.length === 0 && as(root).global && !state.scopes.isOpen(root)) {
      state.scopes.open(root)
      await record(call, state, { op: 'global', handle: root })
    }
    return answer(call, json(planned(state, as(root), found, now)))
  },
  $dl_close: (call, handle: number) => {
    const state = stateOf(call.process)
    if (handle !== 0 && handle !== MAIN_HANDLE && !closeOnce(state, handle >>> 0)) throw fail(E.BADF)
    return answer(call, json(holding(state)))
  },
  $dl_unload: async (call, length: number) => {
    const state = stateOf(call.process)
    const handles = told<number[]>(call, length)
    const gone = new Set(handles)
    unknow(state, gone)
    state.scopes.delete(gone)
    call.process.libraries = call.process.libraries.filter(({ handle }) => !gone.has(handle))
    state.leaving.push({ at: state.log.length, libraries: gone })
    await record(call, state, { op: 'unload', handles, tableEnd: state.tableEnd })
    settle(call, state)
    return E.SUCCESS
  },
  /** Places a thread took at the ends of the memory and the table for a library that then did not load. */
  $dl_give: (call, length: number) => {
    const state = stateOf(call.process)
    const { memory, slots } = told<{ memory: Array<[number, number]>, slots: Array<[number, number]> }>(call, length)
    for (const [first, count] of memory) state.memory.give(first, count)
    for (const [first, count] of slots) state.slots.give(first, count)
    return E.SUCCESS
  },
  $dl_slot: (call) => {
    const { slots, tableEnd } = stateOf(call.process)
    return slots.take(1) ?? -tableEnd
  },
  $dl_bytes: (call, handle: number, offset: number) => {
    const library = stateOf(call.process).libraries.get(handle)
    if (library === undefined) throw fail(E.BADF)
    return answer(call, library.program.bytes.subarray(offset >>> 0, (offset >>> 0) + DATA))
  },
  $dl_commit: async (call, length: number) => {
    const state = stateOf(call.process)
    const [found, as] = [state.pending, state.pendingAs]
    state.pending = []
    const places = new Map(told<Array<[number, number, number]>>(call, length).map(([handle, memoryBase, tableBase]) => [handle, { memoryBase, tableBase }]))
    const placed: Placed[] = found.map(({ handle, needs, preload }) => {
      const library = state.libraries.get(handle) as Library
      Object.assign(library, places.get(handle))
      return { handle, path: library.path, needs, preload, contents: library.contents, memoryBase: library.memoryBase, tableBase: library.tableBase }
    })
    if (as.needs !== undefined) state.scopes.start(placed, as.needs)
    else state.scopes.add(placed, as)
    call.process.libraries = [...call.process.libraries, ...found.map(({ handle, program, preload }, index) => ({ handle, preload, path: program.path, module: program.module, info: program.info, memoryBase: (placed[index] as Placed).memoryBase, tableBase: (placed[index] as Placed).tableBase }))]
    await record(call, state, { op: 'load', libraries: placed, ...as })
    return E.SUCCESS
  },
  /** Functions the thread gave slots of the table; `last` is 0 where more is to come before the others go on. */
  $dl_functions: async (call, length: number, last: number) => {
    const state = stateOf(call.process)
    const slots = told<TakenSlot[]>(call, length)
    for (const [slot] of slots) state.slots.claim(slot)
    await record(call, state, { op: 'functions', slots }, last !== 0)
    return E.SUCCESS
  },
  $dl_slots: async (call, base: number, count: number) => {
    await record(call, stateOf(call.process), { op: 'slots', base: base >>> 0, count: count >>> 0 })
    return E.SUCCESS
  },
  $dl_closure: async (call, slot: number, backing: number, environment: number, parametersAt: number, parameterCount: number, resultsAt: number, resultCount: number) => {
    const state = stateOf(call.process)
    const codes = (ptr: number, count: number): number[] => {
      if (count >>> 0 > MOST_VALUES) throw fail(E.INVAL)
      return Array.from(call.memory.bytes(ptr, count))
    }
    const entry: LinkEntry = { op: 'closure', slot: slot >>> 0, backing: backing >>> 0, environment, parameters: codes(parametersAt, parameterCount), results: codes(resultsAt, resultCount) }
    // Preparing a slot again replaces what was recorded for it, which keeps the record bounded by the slots.
    const earlier = state.closures.get(entry.slot)
    if (earlier !== undefined) state.log[earlier] = NOTHING
    else if (state.closures.size >= MOST_CLOSURES) throw fail(E.NOMEM)
    state.closures.set(entry.slot, state.log.length)
    // One prepared anew where it stands is in the others' tables as it was, and they would call that.
    await record(call, state, entry, true, !state.fetches || earlier !== undefined)
    return E.SUCCESS
  },
  /** Slots this thread may give to other closures once `$dl_level` says that all others hold nothing in them. */
  $dl_clear: async (call, length: number) => {
    const state = stateOf(call.process)
    const slots = told<number[]>(call, length)
    // A thread that starts is not told of what stood there.
    for (const slot of slots) {
      const at = state.closures.get(slot)
      if (at !== undefined) state.log[at] = NOTHING
      state.closures.delete(slot)
    }
    state.leaving.push({ at: state.log.length, libraries: new Set() })
    await record(call, state, { op: 'clear', slots })
    return E.SUCCESS
  },
  /** How many entries of the record every thread has done. */
  $dl_level: (call) => levelOf(call, stateOf(call.process), false),
  $dl_closure_free: async (call, slot: number) => {
    const state = stateOf(call.process)
    // Freeing a slot again replaces what was recorded for it, as preparing it again does.
    const earlier = state.frees.get(slot >>> 0)
    if (earlier !== undefined) state.log[earlier] = NOTHING
    else if (state.frees.size >= MOST_CLOSURES) throw fail(E.NOMEM)
    state.frees.set(slot >>> 0, state.log.length)
    await record(call, state, { op: 'free', slot: slot >>> 0 })
    return E.SUCCESS
  },
  $dl_log: async (call, from: number): Promise<number | typeof NEVER> => {
    const state = stateOf(call.process)
    // A thread that starts before the program's own libraries are recorded waits for them.
    if (from === 0 && call.thread.tid !== call.process.pid && call.process.program.info.dynamic !== undefined) await until(call, () => state.log.length > 0)
    const entries: LinkEntry[] = []
    let size = 2
    let end = from >>> 0
    for (const entry of packed(state.log, end)) {
      size += JSON.stringify(entry).length * 3 + 1
      if (entries.length > 0 && size > DATA) break
      entries.push(entry)
      end += entriesOf(entry)
    }
    state.applied.set(call.thread, from >>> 0)
    state.told.set(call.thread, end)
    return answer(call, json(entries))
  },
  $dl_applied: (call, count: number) => {
    const state = stateOf(call.process)
    state.applied.set(call.thread, count >>> 0)
    state.told.set(call.thread, count >>> 0)
    return E.SUCCESS
  },
  $dl_fail: async (call, ptr: number, length: number, code: number): Promise<number | typeof NEVER> => {
    await complain(call, decoder.decode(call.memory.bytes(ptr, Math.min(length >>> 0, DATA)).slice()))
    live(call)
    call.kernel.endProcess(call.process, { code })
    return NEVER
  }
}
