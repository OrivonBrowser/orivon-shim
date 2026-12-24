// Random programs of memory instructions for arena-memory.test.ts, each made together with what it leaves in one flat
// memory: the module's bytes and the model of its effect are written by the same step.

import { ARENA } from '../../arena/layout.js'
import { constant, joined, leb } from '../../wasm-code.js'

const I32 = 0x7f
const PAGE = 65_536
const END_OF_MEMORY = 2 ** 32
export const OWN_BYTES = 2 * PAGE
/** The stretches of the arena the programs touch: its first addresses, near 3 GiB, and its last, near 4 GiB. */
export const WINDOW = PAGE
export const HIGH = END_OF_MEMORY - WINDOW
/** Where a program leaves what it loads, in own memory. */
const RESULTS = 0x100
export const PARAMS = 8
/** Two locals after the parameters, for addresses kept and taken again. */
const LOCALS = 2

export interface Flat {
  /** Own memory, then the two stretches of the arena. */
  readonly own: Uint8Array
  readonly low: Uint8Array
  readonly high: Uint8Array
}

export interface Program {
  readonly bytes: Uint8Array
  readonly args: readonly number[]
  readonly traps: boolean
  /** What was done, for the message of a failure. */
  readonly steps: readonly string[]
}

class Trap extends Error {}

/** Numbers that come again for the same seed. */
export function random (seed: number): (below: number) => number {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0 || 1
  return (below) => {
    state ^= state << 13; state >>>= 0
    state ^= state >>> 17
    state ^= state << 5; state >>>= 0
    return state % below
  }
}

/** The bytes an access reaches. The address alone chooses the memory, and the offset never carries it into the other. */
function reach (memory: Flat, address: number, offset: number, size: number): Uint8Array {
  const from = address + offset
  if (address < ARENA) {
    if (from + size > OWN_BYTES) throw new Trap()
    return memory.own.subarray(from, from + size)
  }
  if (from + size > END_OF_MEMORY) throw new Trap()
  if (from >= HIGH) return memory.high.subarray(from - HIGH, from - HIGH + size)
  if (from + size > ARENA + WINDOW) throw new Error(`the generator reached outside what is compared: ${from}`)
  return memory.low.subarray(from - ARENA, from - ARENA + size)
}

const toBig = (bytes: Uint8Array): bigint => bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n)

function toBytes (value: bigint, size: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, at) => Number((value >> BigInt(8 * at)) & 0xffn))
}

const extend = (bytes: Uint8Array, size: number, signed: boolean): Uint8Array => {
  const out = new Uint8Array(size).fill(signed && (bytes[bytes.length - 1] as number) >= 0x80 ? 0xff : 0)
  out.set(bytes)
  return out
}

type Kind = 'i32' | 'i64' | 'f32' | 'f64' | 'v128'
const WIDTH: Readonly<Record<Kind, number>> = { i32: 4, i64: 8, f32: 4, f64: 8, v128: 16 }
const STORE: Readonly<Record<Kind, readonly number[]>> = { i32: [0x36], i64: [0x37], f32: [0x38], f64: [0x39], v128: [0xfd, 0x0b] }

function signedLeb (value: bigint): number[] {
  const out: number[] = []
  for (let rest = value; ;) {
    const byte = Number(rest & 0x7fn)
    rest >>= 7n
    const done = (rest === 0n && (byte & 0x40) === 0) || (rest === -1n && (byte & 0x40) !== 0)
    out.push(done ? byte : byte | 0x80)
    if (done) return out
  }
}

function constantOf (kind: Kind, bytes: Uint8Array): number[] {
  if (kind === 'i32') return [0x41, ...signedLeb(BigInt.asIntN(32, toBig(bytes)))]
  if (kind === 'i64') return [0x42, ...signedLeb(BigInt.asIntN(64, toBig(bytes)))]
  if (kind === 'v128') return [0xfd, 0x0c, ...bytes]
  return [kind === 'f32' ? 0x43 : 0x44, ...bytes]
}

