// Reading the names, argument lists and environments a program hands over: every length is bounded before a byte is
// copied, as ARG_MAX bounds them.

import { PathError } from '../../../wasi/fds.js'
import { type GuestMemory, unsigned } from '../../../wasi/memory.js'
import { bytesOfText, textOfBytes } from '../../../fs/name-bytes.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'

export { bytesOfText as argumentBytes }

export const MAX_ARGUMENT_BYTES = LIMITS.argumentBytes
// What Linux takes of empty strings: ARG_MAX holds an 8-byte pointer of each besides its bytes.
const MAX_STRINGS = LIMITS.argumentBytes / 8

export function text (memory: GuestMemory, ptr: number, length: number): string {
  if (unsigned(length) > MAX_ARGUMENT_BYTES) throw new PathError(E['2BIG'])
  return textOfBytes(memory.bytes(ptr, length))
}

/** A path or a program's name: too long a one is refused before a byte of it is read. */
export function pathText (memory: GuestMemory, ptr: number, length: number): string {
  if (unsigned(length) > LIMITS.pathBytes) throw new PathError(E.NAMETOOLONG)
  return text(memory, ptr, length)
}

/** Refuses what a program may not be started with: its arguments and environment together, as `execve` does. */
export function withinArgumentLimit (args: readonly string[], env: readonly string[]): void {
  const budget = new Budget()
  for (const list of [args, env]) for (const entry of list) budget.take(bytesOfText(entry).length + 1)
}

/** What is left of the room one call's strings share. */
export class Budget {
  #left = MAX_ARGUMENT_BYTES

  take (bytes: number): void {
    this.#left -= bytes
    if (this.#left < 0) throw new PathError(E['2BIG'])
  }

  /** One argument or variable of `length` bytes, which its ending zero is added to. */
  takeString (length: number): void {
    if (length + 1 > LIMITS.argumentStringBytes) throw new PathError(E['2BIG'])
    this.take(length + 1)
  }

  get left (): number {
    return this.#left
  }
}

/** `count` pointers at `ptr`, each to a string ended by a zero. */
export function stringArray (memory: GuestMemory, ptr: number, count: number, budget: Budget): string[] {
  const many = unsigned(count)
  if (many > MAX_STRINGS) throw new PathError(E['2BIG'])
  const out: string[] = []
  for (let index = 0; index < many; index++) {
    const at = unsigned(memory.readU32(unsigned(ptr) + index * 4))
    const room = memory.room(at, budget.left + 1)
    if (room <= 0) throw new PathError(E.FAULT)
    const look = memory.bytes(at, room)
    const length = look.indexOf(0)
    if (length < 0) throw new PathError(look.length > budget.left ? E['2BIG'] : E.FAULT)
    budget.takeString(length)
    out.push(textOfBytes(look.subarray(0, length)))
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
  if (entries.some((entry) => !entry.includes('='))) throw new PathError(E.INVAL)
  return [...entries]
}

/** The older calls add to and replace in the caller's environment rather than start a new one. */
export function merged (current: readonly string[], changes: readonly string[]): string[] {
  const out = new Map(current.map((entry) => [entry.slice(0, entry.indexOf('=')), entry]))
  for (const entry of changes) out.set(entry.slice(0, entry.indexOf('=')), entry)
  return [...out.values()]
}
