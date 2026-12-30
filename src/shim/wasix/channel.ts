// The block of shared memory between one thread of a program and the kernel. The thread writes a call and its arguments,
// rings the kernel by adding to a word it waits on with Atomics.waitAsync (or, where there is no waitAsync, with a
// message), and blocks in Atomics.wait; the kernel, which is asynchronous over orivon.*,
// reads the arguments, reads and writes the program's own (shared) memory, and stores the result. A second set of words
// tells a thread what waits for it: a signal, the end of its program, a library another thread opened.

import { type AnyCallName, CALL_NAMES, callNumber, signatureOf } from './abi.js'

const WORD = {
  /** ANSWERED or CALLING; the one word a thread in a call waits on. */
  STATE: 0,
  CALL: 1,
  RESULT: 2,
  /** Flag bits, set by the kernel, read by the thread after every call and every futex wait. */
  FLAGS: 3,
  /** Byte address of the futex the thread waits on in the program's memory, plus one; 0 when it waits on none. */
  FUTEX: 4,
  /** One bit for each pending signal, signal 1 the lowest of the 64. */
  SIGNALS_LOW: 5,
  SIGNALS_HIGH: 6,
  /** Bytes of DATA the last answer carries. */
  DATA_LENGTH: 7,
  /** Rises once for each call the thread writes: what the kernel waits on. */
  BELL: 8,
  /** Byte address of the word the program looks at while it computes, plus one; 0 when it looks at none. */
  PREEMPT: 9,
  /** Of the futex wait in FUTEX: the value waited on, the most it waits in ms (-1 for no end), when it began (s). */
  FUTEX_EXPECTED: 10,
  FUTEX_LIMIT: 11,
  FUTEX_SINCE: 12,
  /** Whether the thread answers as a vfork child, whose descriptors are not its program's. */
  LENT: 13,
  /** Whether the thread's Worker has begun to run it. */
  BEGUN: 14,
  /** Rises with each short wait on a futex (SHORT_WAIT_MS). */
  SHORT_WAITS: 15,
  /** How many lines the thread has said (`note` and `fault` messages), counted before each is posted: a call it makes after one is heard first. */
  SAID: 16
} as const
const ANSWERED = 0
const CALLING = 1
const POST = callNumber('$post')

export const Flag = {
  /** A signal is pending for this thread (takeSignals). */
  SIGNAL: 1,
  /** The program has ended or is being replaced: unwind, make no further call. */
  END: 2,
  /** Another thread opened or closed a library: bring this thread's instance level before going on. */
  LINK: 4
} as const

/** The waits a system's clock may end late, by a step of up to 16 ms: those for less than two of them. */
export const SHORT_WAIT_MS = 32

const ARGUMENTS_AT = 128
const MAX_ARGUMENTS = 16
const DATA_AT = ARGUMENTS_AT + MAX_ARGUMENTS * 8
/** The most bytes one answer carries beside the program's memory; a private call that needs more asks again from an offset. */
export const DATA_BYTES = 1 << 16
const CHANNEL_BYTES = DATA_AT + DATA_BYTES

interface WaitsAsync {
  waitAsync (words: Int32Array, index: number, value: number): { readonly async: true, readonly value: Promise<unknown> } | { readonly async: false }
}

export function canWaitAsync (): boolean {
  return typeof (Atomics as unknown as Partial<WaitsAsync>).waitAsync === 'function'
}

/**
 * How long one side looks for the other's next word before it sleeps, in ms. Falling asleep and being woken take some 5 us each
 * way, as long as most calls take to answer; a side that finds nothing sleeps, so what waits long takes no processor time.
 */
const LOOK_MS = 0.02
/** Looks between two at the clock, which takes longer than they do, and the most turns: a browser may be told to let its clock stand still. */
const LOOKS = 50
const MOST_TURNS = 1000

/** Whether the word is another than `value` within a moment. */
function changesSoon (words: Int32Array, index: number, value: number): boolean {
  const until = performance.now() + LOOK_MS
  for (let turn = 0; turn < MOST_TURNS; turn++) {
    for (let look = 0; look < LOOKS; look++) if (Atomics.load(words, index) !== value) return true
    if (performance.now() >= until) return false
  }
  return false
}

/** Whether looking pays: what did not come soon the last times is looked for now and then only. */
export class Looks {
  static readonly #MOST = 4
  /** One look in so many where they do not pay, to see whether they do again. */
  static readonly #RARELY = 16
  #worth = Looks.#MOST
  #skipped = 0