/** `[opcode, kind of the value, bytes reached, signed]`. */
const LOADS: ReadonlyArray<readonly [number, Kind, number, boolean]> = [
  [0x28, 'i32', 4, false], [0x29, 'i64', 8, false], [0x2a, 'f32', 4, false], [0x2b, 'f64', 8, false], [0x2c, 'i32', 1, true], [0x2d, 'i32', 1, false], [0x2e, 'i32', 2, true],
  [0x2f, 'i32', 2, false], [0x30, 'i64', 1, true], [0x31, 'i64', 1, false], [0x32, 'i64', 2, true], [0x33, 'i64', 2, false], [0x34, 'i64', 4, true], [0x35, 'i64', 4, false]
]
const STORES: ReadonlyArray<readonly [number, Kind, number]> = [
  [0x36, 'i32', 4], [0x37, 'i64', 8], [0x38, 'f32', 4], [0x39, 'f64', 8], [0x3a, 'i32', 1], [0x3b, 'i32', 2], [0x3c, 'i64', 1], [0x3d, 'i64', 2], [0x3e, 'i64', 4]
]
/** The order of the widths in the atomics' opcodes. */
const ATOMIC: ReadonlyArray<readonly [Kind, number]> = [['i32', 4], ['i64', 8], ['i32', 1], ['i32', 2], ['i64', 1], ['i64', 2], ['i64', 4]]
const RMW: ReadonlyArray<readonly [number, (old: bigint, by: bigint) => bigint]> = [
  [0x1e, (a, b) => a + b], [0x25, (a, b) => a - b], [0x2c, (a, b) => a & b], [0x33, (a, b) => a | b], [0x3a, (a, b) => a ^ b], [0x41, (_, b) => b]
]
const LANES = [1, 2, 4, 8]

/** `v128.load` and its kin: the bytes reached, and the sixteen they make. */
const VECTOR_LOADS: ReadonlyArray<readonly [number, number, (read: Uint8Array) => Uint8Array]> = [
  [0, 16, (read) => read],
  ...([[1, 1, true], [2, 1, false], [3, 2, true], [4, 2, false], [5, 4, true], [6, 4, false]] as const).map(([code, lane, signed]) => [code, 8,
    (read: Uint8Array) => joined(Array.from({ length: 8 / lane }, (_, at) => extend(read.subarray(at * lane, (at + 1) * lane), 2 * lane, signed)))] as const),
  ...LANES.map((lane, index) => [7 + index, lane, (read: Uint8Array) => joined(new Array<Uint8Array>(16 / lane).fill(read))] as const),
  [92, 4, (read) => extend(read, 16, false)],
  [93, 8, (read) => extend(read, 16, false)]
]

interface Place {
  readonly address: number
  readonly offset: number
}

class Writer {
  readonly code: number[] = []
  readonly args: number[] = []
  readonly steps: string[] = []
  #results = RESULTS
  readonly #kept: Array<number | undefined> = new Array<number | undefined>(LOCALS).fill(undefined)

  constructor (readonly next: (below: number) => number, readonly memory: Flat) {}

  bytes (size: number): Uint8Array {
    return Uint8Array.from({ length: size }, () => this.next(256))
  }

  /** The address operand, by each way a program comes by one. */
  address (value: number): number[] {
    const local = PARAMS + this.next(LOCALS)
    const way = this.next(5)
    const held = this.#kept.indexOf(value)
    if (held >= 0 && this.next(2) === 0) return [0x20, PARAMS + held]
    if (way === 0 && this.args.length < PARAMS) return [0x20, this.args.push(value | 0) - 1]
    if (way === 1) {
      const part = this.next(64)
      return [0x41, ...constant(value - part), 0x41, ...constant(part), 0x6a]
    }
    if (way === 2) {
      this.#kept[local - PARAMS] = value
      return [0x41, ...constant(value), 0x22, local]
    }
    return [0x41, ...constant(value)]
  }

