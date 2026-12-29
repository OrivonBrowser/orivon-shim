// Libraries loaded while a program runs: the kernel's half of dlopen. It finds and reads the files, hands out handles, and
// keeps the record (guest/dynamic/log.ts) that every thread of a process repeats, so that all hold the same libraries at
// the same places. One thread at a time adds to the record, and waits until every thread that runs has caught up.

import { basename, dirname } from 'path/posix'
import { PathError } from '../../../wasi/fds.js'
import { DATA_BYTES, Flag } from '../../channel.js'
import { MAIN_HANDLE, RTLD_GLOBAL, RTLD_NOLOAD, type LinkEntry, type LoadPlan, type Placed } from '../../guest/dynamic/log.js'
import { E, fail } from '../errno.js'
import { Gone, live } from '../call.js'
import { LIMITS } from '../limits.js'
import { NEVER, type Call, type CallFamily, type Process, type Program, type Thread } from '../types.js'
import { LibraryFailure, plan, SYSTEM_LIBRARIES, type Found, type Known, type Request } from './libraries-search.js'
import type { LinuxCalls } from './linux.js'
import { pathText, text } from '../programs/arguments.js'

/** A wait for other threads looks again this often: a thread that parks on a futex tells nobody. */
const LOOK_MS = 2
const DATA = DATA_BYTES
/** What a library's place adds to its entry in the record. */
const PLACE_BYTES = 80
const MOST_VALUES = 1000
const MOST_CLOSURES = 1 << 16
const encoder = new TextEncoder()
const decoder = new TextDecoder()

interface Library {
  readonly path: string
  readonly program: Program
  preload?: boolean | undefined
  memoryBase: number
  tableBase: number
}

interface State {
  program: Program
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
  /** Found for the thread that holds the lock, not yet committed. */
  pending: Found[]
  /** Whether those were asked for without RTLD_GLOBAL, and the handles that still are. */
  pendingLocal: boolean
  readonly local: Set<number>
  readonly applied: WeakMap<Thread, number>
}

const states = new WeakMap<Process, State>()

function stateOf (process: Process): State {
  let state = states.get(process)
  if (state === undefined || state.program !== process.program) {
    state = { program: process.program, owner: undefined, depth: 0, log: [], libraries: new Map(), closures: new Map(), frees: new Map(), known: { names: new Map(), paths: new Map(), next: 2 }, opened: new Map(), pending: [], pendingLocal: false, local: new Set(), applied: new WeakMap() }
    states.set(process, state)
  }
  return state
}

/** A forked child has its parent's libraries: the record it replays, and what it needs to add to it. */
export function forkLibraries (parent: Process, child: Process): void {
  const state = states.get(parent)
  if (state === undefined) return
  const known: Known = { names: new Map(state.known.names), paths: new Map(state.known.paths), next: state.known.next }
  states.set(child, {
    program: child.program,
    owner: undefined,
    depth: 0,
    log: [...state.log],
    libraries: new Map([...state.libraries].map(([handle, library]) => [handle, { ...library }])),
    closures: new Map(state.closures),
    frees: new Map(state.frees),
    known,
    opened: new Map(state.opened),
    pending: [],
    pendingLocal: false,
    local: new Set(state.local),
    applied: new WeakMap()
  })
}

/**
 * What a thread that starts now has to repeat, sent with its start: it takes all of it before it runs anything of the program,
 * so it counts as done from here on. For a program without libraries, whose record is table slots and closures alone.
 */
export function recordFor (process: Process, thread: Thread): readonly LinkEntry[] {
  const { log, applied } = stateOf(process)
  applied.set(thread, log.length)
  return log
}

/** The same program compiled again (with the arena): its record stands, and its libraries are compiled again too. */
export function rebuiltLibraries (process: Process, program: Program): void {
  const state = states.get(process)
  if (state === undefined) return
  state.program = program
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

/** Every thread of the process that runs has applied the record up to here; one that waits applies it as it wakes. */
function caughtUp (call: Call, state: State): boolean {
  for (const thread of call.process.threads.values()) {
    if (thread === call.thread || (state.applied.get(thread) ?? 0) >= state.log.length) continue
    if (thread.channel.read() === undefined && thread.channel.futex === undefined) return false
  }
  return true
}

async function record (call: Call, state: State, entry: LinkEntry): Promise<void> {
  state.log.push(entry)
  state.applied.set(call.thread, state.log.length)
  for (const thread of call.process.threads.values()) {
    if (thread !== call.thread) thread.channel.raiseFlag(Flag.LINK)
  }
  await until(call, () => caughtUp(call, state))
}

/** Answers with bytes, which only the thread's channel can carry. */
function answer (call: Call, data: Uint8Array, errno = E.SUCCESS): typeof NEVER {
  // A failure's words may be cut; what the guest parses is refused before it is this long (`fits`).
  if (!call.thread.ended) call.thread.channel.answer(errno, errno !== E.SUCCESS && data.length > DATA ? data.subarray(0, DATA) : data)
  return NEVER
}

const json = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value))