  for (words: Int32Array, index: number, value: number): boolean {
    if (this.#worth === 0 && ++this.#skipped < Looks.#RARELY) return false
    this.#skipped = 0
    const came = changesSoon(words, index, value)
    this.#worth = came ? Math.min(Looks.#MOST, this.#worth + 2) : Math.max(0, this.#worth - 1)
    return came
  }
}

export function createChannel (): SharedArrayBuffer {
  return new SharedArrayBuffer(CHANNEL_BYTES)
}

/** Counts one more line the thread of `channel` is about to say. */
export function says (channel: SharedArrayBuffer): void { Atomics.add(new Int32Array(channel), WORD.SAID, 1) }

class Ends {
  protected readonly words: Int32Array
  protected readonly data: Uint8Array
  protected readonly i32: Int32Array
  protected readonly i64: BigInt64Array

  constructor (buffer: SharedArrayBuffer) {
    this.words = new Int32Array(buffer, 0, ARGUMENTS_AT / 4)
    this.i32 = new Int32Array(buffer, ARGUMENTS_AT, MAX_ARGUMENTS * 2)
    this.i64 = new BigInt64Array(buffer, ARGUMENTS_AT, MAX_ARGUMENTS)
    this.data = new Uint8Array(buffer, DATA_AT, DATA_BYTES)
  }
}

/** The thread's end. */
export class GuestChannel extends Ends {
  readonly #ring: () => void
  /** One for each call by its number: whether its answer comes soon. */
  readonly #looks: Array<Looks | undefined> = []
  /** The last call was a post, which may not be done yet. */
  #posted = false
  /** Hears when the thread blocks for an answer (true) and runs again (false): the time it is blocked is no processor time. */
  blocked: ((blocked: boolean) => void) | undefined

  /** `ring` posts the message that tells a kernel with no `waitAsync` that a call is written. */
  constructor (buffer: SharedArrayBuffer, ring: () => void) {
    super(buffer)
    this.#ring = ring
    Atomics.store(this.words, WORD.BEGUN, 1)
  }

  get flags (): number {
    return Atomics.load(this.words, WORD.FLAGS)
  }

  get lent (): boolean { return Atomics.load(this.words, WORD.LENT) !== 0 }

  /** Makes a call and blocks until the kernel answers. The caller then attends to `flags`. */
  call (name: AnyCallName, args: ReadonlyArray<number | bigint>): number {
    const { words } = this
    this.settle()
    for (let index = 0; index < args.length; index++) {
      const value = args[index] as number | bigint
      if (typeof value === 'bigint') this.i64[index] = value
      else this.i32[index * 2] = value
    }
    const number = words[WORD.CALL] = callNumber(name)
    words[WORD.DATA_LENGTH] = 0
    Atomics.store(words, WORD.STATE, CALLING)
    this.#rings()
    this.#wait(number)
    return words[WORD.RESULT] as number
  }

  /** As `call`, with bytes for the kernel, DATA_BYTES at the most: their number is the call's first argument. */
  tell (name: AnyCallName, bytes: Uint8Array, ...args: number[]): number {
    this.settle()
    this.data.set(bytes)
    return this.call(name, [bytes.length, ...args])
  }

  /**
   * Leaves `length` bytes for the file in `place`, which `fill` writes, and goes on at once. `write` is the number of the write among
   * all there are, and `counted` is told once the kernel finds it: from then on it is done, for whoever asks the kernel anything.
   */
  post (place: number, length: number, write: number, fill: (into: Uint8Array) => void, counted: () => void): void {
    const { words, i32 } = this
    this.settle()
    fill(this.data.subarray(0, length))
    i32[0] = place
    i32[2] = length
    i32[4] = write
    words[WORD.CALL] = POST
    words[WORD.DATA_LENGTH] = 0
    this.#posted = true
    Atomics.store(words, WORD.STATE, CALLING)
    counted()
    this.#rings()
  }

  /** Waits until the last post is done: its bytes lie where the next call's go, and it takes of the room that one asks for. */
  settle (): void {
    if (!this.#posted) return
    this.#posted = false
    this.#wait(POST)
  }

  #rings (): void {
    Atomics.add(this.words, WORD.BELL, 1)
    Atomics.notify(this.words, WORD.BELL)
    this.#ring()
  }

  /** Blocks until the call by that number is answered. */
  #wait (number: number): void {
    const { words } = this
    // END is looked at after CALLING is stored, and the kernel looks for CALLING after it raises END: one of the two
    // sees the other, so a thread ending as it calls is never left waiting.
    if (Atomics.load(words, WORD.STATE) === CALLING && (Atomics.load(words, WORD.FLAGS) & Flag.END) === 0) {
      this.blocked?.(true)
      ;(this.#looks[number] ??= new Looks()).for(words, WORD.STATE, CALLING)
      while (Atomics.load(words, WORD.STATE) === CALLING && (Atomics.load(words, WORD.FLAGS) & Flag.END) === 0) {
        Atomics.wait(words, WORD.STATE, CALLING)
      }
      this.blocked?.(false)
    }
  }