  /** A place for `size` bytes, aligned to `align`, split into an address and a static offset that stays in one memory. */
  place (size: number, align = 1): Place {
    const region = this.next(3)
    const inside = (from: number, length: number): number => from + Math.floor(this.next(length - size) / align) * align
    if (region === 0) {
      const at = inside(0x8000, OWN_BYTES - 0x8000)
      const offset = this.next(2) === 0 ? this.next(64) : this.next(at + 1)
      return { address: at - offset, offset }
    }
    const at = region === 1 ? inside(ARENA, WINDOW) : inside(HIGH, WINDOW + 1)
    const way = this.next(3)
    // The last: from the arena's first addresses, so the offset is what is left up to the place, near 1 GiB for the top.
    const offset = way === 0 ? 0 : way === 1 ? this.next(Math.min(64, at - ARENA + 1)) : at - ARENA - this.next(Math.min(64, at - ARENA + 1))
    return { address: at - offset, offset }
  }

  /** An address and offset whose access must trap: past the end of either memory, or across from own to the arena. */
  beyond (size: number, align: number): Place {
    const round = (value: number): number => value - value % align
    const near = [ARENA, END_OF_MEMORY][this.next(2)] as number
    const offset = round(near - 1 - this.next(0x200))
    const way = this.next(3)
    if (way === 0) return { address: round(0x8000 + this.next(0x1000)), offset }
    if (way === 1) return { address: ARENA + round(this.next(0x1000)), offset: round(END_OF_MEMORY - 1 - this.next(0x200)) }
    return this.next(2) === 0 ? { address: END_OF_MEMORY - align, offset: align + round(this.next(64)) } : { address: round(OWN_BYTES - size + align), offset: 0 }
  }

  memarg (size: number, offset: number): number[] {
    return [Math.log2(size), ...leb(offset)]
  }

  /** Where the value on the stack after `made` goes, and what the model writes there. */
  keep (kind: Kind, made: readonly number[], value: () => Uint8Array): void {
    const at = this.#results
    this.#results += 16
    this.code.push(0x41, ...constant(at), ...made, ...STORE[kind], 0, 0)
    const result = value()
    this.memory.own.set(result, at)
  }
}

type Step = (writer: Writer, place: (size: number, align?: number) => Place) => void

const load: Step = (writer, place) => {
  const [op, kind, size, signed] = LOADS[writer.next(LOADS.length)] as typeof LOADS[number]
  const { address, offset } = place(size)
  writer.steps.push(`load 0x${op.toString(16)} at ${address}+${offset}`)
  writer.keep(kind, [...writer.address(address), op, 0, ...leb(offset)], () => extend(reach(writer.memory, address, offset, size).slice(), WIDTH[kind], signed))
}

const store: Step = (writer, place) => {
  const [op, kind, size] = STORES[writer.next(STORES.length)] as typeof STORES[number]
  const { address, offset } = place(size)
  const value = writer.bytes(WIDTH[kind])
  writer.steps.push(`store 0x${op.toString(16)} at ${address}+${offset}`)
  writer.code.push(...writer.address(address), ...constantOf(kind, value), op, 0, ...leb(offset))
  reach(writer.memory, address, offset, size).set(value.subarray(0, size))
}

const vectorLoad: Step = (writer, place) => {
  const [code, size, make] = VECTOR_LOADS[writer.next(VECTOR_LOADS.length)] as typeof VECTOR_LOADS[number]
  const { address, offset } = place(size)
  writer.steps.push(`vector load ${code} at ${address}+${offset}`)
  writer.keep('v128', [...writer.address(address), 0xfd, code, 0, ...leb(offset)], () => make(reach(writer.memory, address, offset, size).slice()))
}

const vectorStore: Step = (writer, place) => {
  const { address, offset } = place(16)
  const value = writer.bytes(16)
  writer.steps.push(`vector store at ${address}+${offset}`)
  writer.code.push(...writer.address(address), ...constantOf('v128', value), 0xfd, 0x0b, 0, ...leb(offset))
  reach(writer.memory, address, offset, 16).set(value)
}