function planned (root: number, found: readonly Found[]): LoadPlan {
  return { root, libraries: found.map(({ handle, program, preload }) => ({ handle, path: program.path, preload })) }
}

/** Whether the plan, and the record it becomes, fit in one answer: a cut one is not read by the guest. */
function fits (plan: LoadPlan): boolean {
  return json(plan).length + plan.libraries.length * PLACE_BYTES <= DATA
}

/** The handles of a plan that was not committed are given up, so that the next attempt reads the files again. */
function forget (state: State, found: readonly Found[]): void {
  for (const { handle } of found) {
    for (const map of [state.known.names, state.known.paths]) {
      for (const [key, value] of map) if (value === handle) map.delete(key)
    }
    state.libraries.delete(handle)
    state.opened.delete(handle)
  }
}

/**
 * `dlclose`, 10040 `(handle)`: 0, or -EBADF for what is no library. One closed as often as it was opened is a stranger to the next
 * `dlopen` of its path, which reads the file and gives a library with its first values, as on Linux. The code and memory of the old one stay:
 * no thread can be asked whether it still holds a function of it.
 */
function close (call: Call, handle: bigint): number {
  const state = stateOf(call.process)
  const number = Number(handle)
  if (!state.libraries.has(number)) return number === MAIN_HANDLE ? 0 : -E.BADF
  const left = (state.opened.get(number) ?? 0) - 1
  if (left < 0) return -E.BADF
  state.opened.set(number, left)
  if (left > 0) return 0
  // What another library was linked with is in use for as long as that one is, and none ever goes.
  const needed = [...state.libraries.values()].some(({ program }) => program.info.dynamic?.needed.some((name) => state.known.names.get(basename(name)) === number) === true)
  if (needed) return 0
  for (const map of [state.known.names, state.known.paths]) for (const [key, value] of map) if (value === number) map.delete(key)
  return 0
}

export const linuxLibraries: LinuxCalls = { 10040: close }

function discard (state: State): void {
  forget(state, state.pending)
  state.pending = []
}

function keep (state: State, found: Found[]): void {
  state.pending = found
  for (const { handle, program, preload } of found) state.libraries.set(handle, { path: program.path, program, preload, memoryBase: 0, tableBase: 0 })
}

async function needed (call: Call): Promise<typeof NEVER> {
  const state = stateOf(call.process)
  const { program } = call.process
  const dynamic = program.info.dynamic as NonNullable<Program['info']['dynamic']>
  const found: Found[] = []
  const request = { cwd: call.process.cwd, libraryPath: libraryPathOf(call.process.env), runtimePath: dynamic.runtimePath, origin: dirname(program.exe ?? program.path), call }
  try {
    await preload(call, request, state.known, found)
    for (const name of dynamic.needed) await plan(call.kernel, name, request, state.known, found)
    if (!fits(planned(0, found))) throw new LibraryFailure('too many libraries for one program')
  } catch (error) {
    if (!(error instanceof LibraryFailure)) throw error
    await complain(call, `error: Linker error: ${error.message}\n`)
    live(call)
    call.kernel.endProcess(call.process, { code: 1 })
    return NEVER
  }
  keep(state, found)
  return answer(call, json(planned(0, found)))
}