  /** Whether the last answer carried bytes. */
  get answeredWithData (): boolean { return this.words[WORD.DATA_LENGTH] !== 0 }

  /** A copy of the bytes the last answer carried. */
  answerData (): Uint8Array {
    return this.data.slice(0, this.words[WORD.DATA_LENGTH])
  }

  /** Takes every pending signal, lowest number first, and clears the flag. */
  takeSignals (): number[] {
    Atomics.and(this.words, WORD.FLAGS, ~Flag.SIGNAL)
    const taken: number[] = []
    for (const [word, base] of [[WORD.SIGNALS_LOW, 1], [WORD.SIGNALS_HIGH, 33]] as const) {
      const bits = Atomics.exchange(this.words, word, 0)
      for (let bit = 0; bit < 32; bit++) if ((bits & (1 << bit)) !== 0) taken.push(base + bit)
    }
    return taken
  }

  clearFlag (flag: number): void {
    Atomics.and(this.words, WORD.FLAGS, ~flag)
  }

  /** Says where this thread looks while it computes, so the kernel can set it with a signal. */
  preemptAt (address: number): void {
    Atomics.store(this.words, WORD.PREEMPT, address + 1)
  }

  /** Puts back signals taken and not handled: the next point takes them. */
  giveBack (signals: readonly number[]): void {
    for (const signal of signals) Atomics.or(this.words, signal <= 32 ? WORD.SIGNALS_LOW : WORD.SIGNALS_HIGH, 1 << ((signal - 1) % 32))
    Atomics.or(this.words, WORD.FLAGS, Flag.SIGNAL)
  }

  /** Says which futex the thread is about to wait on, so the kernel can wake it for a flag; `undefined` once it is awake. */
  waitingOn (address: number | undefined, expected = 0, limit = Infinity): void {
    if (address !== undefined) {
      if (limit < SHORT_WAIT_MS) this.words[WORD.SHORT_WAITS] = (this.words[WORD.SHORT_WAITS] as number + 1) | 0
      // Only what a report of a stalled program reads (kernel/stall/report.ts).
      this.words[WORD.FUTEX_EXPECTED] = expected
      this.words[WORD.FUTEX_LIMIT] = Number.isFinite(limit) ? Math.min(Math.ceil(limit), 0x7fffffff) : -1
      this.words[WORD.FUTEX_SINCE] = Math.floor(Date.now() / 1000)
    }
    Atomics.store(this.words, WORD.FUTEX, address === undefined ? 0 : address + 1)
  }
}

export interface PendingCall {
  readonly name: AnyCallName
  readonly args: ReadonlyArray<number | bigint>
}

/** A write its thread went on from. */
export interface PostedWrite {
  readonly place: number
  readonly write: number
  /** Good until it is answered. */
  readonly data: Uint8Array
}

/** The kernel's end. */
export class KernelChannel extends Ends {
  readonly #looks = new Looks()
  #begun = false
  /** Hears that a call was answered: the thread may write its next one. */
  answered: (() => void) | undefined

  /** A copy of the bytes that came with the call the thread waits in. */
  told (length: number): Uint8Array { return this.data.slice(0, length) }

