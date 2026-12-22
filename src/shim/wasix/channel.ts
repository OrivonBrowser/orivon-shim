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
  /** One bit for each pending signal, 1 to 63. */
  SIGNALS_LOW: 5,
  SIGNALS_HIGH: 6,
  /** Bytes of DATA the last answer carries. */
  DATA_LENGTH: 7,
  /** Rises once for each call the thread writes: what the kernel waits on. */
  BELL: 8
} as const
const ANSWERED = 0
const CALLING = 1

export const Flag = {
  /** A signal is pending for this thread (takeSignals). */
  SIGNAL: 1,
  /** The program has ended or is being replaced: unwind, make no further call. */
  END: 2,
  /** Another thread opened or closed a library: bring this thread's instance level before going on. */
  LINK: 4
} as const

const ARGUMENTS_AT = 64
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

export function createChannel (): SharedArrayBuffer {
  return new SharedArrayBuffer(CHANNEL_BYTES)
}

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

  /** `ring` posts the message that tells a kernel with no `waitAsync` that a call is written. */
  constructor (buffer: SharedArrayBuffer, ring: () => void) {
    super(buffer)
    this.#ring = ring
  }

  get flags (): number {
    return Atomics.load(this.words, WORD.FLAGS)
  }

  /** Makes a call and blocks until the kernel answers. The caller then attends to `flags`. */
  call (name: AnyCallName, args: ReadonlyArray<number | bigint>): number {
    const { words } = this
    args.forEach((value, index) => {
      if (typeof value === 'bigint') this.i64[index] = value
      else this.i32[index * 2] = value
    })
    words[WORD.CALL] = callNumber(name)
    words[WORD.DATA_LENGTH] = 0
    Atomics.store(words, WORD.STATE, CALLING)
    Atomics.add(words, WORD.BELL, 1)
    Atomics.notify(words, WORD.BELL)
    this.#ring()
    // END is looked at after CALLING is stored, and the kernel looks for CALLING after it raises END: one of the two
    // sees the other, so a thread ending as it calls is never left waiting.
    while (Atomics.load(words, WORD.STATE) === CALLING && (Atomics.load(words, WORD.FLAGS) & Flag.END) === 0) {
      Atomics.wait(words, WORD.STATE, CALLING)
    }
    return words[WORD.RESULT] as number
  }

  /** A copy of the bytes the last answer carried. */
  answerData (): Uint8Array {
    return this.data.slice(0, this.words[WORD.DATA_LENGTH])
  }

  /** Takes every pending signal, lowest number first, and clears the flag. */
  takeSignals (): number[] {
    Atomics.and(this.words, WORD.FLAGS, ~Flag.SIGNAL)
    const taken: number[] = []
    for (const [word, base] of [[WORD.SIGNALS_LOW, 0], [WORD.SIGNALS_HIGH, 32]] as const) {
      const bits = Atomics.exchange(this.words, word, 0)
      for (let bit = 0; bit < 32; bit++) if ((bits & (1 << bit)) !== 0) taken.push(base + bit)
    }
    return taken
  }

  clearFlag (flag: number): void {
    Atomics.and(this.words, WORD.FLAGS, ~flag)
  }

  /** Says which futex the thread is about to wait on, so the kernel can wake it for a flag; `undefined` once it is awake. */
  waitingOn (address: number | undefined): void {
    Atomics.store(this.words, WORD.FUTEX, address === undefined ? 0 : address + 1)
  }
}

export interface PendingCall {
  readonly name: AnyCallName
  readonly args: ReadonlyArray<number | bigint>
}

/** The kernel's end. */
export class KernelChannel extends Ends {
  /** The call the thread has written, or undefined for a ring that has already been answered. */
  read (): PendingCall | undefined {
    if (Atomics.load(this.words, WORD.STATE) !== CALLING) return undefined
    const name = CALL_NAMES[this.words[WORD.CALL] as number] as AnyCallName
    return {
      name,
      args: Array.from(signatureOf(name), (type, index) => type === 'I' ? this.i64[index] as bigint : this.i32[index * 2] as number)
    }
  }

  /** Rises once for each call the thread writes. */
  get bell (): number {
    return Atomics.load(this.words, WORD.BELL)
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
    Atomics.store(this.words, WORD.STATE, ANSWERED)
    Atomics.notify(this.words, WORD.STATE)
  }

  addSignal (signal: number): void {
    Atomics.or(this.words, signal < 32 ? WORD.SIGNALS_LOW : WORD.SIGNALS_HIGH, 1 << (signal % 32))
    this.raiseFlag(Flag.SIGNAL)
  }

  /** Whether the thread has yet to take `signal`. */
  isPending (signal: number): boolean {
    const word = signal < 32 ? WORD.SIGNALS_LOW : WORD.SIGNALS_HIGH
    return (Atomics.load(this.words, word) & (1 << (signal % 32))) !== 0
  }

  /** The signals the thread has not taken, lowest number first. */
  untakenSignals (): number[] {
    return Array.from({ length: 64 }, (_, signal) => signal).filter((signal) => this.isPending(signal))
  }

  raiseFlag (flag: number): void {
    Atomics.or(this.words, WORD.FLAGS, flag)
  }

  hasFlag (flag: number): boolean {
    return (Atomics.load(this.words, WORD.FLAGS) & flag) !== 0
  }

  /** The futex the thread waits on, as a byte address in the program's memory. */
  get futex (): number | undefined {
    const word = Atomics.load(this.words, WORD.FUTEX) >>> 0
    return word === 0 ? undefined : word - 1
  }
}
