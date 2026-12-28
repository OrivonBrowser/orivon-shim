// `crypto.generatePrime`, `generatePrimeSync`, `checkPrime` and `checkPrimeSync`: Node's argument checks, options,
// results and errors over crypto-prime-math.ts, which does the arithmetic in BigInt. The callback forms run that
// arithmetic in slices of the page's event loop and call back from a task of their own, as a worker pool's job
// completes in Node.

import { invalidArgType, invalidOption } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { fromEventLoop } from '../uncaught.js'
import { isAnyArrayBuffer } from './brand-checks.js'
import { bigintOfBytes, bitLength, bytesOfBigint, defaultRounds, isPrime, searchPrime, type PrimeRequest } from './crypto-prime-math.js'

const BINARY_OR_BIGINT = 'of type bigint or an instance of ArrayBuffer, TypedArray, Buffer, or DataView'
const INT32_MAX = 2 ** 31 - 1
/** How long a callback form computes before it lets the page's event loop run. */
const SLICE_MS = 8

type Callback<T> = (error?: Error, value?: T) => void

/** `1234567` as `1_234_567`, signs kept: Node's way to write a number past 2^32 in an out-of-range message. */
function withSeparators (text: string): string {
  const start = text.startsWith('-') ? 1 : 0
  let end = text.length
  let separated = ''
  for (; end >= start + 4; end -= 3) separated = `_${text.slice(end - 3, end)}${separated}`
  return text.slice(0, end) + separated
}

/** The `Received ...` value of an out-of-range message: a bigint ends in `n`, and `-0` keeps its sign. */
function receivedAmount (value: number | bigint): string {
  if (typeof value === 'bigint') return `${value > 2n ** 32n || value < -(2n ** 32n) ? withSeparators(String(value)) : String(value)}n`
  if (Number.isInteger(value) && Math.abs(value) > 2 ** 32) return withSeparators(String(value))
  return Object.is(value, -0) ? '-0' : String(value)
}

