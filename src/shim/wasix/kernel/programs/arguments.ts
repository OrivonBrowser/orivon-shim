// Reading the names, argument lists and environments a program hands over: every length is bounded before a byte is
// copied, as ARG_MAX bounds them.

import { PathError } from '../../../wasi/fds.js'
import { type GuestMemory, unsigned } from '../../../wasi/memory.js'
import { Err } from './errno.js'

/** The bytes of a program's arguments and environment together, as Linux's ARG_MAX. */
export const MAX_ARGUMENT_BYTES = 1 << 21
const MAX_STRINGS = 1 << 16

const utf8 = new TextDecoder('utf-8', { fatal: true })

function decode (bytes: Uint8Array): string {
  try {
    // A copy: TextDecoder refuses a view of shared memory, which a program's is.
    return utf8.decode(bytes.slice())
  } catch {
    throw new PathError(Err.INVAL)
  }
}

export function text (memory: GuestMemory, ptr: number, length: number): string {
  if (unsigned(length) > MAX_ARGUMENT_BYTES) throw new PathError(Err['2BIG'])
  return decode(memory.bytes(ptr, length))
}

/** What is left of the room one call's strings share. */
export class Budget {
  #left = MAX_ARGUMENT_BYTES

  take (bytes: number): void {
    this.#left -= bytes
    if (this.#left < 0) throw new PathError(Err['2BIG'])
  }

  get left (): number {
    return this.#left
  }
}

/** `count` pointers at `ptr`, each to a string ended by a zero. */
export function stringArray (memory: GuestMemory, ptr: number, count: number, budget: Budget): string[] {
  const many = unsigned(count)
  if (many > MAX_STRINGS) throw new PathError(Err['2BIG'])
  const out: string[] = []
  for (let index = 0; index < many; index++) {
    const at = unsigned(memory.readU32(unsigned(ptr) + index * 4))
    const room = memory.view.byteLength - at
    if (room <= 0) throw new PathError(Err.FAULT)
    const look = memory.bytes(at, Math.min(room, budget.left + 1))
    const length = look.indexOf(0)
    if (length < 0) throw new PathError(look.length > budget.left ? Err['2BIG'] : Err.FAULT)
    budget.take(length + 1)
    out.push(decode(look.subarray(0, length)))
  }
  return out
}

/** The newline separated arguments of the older calls: `proc_exec`, `proc_exec2`, `proc_exec3`. */
export function execLines (value: string): string[] {
  const trimmed = value.replace(/[\r\n]+$/, '')
  return trimmed === '' ? [] : trimmed.split('\n').map((line) => line.replace(/\r$/, ''))
}

/** The list form of `proc_spawn` and `proc_spawn2`, and of every newline separated environment. */
export function listLines (value: string): string[] {
  return value.split(/[\r\n]/).filter((line) => line !== '')
}

/** `KEY=value` entries; one without `=` is refused, as Wasmer refuses it. */
export function environment (entries: readonly string[]): string[] {
  if (entries.some((entry) => !entry.includes('='))) throw new PathError(Err.INVAL)
  return [...entries]
}

/** The older calls add to and replace in the caller's environment rather than start a new one. */
export function merged (current: readonly string[], changes: readonly string[]): string[] {
  const out = new Map(current.map((entry) => [entry.slice(0, entry.indexOf('=')), entry]))
  for (const entry of changes) out.set(entry.slice(0, entry.indexOf('=')), entry)
  return [...out.values()]
}
