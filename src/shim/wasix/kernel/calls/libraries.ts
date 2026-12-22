// Libraries loaded while a program runs: the kernel's half of dlopen. It finds and reads the files, hands out handles, and
// keeps the record (guest/dynamic/log.ts) that every thread of a process repeats, so that all hold the same libraries at
// the same places. One thread at a time adds to the record, and waits until every thread that runs has caught up.

import { dirname } from 'path/posix'
import { Flag } from '../../channel.js'
import { RTLD_NOLOAD, type LinkEntry, type LoadPlan, type Placed } from '../../guest/dynamic/log.js'
import { E, fail } from '../errno.js'
import { Gone } from '../call.js'
import { NEVER, type Call, type CallFamily, type Process, type Program, type Thread } from '../types.js'
import { LibraryFailure, plan, type Found, type Known } from './libraries-search.js'

/** A wait for other threads looks again this often: a thread that parks on a futex tells nobody. */
const LOOK_MS = 2
const DATA = 1 << 16
/** A program that takes table slots or prepares closures without end stops here. */
const MOST_ENTRIES = 1 << 20
const MOST_SLOTS = 1 << 16
const encoder = new TextEncoder()
const decoder = new TextDecoder()

interface Library {
  readonly path: string
  readonly program: Program
  memoryBase: number
  tableBase: number
}

interface State {
  readonly program: Program
  owner: Thread | undefined
  depth: number
  readonly log: LinkEntry[]
  readonly libraries: Map<number, Library>
  readonly known: Known
  /** Table slots set aside for closures: the free ones, the ones handed out, and where each one's entry is. */
  readonly freeSlots: number[]
  readonly takenSlots: Set<number>
  readonly slotEntries: Map<number, number>
  /** Found for the thread that holds the lock, not yet committed. */
  pending: Found[]
  readonly applied: WeakMap<Thread, number>
}

const states = new WeakMap<Process, State>()

function stateOf (process: Process): State {
  let state = states.get(process)
  if (state === undefined || state.program !== process.program) {
    state = { program: process.program, owner: undefined, depth: 0, log: [], libraries: new Map(), known: { names: new Map(), paths: new Map(), next: 2 }, pending: [], applied: new WeakMap(), freeSlots: [], takenSlots: new Set(), slotEntries: new Map() }
    states.set(process, state)
  }
  return state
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
  if (state.log.length >= MOST_ENTRIES) throw fail(E.NOMEM)
  state.log.push(entry)
  state.applied.set(call.thread, state.log.length)
  for (const thread of call.process.threads.values()) {
    if (thread !== call.thread) thread.channel.raiseFlag(Flag.LINK)
  }
  await until(call, () => caughtUp(call, state))
}

/** Answers with bytes, which only the thread's channel can carry. */
function answer (call: Call, data: Uint8Array, errno = E.SUCCESS): typeof NEVER {
  if (!call.thread.ended) call.thread.channel.answer(errno, data.length > DATA ? data.subarray(0, DATA) : data)
  return NEVER
}

const json = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value))

function planned (root: number, found: readonly Found[]): LoadPlan {
  return { root, libraries: found.map(({ handle, program }) => ({ handle, path: program.path })) }
}

/** The handles of a plan that was not committed are given up, so that the next attempt reads the files again. */
function discard (state: State): void {
  for (const { handle } of state.pending) {
    for (const map of [state.known.names, state.known.paths]) {
      for (const [key, value] of map) if (value === handle) map.delete(key)
    }
    state.libraries.delete(handle)
  }
  state.pending = []
}

function keep (state: State, found: Found[]): void {
  state.pending = found
  for (const { handle, program } of found) state.libraries.set(handle, { path: program.path, program, memoryBase: 0, tableBase: 0 })
}

async function needed (call: Call): Promise<typeof NEVER> {
  const state = stateOf(call.process)
  const { program } = call.process
  const dynamic = program.info.dynamic as NonNullable<Program['info']['dynamic']>
  const found: Found[] = []
  const request = { cwd: call.process.cwd, libraryPath: libraryPathOf(call.process.env), runtimePath: dynamic.runtimePath, origin: dirname(program.path) }
  try {
    for (const name of dynamic.needed) await plan(call.kernel, name, request, state.known, found)
  } catch (error) {
    if (!(error instanceof LibraryFailure)) throw error
    await complain(call, `error: Linker error: ${error.message}\n`)
    call.kernel.endProcess(call.process, { code: 1 })
    return NEVER
  }
  keep(state, found)
  return answer(call, json(planned(0, found)))
}