  /** The write the thread has posted and nobody has begun. */
  posted (): PostedWrite | undefined {
    const { words, i32 } = this
    if (this.#begun || Atomics.load(words, WORD.STATE) !== CALLING || words[WORD.CALL] !== POST) return undefined
    return { place: i32[0] as number, write: i32[4] as number, data: this.data.subarray(0, i32[2]) }
  }

  /** The call the thread waits in, or undefined: it computes, or posted a write. */
  read (): PendingCall | undefined {
    if (Atomics.load(this.words, WORD.STATE) !== CALLING || this.words[WORD.CALL] === POST) return undefined
    const name = CALL_NAMES[this.words[WORD.CALL] as number] as AnyCallName
    const types = signatureOf(name)
    const args: Array<number | bigint> = []
    for (let index = 0; index < types.length; index++) args.push(types[index] === 'I' ? this.i64[index] as bigint : this.i32[index * 2] as number)
    return { name, args }
  }

  /** The posted write, once: to do it may come back here, where it ends a program. */
  takePosted (): PostedWrite | undefined {
    const write = this.posted()
    this.#begun ||= write !== undefined
    return write
  }

  /** The call the thread waits in, once: a ring may come behind the call after the one it was for, where a post was done with another's. */
  take (): PendingCall | undefined {
    const pending = this.#begun ? undefined : this.read()
    this.#begun ||= pending !== undefined
    return pending
  }

  /** Rises once for each call the thread writes. */
  /** How many lines the thread has said, whether or not their messages have come. */
  get said (): number { return Atomics.load(this.words, WORD.SAID) }

  get bell (): number {
    return Atomics.load(this.words, WORD.BELL)
  }

  /** Whether the thread runs: its Worker had to load, and to be given a processor. */
  get running (): boolean { return Atomics.load(this.words, WORD.BEGUN) !== 0 }

  /** Whether its call is begun and not answered. */
  get begun (): boolean { return this.#begun }

  /** Whether the thread writes its next call within a moment of the last answer; `free` says whether there is that moment. */
  ringsSoon (seen: number, free: () => boolean): boolean {
    return this.bell !== seen || (free() && this.#looks.for(this.words, WORD.BELL, seen))
  }

  /** Settles when the bell is no longer `seen`; undefined when it is already not. Only where `canWaitAsync` is true. */
  nextBell (seen: number): Promise<unknown> | undefined {
    const waited = (Atomics as unknown as WaitsAsync).waitAsync(this.words, WORD.BELL, seen)
    return waited.async ? waited.value : undefined
  }

  /** Ends the wait on the bell: what the end of a thread does, so that no wait is left behind. */
  stopListening (): void {
    Atomics.add(this.words, WORD.BELL, 1)
    Atomics.notify(this.words, WORD.BELL)
  }

  answer (result: number, data?: Uint8Array): void {
    if (data !== undefined) {
      if (data.length > DATA_BYTES) throw new RangeError('an answer carries at most DATA_BYTES')
      this.data.set(data)
      this.words[WORD.DATA_LENGTH] = data.length
    }
    this.words[WORD.RESULT] = result
    this.#begun = false
    Atomics.store(this.words, WORD.STATE, ANSWERED)
    Atomics.notify(this.words, WORD.STATE)
    this.answered?.()
  }

  /** Bytes the answer to come carries, where it has none of its own: DATA_BYTES at the most. */
  carry (data: Uint8Array): void {
    this.data.set(data)
    this.words[WORD.DATA_LENGTH] = data.length
  }

  addSignal (signal: number): void {
    Atomics.or(this.words, signal <= 32 ? WORD.SIGNALS_LOW : WORD.SIGNALS_HIGH, 1 << ((signal - 1) % 32))
    this.raiseFlag(Flag.SIGNAL)
  }

  /** Whether the thread has yet to take `signal`. */
  isPending (signal: number): boolean {
    const word = signal <= 32 ? WORD.SIGNALS_LOW : WORD.SIGNALS_HIGH
    return (Atomics.load(this.words, word) & (1 << ((signal - 1) % 32))) !== 0
  }

  /** The signals the thread has not taken, lowest number first. */
  untakenSignals (): number[] {
    return Array.from({ length: 64 }, (_, index) => index + 1).filter((signal) => this.isPending(signal))
  }

  /** Takes back a signal the thread has not taken; false when it has. */
  withdrawSignal (signal: number): boolean {
    const word = signal <= 32 ? WORD.SIGNALS_LOW : WORD.SIGNALS_HIGH
    const mask = 1 << ((signal - 1) % 32)
    return (Atomics.and(this.words, word, ~mask) & mask) !== 0
  }

  /** Told before the call that lends the thread, or gives it back, is answered. */
  lend (lent: boolean): void { Atomics.store(this.words, WORD.LENT, lent ? 1 : 0) }

  raiseFlag (flag: number): void {
    Atomics.or(this.words, WORD.FLAGS, flag)
  }

  /** For SIGNAL the signals themselves count: a thread may have taken them between their marking and the flag. */
  hasFlag (flag: number): boolean {
    if ((Atomics.load(this.words, WORD.FLAGS) & flag) === 0) return false
    return flag !== Flag.SIGNAL || (Atomics.load(this.words, WORD.SIGNALS_LOW) | Atomics.load(this.words, WORD.SIGNALS_HIGH)) !== 0
  }

  /** Where the thread looks while it computes, as a byte address in the program's memory. */
  get preemptWord (): number | undefined {
    const word = Atomics.load(this.words, WORD.PREEMPT) >>> 0
    return word === 0 ? undefined : word - 1
  }

  get shortWaits (): number { return this.words[WORD.SHORT_WAITS] as number }

  get futexWait (): { readonly expected: number, readonly limit: number, readonly since: number } {
    return { expected: this.words[WORD.FUTEX_EXPECTED] as number, limit: this.words[WORD.FUTEX_LIMIT] as number, since: this.words[WORD.FUTEX_SINCE] as number }
  }

  /** The futex the thread waits on, as a byte address in the program's memory. */
  get futex (): number | undefined {
    const word = Atomics.load(this.words, WORD.FUTEX) >>> 0
    return word === 0 ? undefined : word - 1
  }
}
