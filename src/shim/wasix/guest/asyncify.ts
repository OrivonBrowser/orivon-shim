// The stack switcher a program built with asyncify carries in its exports, and everything a saved stack is made of: the
// frames asyncify writes, the exported globals that move with a stack, and the free part of the stack the frames go to.
// The frames and the program's own stack share one region, from its lowest byte up to the stack pointer.

import type { GuestMemory } from '../../wasi/memory.js'
import type { Entry } from '../messages.js'
import type { ModuleInfo } from '../module-info.js'

/** asyncify_get_state's answers. */
export const State = { NORMAL: 0, UNWINDING: 1, REWINDING: 2 } as const

/** asyncify's data: the current end of the frames and the end of the room they have, as two i32. */
const HEADER = 8
/** Where the stack of a thread's start struct names its size (wasi_thread_start_t). */
const THREAD_STACK_SIZE_AT = 56

export interface Asyncify {
  state (): number
  startUnwind (data: number): void
  stopUnwind (): void
  startRewind (data: number): void
  stopRewind (): void
}

/** The switcher of a module, or undefined when it was not built with asyncify. */
export function asyncifyOf (instance: WebAssembly.Instance): Asyncify | undefined {
  const exported = instance.exports as Record<string, unknown>
  const named = (name: string): ((...args: number[]) => number) | undefined => {
    const value = exported[`asyncify_${name}`]
    return typeof value === 'function' ? value as (...args: number[]) => number : undefined
  }
  const [state, startUnwind, stopUnwind, startRewind, stopRewind] =
    ['get_state', 'start_unwind', 'stop_unwind', 'start_rewind', 'stop_rewind'].map(named)
  if (state === undefined || startUnwind === undefined || stopUnwind === undefined || startRewind === undefined || stopRewind === undefined) return undefined
  return {
    state: () => state(),
    startUnwind: (data) => { startUnwind(data) },
    stopUnwind: () => { stopUnwind() },
    startRewind: (data) => { startRewind(data) },
    stopRewind: () => { stopRewind() }
  }
}

/** A stack's place: the lowest byte frames may use, and the stack pointer, which is where they must stop. */
export interface StackRoom {
  readonly low: number
  readonly pointer: number
}

function globalValue (instance: WebAssembly.Instance, name: string): number | undefined {
  const value = (instance.exports as Record<string, unknown>)[name]
  return value instanceof WebAssembly.Global ? Number(value.value) >>> 0 : undefined
}

/** The stack of a program that loads libraries, which the host placed: every module imports its pointer. */
export interface LinkedStack {
  readonly pointer: WebAssembly.Global
  readonly low: number
}

/**
 * What is left alone below a stack that begins at address 0: C library code reads through a null pointer where the
 * pointer is optional, and finds nothing only while nothing was written there.
 */
export const NULL_PAGE = 1024

/**
 * Where the frames of a thread's stack may go. A thread's start struct names its stack; the first stack lies between the
 * data and the stack pointer's first value, and below the data when the program puts its stack first. `left` is where that
 * stack stopped, when a handler runs on another: the pointer then says nothing of where the thread's own lies.
 */
export function stackRoom (instance: WebAssembly.Instance, memory: GuestMemory, entry: Entry, linked?: LinkedStack, left = 0): StackRoom {
  const pointer = left !== 0 ? left : linked === undefined ? globalValue(instance, '__stack_pointer') ?? 0 : Number(linked.pointer.value) >>> 0
  let started = entry
  while (started.kind === 'rewind') started = started.entry
  if (started.kind === 'thread') {
    const top = memory.readU32(started.start)
    const size = memory.readU32(started.start + THREAD_STACK_SIZE_AT)
    return { low: Math.max(0, top - size), pointer }
  }
  if (linked !== undefined) return { low: linked.low, pointer }
  const low = globalValue(instance, '__stack_low')
  if (low !== undefined) return { low: Math.max(low, NULL_PAGE), pointer }
  const dataEnd = globalValue(instance, '__data_end') ?? 0
  return { low: dataEnd < pointer ? dataEnd : NULL_PAGE, pointer }
}

/** Starts an unwind into the free part of the stack; false when not even the header fits. */
export function beginUnwind (asyncify: Asyncify, memory: GuestMemory, room: StackRoom): boolean {
  if (room.pointer - room.low < HEADER) return false
  memory.u32(room.low, room.low + HEADER)
  memory.u32(room.low + 4, room.pointer)
  asyncify.startUnwind(room.low)
  return true
}

/** Ends an unwind: the frames it wrote, copied out of memory. asyncify has trapped by now if they did not fit. */
export function endUnwind (asyncify: Asyncify, memory: GuestMemory, room: StackRoom): Uint8Array {
  const end = memory.readU32(room.low)
  asyncify.stopUnwind()
  return memory.bytes(room.low + HEADER, end - room.low - HEADER).slice()
}

/** Puts saved frames back and starts the rewind: the next call of the entry goes to where the stack was saved. */
export function beginRewind (asyncify: Asyncify, memory: GuestMemory, low: number, frames: Uint8Array): void {
  memory.bytes(low + HEADER, frames.length).set(frames)
  memory.u32(low, low + HEADER + frames.length)
  memory.u32(low + 4, low + HEADER + frames.length)
  asyncify.startRewind(low)
}

/** The bytes of the stack's room that `frames` and the header take from its bottom. */
export function framesEnd (room: StackRoom, frames: Uint8Array): number {
  return room.low + HEADER + frames.length
}

export type Globals = Record<string, number | bigint>

const STACK_POINTER = '__stack_pointer'

type Moving = ReadonlyArray<readonly [string, WebAssembly.Global]>

// Looked up once: every setjmp asks.
const movers = new WeakMap<WebAssembly.Instance, Moving>()

function movingGlobals (instance: WebAssembly.Instance, info: ModuleInfo): Moving {
  let found = movers.get(instance)
  if (found === undefined) {
    const exported = instance.exports as Record<string, WebAssembly.Global>
    // asyncify's own two, which a program with libraries exports, hold nothing between stacks.
    found = info.exports.filter((entry) => entry.kind === 'global' && info.globals[entry.index]?.mutable === true && !entry.name.startsWith('__asyncify_'))
      .map((entry) => [entry.name, exported[entry.name] as WebAssembly.Global] as const)
    movers.set(instance, found)
  }
  return found
}

/**
 * The exported globals a program changes (the stack pointer, the base of thread-local storage). asyncify's own two are not
 * exported and hold nothing between stacks.
 */
export function saveGlobals (instance: WebAssembly.Instance, info: ModuleInfo, linked?: LinkedStack): Globals {
  const saved: Globals = {}
  for (const [name, global] of movingGlobals(instance, info)) saved[name] = global.value as number | bigint
  if (linked !== undefined) saved[STACK_POINTER] = linked.pointer.value as number
  return saved
}

export function restoreGlobals (instance: WebAssembly.Instance, globals: Globals, linked?: LinkedStack): void {
  const exported = instance.exports as Record<string, WebAssembly.Global>
  for (const [name, value] of Object.entries(globals)) {
    if (name === STACK_POINTER && linked !== undefined) linked.pointer.value = value
    else (exported[name] as WebAssembly.Global).value = value
  }
}