function libraryPathOf (env: readonly string[]): string[] {
  return env.find((line) => line.startsWith('LD_LIBRARY_PATH='))?.slice('LD_LIBRARY_PATH='.length).split(':') ?? []
}

async function complain (call: Call, message: string): Promise<void> {
  const file = call.process.fds.get(2)?.file
  const text = encoder.encode(message)
  if (file !== undefined) await file.write(call, text).catch(() => {})
  else await Promise.resolve(call.kernel.options.errors(text)).catch(() => {})
}

export const librariesCalls: CallFamily = {
  $dl_lock: async (call) => {
    const state = stateOf(call.process)
    await until(call, () => state.owner === undefined || state.owner === call.thread || state.owner.ended)
    if (state.owner !== call.thread) {
      discard(state)
      state.depth = 0
    }
    state.owner = call.thread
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
  $dl_open: async (call, pathPtr: number, pathLength: number, libraryPathPtr: number, libraryPathLength: number, flags: number) => {
    const state = stateOf(call.process)
    const name = call.memory.string(pathPtr, pathLength)
    const libraryPath = libraryPathLength === 0 ? libraryPathOf(call.process.env) : call.memory.string(libraryPathPtr, libraryPathLength).split(':')
    const found: Found[] = []
    let root: number
    try {
      // A library opened while the program runs brings no runtime path of the program's: the reference gives none.
      root = await plan(call.kernel, name, { cwd: call.process.cwd, libraryPath, runtimePath: [], origin: '/' }, state.known, found)
    } catch (error) {
      if (!(error instanceof LibraryFailure)) throw error
      return answer(call, encoder.encode(`failed to load module: ${error.message}`), E.NOEXEC)
    }
    keep(state, found)
    if ((flags & RTLD_NOLOAD) !== 0 && found.length > 0) {
      discard(state)
      return answer(call, encoder.encode(`failed to load module: ${name} is not loaded`), E.NOEXEC)
    }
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
      return { handle, path: library.path, memoryBase: library.memoryBase, tableBase: library.tableBase }
    })
    call.process.libraries = [...call.process.libraries, ...found.map(({ handle, program }, index) => ({ handle, path: program.path, module: program.module, info: program.info, memoryBase: (placed[index] as Placed).memoryBase, tableBase: (placed[index] as Placed).tableBase }))]
    await record(call, state, { op: 'load', libraries: placed })
    return E.SUCCESS
  },
  $dl_entry: async (call) => {
    const state = stateOf(call.process)
    const entry = JSON.parse(decoder.decode(call.thread.channel.sentData())) as NonNullable<LinkEntry>
    if (entry.op === 'load') throw fail(E.INVAL)
    if (entry.op === 'closure') {
      // Only the latest content of a slot matters to a thread that has not seen the earlier ones.
      const earlier = state.slotEntries.get(entry.slot)
      if (earlier !== undefined) state.log[earlier] = null
      state.slotEntries.set(entry.slot, state.log.length)
    }
    await record(call, state, entry)
    return E.SUCCESS
  },
  $dl_closure_take: (call) => {
    const state = stateOf(call.process)
    const slot = state.freeSlots.pop()
    if (slot === undefined) return answer(call, new Uint8Array(0))
    state.takenSlots.add(slot)
    return answer(call, json(slot))
  },
  // With a count, `slot` begins a run of new free slots; without, it is one that was taken and is free again.
  $dl_closure_give: (call, slot: number, count: number) => {
    const state = stateOf(call.process)
    if (count === 0) {
      if (state.takenSlots.delete(slot >>> 0)) state.freeSlots.push(slot >>> 0)
      return E.SUCCESS
    }
    for (let next = 0; next < Math.min(count >>> 0, MOST_SLOTS) && state.freeSlots.length < MOST_SLOTS; next++) state.freeSlots.push((slot >>> 0) + next)
    return E.SUCCESS
  },
  $dl_log: async (call, from: number) => {
    const state = stateOf(call.process)
    // A thread that starts before the program's own libraries are recorded waits for them.
    if (from === 0 && call.thread.tid !== call.process.pid) await until(call, () => state.log.length > 0)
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
  $dl_fail: async (call, code: number) => {
    await complain(call, decoder.decode(call.thread.channel.sentData()))
    call.kernel.endProcess(call.process, { code })
    return NEVER
  }
}