function outOfRange (name: string, requirement: string, value: number | bigint): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${requirement}. Received ${receivedAmount(value)}`)
}

/** Node's `validateInt32(value, name, min)`: a number, an integer, from `min` to 2^31 - 1. */
function validateInt32 (value: unknown, name: string, min: number): number {
  if (typeof value !== 'number') {
    throw name.startsWith('options.') ? invalidOption(name.slice('options.'.length), 'of type number', value) : invalidArgType(name, 'of type number', value)
  }
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  if (value < min || value > INT32_MAX) throw outOfRange(name, `>= ${String(min)} && <= ${String(INT32_MAX)}`, value)
  return value
}

/** Node's `validateObject(value, 'options')`: not null, not an array, not a function. */
function validateOptions (value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidArgType('options', 'of type object', value)
  return value as Record<string, unknown>
}

function validateCallback (value: unknown): asserts value is (...args: never[]) => void {
  if (typeof value !== 'function') throw invalidArgType('callback', 'of type function', value)
}

/** The bytes a binary value holds, as one unsigned big-endian integer; `undefined` for a value that is not one. */
function binaryValue (value: unknown): bigint | undefined {
  if (isAnyArrayBuffer(value)) return bigintOfBytes(new Uint8Array(value as ArrayBuffer))
  if (ArrayBuffer.isView(value)) return bigintOfBytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
  return undefined
}

/** A bigint or binary value of an option as the unsigned integer it stands for (`add`, `rem`). */
function unsignedOption (value: unknown, name: string): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) throw outOfRange(`options.${name}`, '>= 0', value)
    return value
  }
  const number = binaryValue(value)
  if (number === undefined) throw invalidOption(name, BINARY_OR_BIGINT, value)
  return number
}

/** The options of a prime job, checked in Node's order and read as Node reads them (a property a prototype supplies counts). */
function primeJob (size: number, options: unknown): { readonly request: PrimeRequest, readonly bigint: boolean } {
  const { safe = false, bigint = false, add, rem } = validateOptions(options)
  if (typeof safe !== 'boolean') throw invalidOption('safe', 'of type boolean', safe)
  if (typeof bigint !== 'boolean') throw invalidOption('bigint', 'of type boolean', bigint)
  const addValue = add === undefined ? undefined : unsignedOption(add, 'add')
  const remValue = rem === undefined ? undefined : unsignedOption(rem, 'rem')
  // Node refuses an `add` wider than the prime and a `rem` that is not below `add`; without an `add` the `rem` is not read.
  if (addValue !== undefined) {
    if (bitLength(addValue) > size) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'invalid options.add')
    if (remValue !== undefined && addValue <= remValue) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'invalid options.rem')
  }
  return { request: { bits: size, safe, add: addValue, rem: addValue === undefined ? undefined : remValue }, bigint }
}

function primeResult (prime: bigint, bits: number, asBigint: boolean): bigint | ArrayBuffer {
  return asBigint ? prime : (bytesOfBigint(prime, Math.ceil(bits / 8)).buffer as ArrayBuffer)
}

function drain<T> (steps: Generator<void, T>): T {
  for (;;) {
    const step = steps.next()
    if (step.done === true) return step.value
  }
}

/** Runs `steps` a slice at a time, each from a task of its own, and reports the end the way Node's callback gets it. */
function runInSlices<T> (steps: Generator<void, T>, callback: Callback<T>): void {
  const slice = (): void => {
    const stop = performance.now() + SLICE_MS
    try {
      for (;;) {
        const step = steps.next()
        if (step.done === true) {
          fromEventLoop(() => { callback(undefined, step.value) })
          return
        }
        if (performance.now() >= stop) {
          setTimeout(slice, 0)
          return
        }
      }
    } catch (error) {
      fromEventLoop(() => { callback(error as Error) })
    }
  }
  setTimeout(slice, 0)
}

export function generatePrimeSync (size: number, options: unknown = {}): bigint | ArrayBuffer {
  validateInt32(size, 'size', 1)
  const job = primeJob(size, options)
  return primeResult(drain(searchPrime(job.request)), size, job.bigint)
}

export function generatePrime (size: number, options: unknown, callback?: Callback<bigint | ArrayBuffer>): void {
  validateInt32(size, 'size', 1)
  let settings = options
  let done = callback
  if (typeof settings === 'function') {
    done = settings as Callback<bigint | ArrayBuffer>
    settings = {}
  }
  validateCallback(done)
  const job = primeJob(size, settings)
  const report = done as Callback<bigint | ArrayBuffer>
  runInSlices(searchPrime(job.request), (error, prime) => {
    if (error !== undefined) report(error)
    else report(undefined, primeResult(prime as bigint, size, job.bigint))
  })
}

function candidateOf (candidate: unknown): bigint {
  if (typeof candidate === 'bigint') {
    if (candidate < 0n) throw outOfRange('candidate', '>= 0', candidate)
    return candidate
  }
  const value = binaryValue(candidate)
  if (value === undefined) throw invalidArgType('candidate', BINARY_OR_BIGINT, candidate)
  return value
}

/** The rounds of Miller-Rabin the options ask for, never fewer than the default for a candidate of `bits` bits, as OpenSSL 3 has it. */
function roundsOf (options: unknown, bits: number): number {
  const { checks = 0 } = validateOptions(options)
  const rounds = validateInt32(checks, 'options.checks', 0)
  return Math.max(rounds, defaultRounds(bits))
}

export function checkPrimeSync (candidate: unknown, options: unknown = {}): boolean {
  const value = candidateOf(candidate)
  return drain(isPrime(value, roundsOf(options, bitLength(value))))
}

export function checkPrime (candidate: unknown, options: unknown = {}, callback?: Callback<boolean>): void {
  const value = candidateOf(candidate)
  let settings = options
  let done = callback
  if (typeof settings === 'function') {
    done = settings as Callback<boolean>
    settings = {}
  }
  validateCallback(done)
  validateOptions(settings)
  const rounds = roundsOf(settings, bitLength(value))
  runInSlices(isPrime(value, rounds), done as Callback<boolean>)
}
