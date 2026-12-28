// A loop that only counts ends by itself, so it need not look for signals: no call, no loop inside, and its one way
// round is a `br_if` at its end on a local it steps by a constant, each round and nowhere else setting it. These are the copies and scans where a program spends
// most of its time, and where a load each round costs most. A signal waits for such a loop to end, seconds at the most.

const OP = { BLOCK: 0x02, LOOP: 0x03, IF: 0x04, END: 0x0b, BR: 0x0c, BR_IF: 0x0d, BR_TABLE: 0x0e, CALL: 0x10, CALL_INDIRECT: 0x11, GET: 0x20, SET: 0x21, TEE: 0x22, I32_CONST: 0x41, I32_ADD: 0x6a, TRY_TABLE: 0x1f } as const
/** `i32.ne` to `i32.ge_u`: the comparisons a counted loop goes round on. */
const FIRST_COMPARE = 0x47
const LAST_COMPARE = 0x4f

interface Frame {
  readonly loop: boolean
  /** Where the loop's code begins. */
  readonly at: number
  counted: boolean
  /** Set once a `br_if` at the very end has gone round on a stepped local. */
  closes: boolean
  /** The locals the loop steps by a constant, outside every block in it; made for the first. */
  stepped: Set<number> | undefined
  /** How often each local is set anywhere in the loop; made for the first. */
  sets: Map<number, number> | undefined
}

/**
 * Told every instruction of a function in order, collects the loops that must look for signals. It is told of every
 * instruction of a program, so it keeps the last three in numbers and makes nothing for one that is not a block.
 */
export class Loops {
  readonly asking: number[] = []
  readonly #open: Frame[] = []
  /** The open frames that are loops, and the one a `br_if` has just closed: an interpreter nests blocks by the hundred. */
  readonly #loops: Frame[] = []
  #closing: Frame | undefined
  /** The three instructions before this one, the oldest first; an op of 0 where there is none. */
  #op1 = 0
  #op2 = 0
  #op3 = 0
  #value1 = 0
  #value2 = 0
  #value3 = 0

  /** `value` is the local, constant or label the instruction names; 0 where it names none. */
  step (op: number, value: number, at: number, targets: readonly number[] | undefined): void {
    // A `br_if` round a loop counts only when the loop's `end` is what follows it.
    if (op !== OP.END && this.#closing !== undefined) { this.#closing.closes = false; this.#closing.counted = false; this.#closing = undefined }
    if (op === OP.BLOCK || op === OP.IF || op === OP.TRY_TABLE || op === OP.LOOP) {
      const loop = op === OP.LOOP
      const frame: Frame = { loop, at, counted: loop, closes: false, stepped: undefined, sets: undefined }
      if (loop) {
        for (const outer of this.#loops) outer.counted = false
        this.#loops.push(frame)
      }
      this.#open.push(frame)
    } else if (op === OP.END) {
      const frame = this.#open.pop()
      if (frame?.loop === true) {
        this.#loops.pop()
        if (!(frame.counted && frame.closes)) this.asking.push(frame.at)
      }
      if (frame === this.#closing) this.#closing = undefined
    } else if (op === OP.CALL || op === OP.CALL_INDIRECT) {
      for (const frame of this.#loops) frame.counted = false
    } else if (op === OP.BR || op === OP.BR_TABLE || op === OP.BR_IF) {
      for (const depth of targets ?? []) {
        const frame = this.#open[this.#open.length - 1 - depth]
        if (frame?.loop !== true) continue
        if (op === OP.BR_IF && depth === 0 && this.#countsOn(frame)) { frame.closes = true; this.#closing = frame } else frame.counted = false
      }
    } else if (op === OP.SET || op === OP.TEE) {
      this.#noteSet(value)
    }
    this.#op1 = this.#op2
    this.#value1 = this.#value2
    this.#op2 = this.#op3
    this.#value2 = this.#value3
    this.#op3 = op
    this.#value3 = value
  }

  /** A set of a local, and whether it steps it from its own value: one in a block of the loop may not happen in a round. */
  #noteSet (local: number): void {
    const innermost = this.#loops[this.#loops.length - 1]
    if (innermost === undefined) return
    const sets = innermost.sets ??= new Map()
    sets.set(local, (sets.get(local) ?? 0) + 1)
    const steps = this.#op3 === OP.I32_ADD && this.#op1 === OP.GET && this.#value1 === local && this.#op2 === OP.I32_CONST && this.#value2 !== 0
    if (steps && this.#open[this.#open.length - 1] === innermost) (innermost.stepped ??= new Set()).add(local)
  }

  /** Whether the condition just computed is a stepped local, or compares one with a local or a constant. */
  #countsOn ({ stepped, sets }: Frame): boolean {
    if (this.#op1 === 0 || stepped === undefined) return false
    const counts = (local: number): boolean => stepped.has(local) && sets?.get(local) === 1
    if (this.#op3 === OP.TEE) return counts(this.#value3)
    if (this.#op3 < FIRST_COMPARE || this.#op3 > LAST_COMPARE) return false
    const plain = (op: number): boolean => op === OP.GET || op === OP.TEE || op === OP.I32_CONST
    const counter = (op: number, value: number): boolean => (op === OP.GET || op === OP.TEE) && counts(value)
    return plain(this.#op1) && plain(this.#op2) && (counter(this.#op1, this.#value1) || counter(this.#op2, this.#value2))
  }

  /** The loops in the order they stand, which is not the order they end. */
  sorted (): number[] {
    return this.asking.sort((a, b) => a - b)
  }
}
