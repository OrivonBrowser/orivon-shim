// `orivon_32v1.intl(op, handle, in, inLength, out, outLength) -> i32`: the Intl of the engine this Worker runs in, for a
// program that brings a JavaScript engine without one. A page has the same Intl, so a program learns nothing new by it.
// Answered in the thread that asks, like a clock: no operation waits, so none takes a signal.
//
// Text is UTF-16 both ways, its lengths in units of 16 bits. An answer is 0 or more, or minus an errno. An operation that
// answers a text writes it to `out` when it fits and answers its length either way; the program asks for one that did not
// fit with ANSWER. When Intl throws the answer is -EINVAL, and ANSWER then gives `["RangeError","its words"]`.
//
// What can be reached is `SERVICES` and `TEXTS` (intl-services.ts), by number. Nothing is ever looked up by a name the
// program gives: its text is only a locale, an option or a value.

import { E } from '../../errno.js'
import { direct } from '../direct.js'
import type { Guest, LocalFamily } from '../types.js'
import { Kind, offsetAt, offsetOfLocal, SERVICES, TEXTS } from './intl-services.js'

/** The operations with a number of their own; the ones that answer a text follow, from FIRST_TEXT, in `TEXTS`. */
export const Op = { ANSWER: 0, CLOSE: 1, COMPARE: 2, SUPPORTED: 3, OPEN: 4, SEGMENT: 5, OFFSET: 6, LOCAL_OFFSET: 7, FIRST_TEXT: 16 } as const

/** An object the program holds: the number of its service, and the function COMPARE calls, set for a Collator. */
interface Held { readonly kind: number, readonly object: object, readonly compare: ((a: string, b: string) => number) | undefined }

/** Added to an offset in seconds, which is at most a day either way, so that what is below zero stays an errno. */
const OFFSET_BASE = 100_000

/** How many units `String.fromCharCode` is given at once. */
const PIECE = 4096

/** A text the program placed outside its memory, or where no text can be. */
class BadPointer extends Error {}

/** The words of the shared memory, brought up to date when a pointer lies past what this thread knew of it. */
class Words {
  readonly #guest: Guest
  #words: Uint16Array
  readonly #short: number[] = []

  constructor (guest: Guest) {
    this.#guest = guest
    this.#words = new Uint16Array(guest.run.memory.buffer)
  }

  /** The index of the first of `length` units at `ptr`. */
  #at (ptr: number, length: number): number {
    const at = ptr >>> 0
    const units = length >>> 0
    if ((at & 1) !== 0) throw new BadPointer()
    if (at / 2 + units > this.#words.length) {
      try {
        // Its length is taken as a number of 32 bits, which twice the units may pass.
        if (units > 0x7fffffff) throw new RangeError()
        this.#guest.memory.bytes(at, units * 2)
      } catch {
        throw new BadPointer()
      }
      this.#words = new Uint16Array(this.#guest.run.memory.buffer)
    }
    return at / 2
  }

  /** Never through a TextDecoder: it would turn half of a surrogate pair, which a JavaScript string may hold, into U+FFFD. */
  read (ptr: number, length: number): string {
    const at = this.#at(ptr, length)
    if (length <= 64) {
      // An array of its own is read faster than a view made for the purpose. A sort reads two texts for each comparison.
      const units = this.#short
      units.length = length
      for (let index = 0; index < length; index++) units[index] = this.#words[at + index] as number
      return String.fromCharCode.apply(null, units)
    }
    let text = ''
    for (let from = 0; from < length; from += PIECE) {
      text += String.fromCharCode.apply(null, this.#words.subarray(at + from, at + Math.min(from + PIECE, length)) as unknown as number[])
    }
    return text
  }

  write (ptr: number, text: string): void {
    const at = this.#at(ptr, text.length)
    for (let index = 0; index < text.length; index++) this.#words[at + index] = text.charCodeAt(index)
  }
}

export const intlFunctions: LocalFamily = (guest) => {
  const words = new Words(guest)
  /** By handle, which starts at 1; a closed one is used again. They go with the thread. */
  const held: Array<Held | undefined> = [undefined]
  const free: number[] = []
  let answer = ''

  const give = (text: string, out: number, capacity: number): number => {
    if (text.length <= capacity) words.write(out, text)
    else answer = text
    return text.length
  }

  const hold = (kind: number, object: object): number => {
    const handle = free.pop() ?? held.length
    held[handle] = { kind, object, compare: object instanceof Intl.Collator ? object.compare : undefined }
    return handle
  }

  const run = (op: number, handle: number, at: number, length: number, out: number, capacity: number): number => {
    if (op === Op.COMPARE) {
      const compare = held[handle]?.compare
      // Less, equal and greater are 0, 1 and 2, since what is below zero is an errno.
      return compare === undefined ? -E.BADF : Math.sign(compare(words.read(at, length), words.read(out, capacity))) + 1
    }
    if (op === Op.ANSWER) return give(answer, out, capacity)
    if (op === Op.CLOSE) {
      if (held[handle] === undefined) return -E.BADF
      held[handle] = undefined
      free.push(handle)
      return 0
    }
    if (op === Op.OPEN || op === Op.SUPPORTED) {
      const service = SERVICES[handle]
      if (service === undefined) return -E.NOSYS
      const { locales, options } = JSON.parse(words.read(at, length)) as { locales?: Record<string, string>, options?: object }
      const list = locales === undefined ? [] : Object.values(locales)
      if (op === Op.SUPPORTED) return give(JSON.stringify(service.supported(list, options ?? {})), out, capacity)
      return hold(handle, service.open(list, options ?? {}))
    }
    if (op === Op.SEGMENT) {
      const segmenter = held[handle]
      return segmenter?.kind === Kind.SEGMENTER ? hold(Kind.SEGMENTS, (segmenter.object as Intl.Segmenter).segment(words.read(at, length))) : -E.BADF
    }
    // A time in seconds, its high and its low half in `handle` and `in`: a getter of a Date asks at each call.
    if (op === Op.OFFSET) return offsetAt(handle * 2 ** 32 + (at >>> 0)) + OFFSET_BASE
    if (op === Op.LOCAL_OFFSET) return offsetOfLocal(handle * 2 ** 32 + (at >>> 0)) + OFFSET_BASE
    const text = TEXTS[op - Op.FIRST_TEXT]
    if (text === undefined) return -E.NOSYS
    if (text.of === undefined) return give(text.answer(words.read(at, length), handle), out, capacity)
    const found = held[handle]
    if (found === undefined || !text.of.includes(found.kind)) return -E.BADF
    return give(text.answer(words.read(at, length), found.object as never), out, capacity)
  }

  const intl = (op: number, handle: number, at: number, length: number, out: number, capacity: number): number => {
    try {
      return run(op, handle, at, length >>> 0, out, capacity >>> 0)
    } catch (error) {
      if (error instanceof BadPointer) return -E.FAULT
      const { name, message } = error as Error
      if (message === 'Maximum call stack size exceeded') return guest.abort(error)
      answer = JSON.stringify([name, message])
      return -E.INVAL
    }
  }
  // It takes no signal, so no stack is ever unwound through it, and it answers its own errors.
  direct.add(intl)
  return { intl }
}
