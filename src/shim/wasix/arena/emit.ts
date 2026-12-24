// The instructions that stand for one memory instruction of a rewritten module: each asks whether its address is in
// the arena and then acts on memory 1 at `address - ARENA`, else on memory 0 as written.

import { type Access, BULK, type Bulk, constant, I32, leb, PREFIX } from '../wasm-code.js'
import { ARENA } from './layout.js'

const OP = { IF: 0x04, ELSE: 0x05, END: 0x0b, DROP: 0x1a, GET: 0x20, SET: 0x21, TEE: 0x22, SIZE: 0x3f, GROW: 0x40, CONST: 0x41, GE_U: 0x4f, ADD: 0x6a, SUB: 0x6b, SHR_U: 0x76 } as const
const VOID = 0x40

const get = (local: number): number[] => [OP.GET, ...leb(local)]
const number = (value: number): number[] => [OP.CONST, ...constant(value)]
/** `address >= ARENA`, over the address on the stack. */
const inArena = [...number(ARENA), OP.GE_U]
/** The address in memory 1 of the arena address in `local`. */
const within = (local: number): number[] => [...get(local), ...number(ARENA), OP.SUB]

/** `alignment, memory, offset`: bit 6 of the first says that a memory's number follows. */
function memarg ({ align, offset }: Access, memory: number): number[] {
  return memory === 0 ? [...leb(align), ...leb(offset)] : [...leb(align | 0x40), memory, ...leb(offset)]
}

/**
 * Brings this thread's size of a memory up to date where `end` (an address within it, on the stack) is past what it
 * knows: an engine tells a thread of a growth only when it next gets to it, and atomics and bulk instructions trap.
 */
function follow (end: readonly number[], memory: 0 | 1): number[] {
  return [...end, ...number(16), OP.SHR_U, OP.SIZE, memory, OP.GE_U, OP.IF, VOID, ...number(0), OP.GROW, memory, OP.DROP, OP.END]
}

/** The access, with its address in `address` and its other operands in `rest`. */
function branches (found: Access, address: number, rest: readonly number[], following: boolean): number[] {
  const operands = rest.flatMap(get)
  const type = found.results[0] ?? VOID
  const grown = following && found.kind === 'atomic' ? follow([...within(address), ...number(found.offset + found.size - 1), OP.ADD], 1) : []
  return [
    OP.IF, type,
    ...grown, ...within(address), ...operands, ...found.op, ...memarg(found, 1), ...found.tail,
    OP.ELSE,
    ...get(address), ...operands, ...found.op, ...memarg(found, 0), ...found.tail,
    OP.END
  ]
}

/** In place of the instruction: its operands are moved from the stack to the scratch locals. */
export function inline (found: Access, address: number, rest: readonly number[]): number[] {
  const moved = rest.slice().reverse().flatMap((local) => [OP.SET, ...leb(local)])
  return [...moved, OP.TEE, ...leb(address), ...inArena, ...branches(found, address, rest, true)]
}

/** A function's body whose parameters are the instruction's operands. */
export function accessHelper (found: Access): number[] {
  const rest = found.params.slice(1).map((_, index) => index + 1)
  return [0, ...get(0), ...inArena, ...branches(found, 0, rest, true), OP.END]
}

/** `memory.init`, `copy` or `fill` as a function of its three operands: each side may be in either memory. */
export function bulkHelper (found: Bulk): number[] {
  // Which operands are addresses; the third operand is the length.
  const addresses = found.code === BULK.COPY ? [0, 1] : [0]
  const code: number[] = [0]
  for (const operand of addresses) {
    code.push(...get(operand), ...inArena, OP.IF, VOID, ...follow([...within(operand), ...get(2), OP.ADD, ...number(1), OP.SUB], 1), OP.END)
  }
  const emit = (chosen: readonly number[]): number[] => {
    if (chosen.length < addresses.length) {
      const operand = addresses[chosen.length] as number
      return [...get(operand), ...inArena, OP.IF, VOID, ...emit([...chosen, 1]), OP.ELSE, ...emit([...chosen, 0]), OP.END]
    }
    const operands = [0, 1, 2].flatMap((operand) => chosen[operand] === 1 ? within(operand) : get(operand))
    const segment = found.code === BULK.INIT ? leb(found.segment) : []
    // memory-bounds.ts follows a growth of own memory only for an instruction that names no other.
    const mixed = chosen.includes(1)
      ? addresses.flatMap((operand) => chosen[operand] === 0 ? follow([...get(operand), ...get(2), OP.ADD, ...number(1), OP.SUB], 0) : [])
      : []
    return [...mixed, ...operands, PREFIX.MISC, ...leb(found.code), ...segment, ...chosen]
  }
  return [...code, ...emit([]), OP.END]
}

/** The values a bulk operation takes: all are `i32`. */
export const BULK_PARAMS: readonly number[] = [I32, I32, I32]