const lane: Step = (writer, place) => {
  const index = writer.next(4)
  const size = LANES[index] as number
  const which = writer.next(16 / size)
  const { address, offset } = place(size)
  const value = writer.bytes(16)
  const loads = writer.next(2) === 0
  writer.steps.push(`lane ${loads ? 'load' : 'store'} ${size} at ${address}+${offset}`)
  const made = [...writer.address(address), ...constantOf('v128', value), 0xfd, (loads ? 84 : 88) + index, 0, ...leb(offset), which]
  if (!loads) {
    writer.code.push(...made)
    reach(writer.memory, address, offset, size).set(value.subarray(which * size, (which + 1) * size))
    return
  }
  writer.keep('v128', made, () => {
    const out = value.slice()
    out.set(reach(writer.memory, address, offset, size), which * size)
    return out
  })
}

const atomic: Step = (writer, place) => {
  const width = writer.next(ATOMIC.length)
  const [kind, size] = ATOMIC[width] as typeof ATOMIC[number]
  const { address, offset } = place(size, size)
  const held = (): Uint8Array => reach(writer.memory, address, offset, size)
  const form = writer.next(4)
  const value = writer.bytes(WIDTH[kind])
  const by = toBig(value.subarray(0, size))
  const arg = writer.memarg(size, offset)
  writer.steps.push(`atomic ${['load', 'store', 'rmw', 'cmpxchg'][form] as string} ${size} at ${address}+${offset}`)
  if (form === 0) writer.keep(kind, [...writer.address(address), 0xfe, 0x10 + width, ...arg], () => extend(held().slice(), WIDTH[kind], false))
  else if (form === 1) {
    writer.code.push(...writer.address(address), ...constantOf(kind, value), 0xfe, 0x17 + width, ...arg)
    held().set(value.subarray(0, size))
  } else if (form === 2) {
    const [code, apply] = RMW[writer.next(RMW.length)] as typeof RMW[number]
    writer.keep(kind, [...writer.address(address), ...constantOf(kind, value), 0xfe, code + width, ...arg], () => {
      const old = held().slice()
      held().set(toBytes(apply(toBig(old), by), size))
      return extend(old, WIDTH[kind], false)
    })
  } else {
    // Half the time the value that is there, so that it is replaced.
    const there = writer.next(2) === 0 && address + offset + size <= (address < ARENA ? OWN_BYTES : END_OF_MEMORY)
    const expected = there ? extend(held().slice(), WIDTH[kind], false) : writer.bytes(WIDTH[kind])
    writer.keep(kind, [...writer.address(address), ...constantOf(kind, expected), ...constantOf(kind, value), 0xfe, 0x48 + width, ...arg], () => {
      const old = held().slice()
      if (toBig(old) === toBig(expected.subarray(0, size))) held().set(value.subarray(0, size))
      return extend(old, WIDTH[kind], false)
    })
  }
}

const waitNotify: Step = (writer, place) => {
  const form = writer.next(3)
  const size = form === 2 ? 8 : 4
  const { address, offset } = place(size, size)
  const held = (): Uint8Array => reach(writer.memory, address, offset, size)
  writer.steps.push(`${form === 0 ? 'notify' : 'wait'} ${size} at ${address}+${offset}`)
  if (form === 0) {
    writer.keep('i32', [...writer.address(address), 0x41, 1, 0xfe, 0x00, ...writer.memarg(size, offset)], () => { held(); return new Uint8Array(4) })
    return
  }
  const kind: Kind = form === 2 ? 'i64' : 'i32'
  const equal = writer.next(2) === 0 && address + offset + size <= (address < ARENA ? OWN_BYTES : END_OF_MEMORY)
  const expected = equal ? held().slice() : writer.bytes(size)
  // No time to wait: 2 is "timed out", 1 is "it holds something else".
  writer.keep('i32', [...writer.address(address), ...constantOf(kind, expected), 0x42, 0, 0xfe, form, ...writer.memarg(size, offset)],
    () => toBytes(toBig(held()) === toBig(expected) ? 2n : 1n, 4))
}