/** What LD_PRELOAD names is placed first. One that cannot be is said and left out, as glibc does. */
async function preload (call: Call, request: Request, known: Known, found: Found[]): Promise<void> {
  const names = call.process.env.find((line) => line.startsWith('LD_PRELOAD='))?.slice('LD_PRELOAD='.length).split(/[ :]+/, LIMITS.searchFolders) ?? []
  for (const name of names.filter((entry) => entry !== '')) {
    const before = found.length
    try {
      await plan(call.kernel, name, request, known, found)
      for (const added of found.slice(before)) added.preload = true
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
    const found: Found[] = []
    let root: number
    try {
      // The program's run path and folder, as for a library the program itself opens on Linux.
      const { program } = call.process
      root = await plan(call.kernel, name, { cwd: call.process.cwd, libraryPath, runtimePath: program.info.dynamic?.runtimePath ?? [], origin: dirname(program.exe ?? program.path), call }, state.known, found)
      if (!fits(planned(root, found))) throw new LibraryFailure(`too many libraries for one call at ${name}`)
    } catch (error) {
      // What this plan found was never loaded.
      forget(state, found)
      if (!(error instanceof LibraryFailure)) throw error
      // The C library and its parts are in the program: their names open it, unless the site has a file of that name.
      if (SYSTEM_LIBRARIES.test(name)) return answer(call, json(planned(MAIN_HANDLE, [])))
      return answer(call, encoder.encode(`failed to load module: ${error.message}`), E.NOEXEC)
    }
    keep(state, found)
    state.opened.set(root, (state.opened.get(root) ?? 0) + 1)
    state.pendingLocal = (flags & RTLD_GLOBAL) === 0
    if ((flags & RTLD_NOLOAD) !== 0 && found.length > 0) {
      discard(state)
      return answer(call, encoder.encode(`failed to load module: ${name} is not loaded`), E.NOEXEC)
    }
    if (!state.pendingLocal && state.local.delete(root)) await record(call, state, { op: 'global', handle: root })
    return answer(call, json(planned(root, found)))
  },
  $dl_bytes: (call, handle: number, offset: number) => {
    const library = stateOf(call.process).libraries.get(handle)
    if (library === undefined) throw fail(E.BADF)
    return answer(call, library.program.bytes.subarray(offset >>> 0, (offset >>> 0) + DATA))
  },
  $dl_place: (call, handle: number, memoryBase: number, tableBase: number) => {
    const library = stateOf(call.process).libraries.get(handle)
    if (library === undefined) throw fail(E.BADF)
    library.memoryBase = memoryBase >>> 0
    library.tableBase = tableBase >>> 0
    return E.SUCCESS
  },
  $dl_commit: async (call) => {
    const state = stateOf(call.process)
    const found = state.pending
    state.pending = []
    const placed: Placed[] = found.map(({ handle }) => {
      const library = state.libraries.get(handle) as Library
      if (state.pendingLocal) state.local.add(handle)
      return { handle, path: library.path, memoryBase: library.memoryBase, tableBase: library.tableBase, preload: library.preload, local: state.pendingLocal }
    })
    state.pendingLocal = false
    call.process.libraries = [...call.process.libraries, ...found.map(({ handle, program, preload }, index) => ({ handle, preload, path: program.path, module: program.module, info: program.info, memoryBase: (placed[index] as Placed).memoryBase, tableBase: (placed[index] as Placed).tableBase }))]
    await record(call, state, { op: 'load', libraries: placed })
    return E.SUCCESS
  },
  $dl_symbol: async (call, handle: number, namePtr: number, nameLength: number) => {
    // A name longer than one answer carries could not be sent to the other threads.
    if (nameLength >>> 0 > DATA / 4) throw fail(E.NAMETOOLONG)
    await record(call, stateOf(call.process), { op: 'symbol', handle: handle >>> 0, name: call.memory.string(namePtr, nameLength) })
    return E.SUCCESS
  },
  $dl_slots: async (call, count: number) => {
    await record(call, stateOf(call.process), { op: 'slots', count: count >>> 0 })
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
    if (earlier !== undefined) state.log[earlier] = { op: 'nothing' }
    else if (state.closures.size >= MOST_CLOSURES) throw fail(E.NOMEM)
    state.closures.set(entry.slot, state.log.length)
    await record(call, state, entry)
    return E.SUCCESS
  },
  $dl_closure_free: async (call, slot: number) => {
    const state = stateOf(call.process)
    // Freeing a slot again replaces what was recorded for it, as preparing it again does.
    const earlier = state.frees.get(slot >>> 0)
    if (earlier !== undefined) state.log[earlier] = { op: 'nothing' }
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
    for (let index = from >>> 0; index < state.log.length; index++) {
      const entry = state.log[index] as LinkEntry
      size += JSON.stringify(entry).length * 3 + 1
      if (entries.length > 0 && size > DATA) break
      entries.push(entry)
    }
    return answer(call, json(entries))
  },
  $dl_applied: (call, count: number) => {
    stateOf(call.process).applied.set(call.thread, count >>> 0)
    return E.SUCCESS
  },
  $dl_fail: async (call, ptr: number, length: number, code: number): Promise<number | typeof NEVER> => {
    await complain(call, decoder.decode(call.memory.bytes(ptr, Math.min(length >>> 0, DATA)).slice()))
    live(call)
    call.kernel.endProcess(call.process, { code })
    return NEVER
  }
}
