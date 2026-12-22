// The stack switcher a program built with asyncify carries in its exports, and everything a saved stack is made of: the
// frames asyncify writes, the exported globals that move with a stack, and the free part of the stack the frames go to.
// The frames and the program's own stack share one region, from its lowest byte up to the stack pointer.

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

/**
 * Where the frames of a thread's stack may go. A thread's start struct names its stack; the first stack lies between the
 * data and the stack pointer's first value, and below the data when the program puts its stack first.
 */
export function stackRoom (instance: WebAssembly.Instance, memory: WebAssembly.Memory, entry: Entry): StackRoom {
  const pointer = globalValue(instance, '__stack_pointer') ?? 0
  let started = entry
  while (started.kind === 'rewind') started = started.entry
  if (started.kind === 'thread') {
    const view = new DataView(memory.buffer)
    const top = view.getUint32(started.start, true)
    const size = view.getUint32(started.start + THREAD_STACK_SIZE_AT, true)
    return { low: Math.max(0, top - size), pointer }
  }
  const low = globalValue(instance, '__stack_low')
  if (low !== undefined) return { low, pointer }
  const dataEnd = globalValue(instance, '__data_end') ?? 0
  return { low: dataEnd < pointer ? dataEnd : 0, pointer }
}

/** Starts an unwind into the free part of the stack; false when not even the header fits. */
export function beginUnwind (asyncify: Asyncify, memory: WebAssembly.Memory, room: StackRoom): boolean {
  if (room.pointer - room.low < HEADER) return false
  const view = new DataView(memory.buffer)
  view.setUint32(room.low, room.low + HEADER, true)
  view.setUint32(room.low + 4, room.pointer, true)
  asyncify.startUnwind(room.low)
  return true
}

/** Ends an unwind: the frames it wrote, copied out of memory. asyncify has trapped by now if they did not fit. */
export function endUnwind (asyncify: Asyncify, memory: WebAssembly.Memory, room: StackRoom): Uint8Array {
  const end = new DataView(memory.buffer).getUint32(room.low, true)
  asyncify.stopUnwind()
  return new Uint8Array(memory.buffer).slice(room.low + HEADER, end)
}

/** Puts saved frames back and starts the rewind: the next call of the entry goes to where the stack was saved. */
export function beginRewind (asyncify: Asyncify, memory: WebAssembly.Memory, low: number, frames: Uint8Array): void {
  new Uint8Array(memory.buffer).set(frames, low + HEADER)
  const view = new DataView(memory.buffer)
  view.setUint32(low, low + HEADER + frames.length, true)
  view.setUint32(low + 4, low + HEADER + frames.length, true)
  asyncify.startRewind(low)
}

/** The bytes of the stack's room that `frames` and the header take from its bottom. */
export function framesEnd (room: StackRoom, frames: Uint8Array): number {
  return room.low + HEADER + frames.length
}

export type Globals = Record<string, number | bigint>

function movingGlobals (info: ModuleInfo): string[] {
  return info.exports.filter((entry) => entry.kind === 'global' && info.globals[entry.index]?.mutable === true).map((entry) => entry.name)
}

/**
 * The exported globals a program changes (the stack pointer, the base of thread-local storage). asyncify's own two are not
 * exported and hold nothing between stacks.
 */
export function saveGlobals (instance: WebAssembly.Instance, info: ModuleInfo): Globals {
  const exported = instance.exports as Record<string, WebAssembly.Global>
  return Object.fromEntries(movingGlobals(info).map((name) => [name, (exported[name] as WebAssembly.Global).value as number | bigint]))
}

export function restoreGlobals (instance: WebAssembly.Instance, globals: Globals): void {
  const exported = instance.exports as Record<string, WebAssembly.Global>
  for (const [name, value] of Object.entries(globals)) (exported[name] as WebAssembly.Global).value = value
}