/** The address and length of one side of `memory.copy` or `fill`; with `past`, one that reaches beyond its memory. */
function span (writer: Writer, length: number, past: boolean): number {
  const region = writer.next(3)
  if (past) return region === 0 ? OWN_BYTES - length + 1 + writer.next(64) : END_OF_MEMORY - 1 - writer.next(length - 1)
  if (region === 0) return writer.next(2) === 0 ? 0x8000 + writer.next(64) : OWN_BYTES - length - writer.next(64)
  if (region === 1) return ARENA + writer.next(64)
  return END_OF_MEMORY - length - (length === 0 ? 1 : 0) - writer.next(64)
}

function bulk (writer: Writer, past: boolean): void {
  // Two bytes at the least where it is to pass the end: one byte at the last address does not.
  const length = past ? 2 + writer.next(200) : writer.next(8) > 0 ? 1 + writer.next(200) : 0
  const copy = writer.next(2) === 0
  const side = past ? writer.next(copy ? 2 : 1) : -1
  const to = span(writer, length, side === 0)
  if (copy) {
    // Half the time both sides of one memory, close enough to overlap.
    const from = side === -1 && writer.next(3) === 0 ? Math.max(to < ARENA ? 0x8000 : ARENA, to - writer.next(Math.min(32, to % ARENA + 1))) : span(writer, length, side === 1)
    writer.steps.push(`copy ${length} from ${from} to ${to}`)
    writer.code.push(...writer.address(to), ...writer.address(from), 0x41, ...constant(length), 0xfc, 10, 0, 0)
    const read = reach(writer.memory, from, 0, length).slice()
    reach(writer.memory, to, 0, length).set(read)
  } else {
    const value = writer.next(256)
    writer.steps.push(`fill ${length} at ${to} with ${value}`)
    writer.code.push(...writer.address(to), 0x41, ...constant(value), 0x41, ...constant(length), 0xfc, 11, 0)
    reach(writer.memory, to, 0, length).fill(value)
  }
}

const STEPS: readonly Step[] = [load, load, store, store, vectorLoad, vectorStore, lane, atomic, atomic, waitNotify, (writer) => { bulk(writer, false) }, (writer) => { bulk(writer, false) }]

const name = (text: string): number[] => [...leb(text.length), ...Array.from(text, (letter) => letter.charCodeAt(0))]
const section = (id: number, body: readonly number[]): number[] => [id, ...leb(body.length), ...body]

function moduleOf (code: readonly number[]): Uint8Array {
  const body = [1, LOCALS, I32, ...code, 0x0b]
  return joined([
    [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    section(1, [1, 0x60, PARAMS, ...new Array<number>(PARAMS).fill(I32), 0]),
    section(2, [1, ...name('env'), ...name('memory'), 2, 3, OWN_BYTES / PAGE, ...leb(ARENA / PAGE)]),
    section(3, [1, 0]),
    section(7, [1, ...name('run'), 0, 0]),
    section(10, [1, ...leb(body.length), ...body])
  ])
}

/** One program of `seed`, its effect already on `memory`. Every third ends on an instruction that traps. */
export function memoryProgram (seed: number, memory: Flat): Program {
  const next = random(seed)
  const writer = new Writer(next, memory)
  for (let left = 8 + next(24); left > 0; left--) (STEPS[next(STEPS.length)] as Step)(writer, (size, align) => writer.place(size, align))
  let traps = false
  if (seed % 3 === 0) {
    const last = next(STEPS.length)
    try {
      if (last >= STEPS.length - 2) bulk(writer, true)
      else (STEPS[last] as Step)(writer, (size, align = 1) => writer.beyond(size, align))
      throw new Error(`seed ${seed}: the last instruction was to trap and the model lets it through`)
    } catch (error) {
      if (!(error instanceof Trap)) throw error
      traps = true
    }
  }
  return { bytes: moduleOf(writer.code), args: writer.args, traps, steps: writer.steps }
}
