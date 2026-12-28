// The instructions that stand for one memory instruction of a rewritten module: each asks whether its address is in
// the arena and then acts on memory 1 at `address - ARENA`, else on memory 0 as written.

import { type Access, BULK, type Bulk, constant, I32, leb, PREFIX } from '../wasm-code.js'
import { ARENA } from './layout.js'
import { Writer } from './writer.js'

const OP = { IF: 0x04, ELSE: 0x05, END: 0x0b, DROP: 0x1a, GET: 0x20, SET: 0x21, TEE: 0x22, SIZE: 0x3f, GROW: 0x40, CONST: 0x41, GE_U: 0x4f, ADD: 0x6a, SUB: 0x6b, SHR_U: 0x76 } as const
const VOID = 0x40

const get = (local: number): number[] => [OP.GET, ...leb(local)]
const number = (value: number): number[] => [OP.CONST, ...constant(value)]
const ARENA_NUMBER = number(ARENA)
/** `address >= ARENA`, over the address on the stack. */
const inArena = [...ARENA_NUMBER, OP.GE_U]
/** The address in memory 1 of the arena address in `local`. */
const within = (local: number): number[] => [...get(local), ...ARENA_NUMBER, OP.SUB]

/**
 * Brings this thread's size of a memory up to date where `end` (an address within it, on the stack) is past what it
 * knows: an engine tells a thread of a growth only when it next gets to it, and atomics and bulk instructions trap.
 */
function follow (end: readonly number[], memory: 0 | 1): number[] {
  return [...end, ...number(16), OP.SHR_U, OP.SIZE, memory, OP.GE_U, OP.IF, VOID, ...number(0), OP.GROW, memory, OP.DROP, OP.END]
}

function local (out: Writer, op: number, index: number): void {
  out.byte(op)
  out.unsigned(index)
}

/** The instruction on a memory: `alignment, memory, offset`, bit 6 of the first saying that a memory's number follows. */
function operation (out: Writer, found: Access, memory: number): void {
  out.put(found.op)
  if (memory === 0) out.unsigned(found.align)
  else { out.unsigned(found.align | 0x40); out.byte(memory) }
  out.unsigned(found.offset)
  out.put(found.tail)
}

/** The access, with its address in `address` and its other operands in `rest`. */
function branches (out: Writer, found: Access, address: number, rest: readonly number[]): void {
  out.byte(OP.IF)
  out.byte(found.results[0] ?? VOID)
  if (found.kind === 'atomic') out.put(follow([...within(address), ...number(found.offset + found.size - 1), OP.ADD], 1))
  local(out, OP.GET, address)
  out.put(ARENA_NUMBER)
  out.byte(OP.SUB)
  for (const operand of rest) local(out, OP.GET, operand)
  operation(out, found, 1)
  out.byte(OP.ELSE)
  local(out, OP.GET, address)
  for (const operand of rest) local(out, OP.GET, operand)
  operation(out, found, 0)
  out.byte(OP.END)
}

/** In place of the instruction: its operands are moved from the stack to the scratch locals. */
export function inline (out: Writer, found: Access, address: number, rest: readonly number[]): void {
  for (let index = rest.length - 1; index >= 0; index--) local(out, OP.SET, rest[index] as number)
  local(out, OP.TEE, address)
  out.put(ARENA_NUMBER)
  out.byte(OP.GE_U)
  branches(out, found, address, rest)
}

/** A function's body whose parameters are the instruction's operands. */
export function accessHelper (found: Access): number[] {
  const out = new Writer(128)
  out.byte(0)
  local(out, OP.GET, 0)
  out.put(inArena)
  branches(out, found, 0, found.params.slice(1).map((_, index) => index + 1))
  out.byte(OP.END)
  return [...out.taken()]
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
