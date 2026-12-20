// `perf_hooks.createHistogram` and the histogram classes behind `monitorEventLoopDelay`: Node 24.11.1's
// `lib/internal/histogram.js` (the classes, their argument checks and their errors) over a JavaScript port of the
// bucket arithmetic of HdrHistogram_c, the library Node's own native histogram is. The arithmetic follows the library's
// published algorithm: a value goes in the bucket whose width keeps `figures` significant digits, `min`, `max`, the
// percentiles and the mean read the lowest, highest and middle value of the bucket a value fell in, and `percentiles`
// walks the library's percentile iterator. Counts live in a `Float64Array`, so a count stays exact to 2^53, and every
// value a histogram reports is computed as a BigInt where it can pass 2^53, so a `BigInt` histogram as wide as
// Node's (int64) answers exactly too. Node's own histogram is the oracle of tests/perf-histogram.test.ts.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { outOfRangeError, receivedText } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

const MAX_SAFE = Number.MAX_SAFE_INTEGER
const MAX_SAFE_BIG = BigInt(MAX_SAFE)
const INT64_MAX = (1n << 63n) - 1n
const TWO_32 = 4294967296
/** 2^0 to 2^63 as numbers: dividing by one is an exact shift for any value below 2^53. */
const POWERS_OF_TWO = Float64Array.from({ length: 64 }, (_, shift) => 2 ** shift)
/** `sub_bucket_half_count_magnitude` for 1 to 5 significant figures: ceil(log2(2 * 10^figures)) - 1. */
const HALF_MAGNITUDE_OF_FIGURES = [0, 4, 7, 10, 14, 17] as const

type Value = number | bigint

// ---- Node's own errors and validators, worded as Node words them ----

function invalidType (name: string, expected: string, value: unknown): TypeError & { code: string } {
  const kind = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kind} must be ${expected}. ${receivedText(value)}`)
}

function invalidThis (type: string): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_THIS', `Value of "this" must be of type ${type}`)
}

/** `ERR_ILLEGAL_CONSTRUCTOR`: the classes here are made by `createHistogram` and `monitorEventLoopDelay` alone. */
export function illegalConstructor (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor')
}

export function validateInteger (value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = MAX_SAFE): asserts value is number {
  if (typeof value !== 'number') throw invalidType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(name, `>= ${min} && <= ${max}`, value)
}

export function validateObject (value: unknown, name: string): asserts value is object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidType(name, 'of type object', value)
}

// ---- the bucket arithmetic ----

/** The position of the highest set bit of a positive BigInt: floor(log2). */
function bitLength (value: bigint): number {
  return value.toString(2).length
}

/** A value of the histogram as a number when it is exact as one, else the BigInt. */
function narrowed (value: bigint): Value {
  return value <= MAX_SAFE_BIG ? Number(value) : value
}

/**
 * The counts of one histogram and the arithmetic that places a value in them: `hdr_histogram` of HdrHistogram_c. A
 * value is `unitMagnitude` bits of resolution below `subBucketCount` sub-buckets; each bucket above the first covers
 * twice the range of the one below at half the resolution, so `figures` significant figures hold at every magnitude.
 */
export class Hdr {
  readonly unitMagnitude: number
  readonly halfMagnitude: number
  readonly subBucketCount: number
  readonly subBucketHalfCount: number
  readonly countsLength: number
  readonly counts: Float64Array
  /** The largest value the histogram was asked to track: a value above it is not counted, though its bucket may exist. */
  readonly highest: bigint
  /** `total_count` of the library: what was placed in `counts`, not what the histogram was asked to record. */
  totalCount = 0
  /** The smallest non-zero value placed, as given; `INT64_MAX` while none was. */
  minValue: Value = INT64_MAX
  /** The largest value placed, as given. */
  maxValue: Value = 0

  /** `hdr_init`: refuses a combination the library cannot lay out, where Node's own process aborts. */
  constructor (lowest: Value, highest: Value, figures: number) {
    const low = BigInt(lowest)
    const high = BigInt(highest)
    if (low < 1n || high > INT64_MAX || low * 2n > high || figures < 1 || figures > 5) throw this.unrepresentable()
    this.highest = high
    // The library reads the magnitude off a floating-point logarithm, so a lowest just below a power of two rounds up to it.
    this.unitMagnitude = Math.floor(Math.log(Number(low)) / Math.log(2))
    this.halfMagnitude = HALF_MAGNITUDE_OF_FIGURES[figures] as number
    if (this.unitMagnitude + this.halfMagnitude > 61) throw this.unrepresentable()
    this.subBucketCount = 2 ** (this.halfMagnitude + 1)
    this.subBucketHalfCount = this.subBucketCount / 2
    let smallestUntrackable = BigInt(this.subBucketCount) << BigInt(this.unitMagnitude)
    let buckets = 1
    while (smallestUntrackable <= high) {
      if (smallestUntrackable > INT64_MAX / 2n) { buckets += 1; break }
      smallestUntrackable <<= 1n
      buckets += 1
    }
    this.countsLength = (buckets + 1) * this.subBucketHalfCount
    this.counts = new Float64Array(this.countsLength)
  }

  private unrepresentable (): RangeError & { code: string } {
    return codedError(RangeError, 'ERR_OUT_OF_RANGE', 'The histogram options leave no room to count values up to options.highest at options.figures significant figures')
  }

  /** `get_bucket_index`: the bucket a non-negative value falls in. */
  private bucketOf (value: Value): number {
    let highestBit: number
    if (typeof value === 'bigint' && value > MAX_SAFE_BIG) {
      highestBit = bitLength(value) - 1
    } else {
      const wide = Number(value)
      const high = Math.floor(wide / TWO_32)
      highestBit = high !== 0 ? 63 - Math.clz32(high) : 31 - Math.clz32(wide >>> 0)
    }
    const bucket = highestBit - this.unitMagnitude - this.halfMagnitude
    return bucket > 0 ? bucket : 0
  }

  /** `get_sub_bucket_index`: the value in the units of its bucket. */
  private subBucketOf (value: Value, bucket: number): number {
    const shift = bucket + this.unitMagnitude
    if (typeof value === 'bigint' && value > MAX_SAFE_BIG) return Number(value >> BigInt(shift))
    return Math.floor(Number(value) / (POWERS_OF_TWO[shift] as number))
  }

  /** `counts_index_for`: where a value is counted; outside `0..countsLength` the histogram cannot hold it. */
  indexOf (value: Value): number {
    const bucket = this.bucketOf(value)
    return ((bucket + 1) << this.halfMagnitude) + (this.subBucketOf(value, bucket) - this.subBucketHalfCount)
  }

  /** `hdr_record_values`: counts a value `times` times; false when it is negative, above `highest` or beyond what was laid out. */
  record (value: Value, times = 1): boolean {
    if (value < 0 || value > this.highest) return false
    const index = this.indexOf(value)
    if (index < 0 || index >= this.countsLength) return false
    this.counts[index] = (this.counts[index] as number) + times
    this.totalCount += times
    if (value > 0 && value < this.minValue) this.minValue = value
    if (value > this.maxValue) this.maxValue = value
    return true
  }

  reset (): void {
    this.counts.fill(0)
    this.totalCount = 0
    this.minValue = INT64_MAX
    this.maxValue = 0
  }

  /** `hdr_add`: counts each bucket of `from` as its lowest value, `times` as often as it was counted; what does not fit is dropped. */
  add (from: Hdr): void {
    const source = from === this ? from.counts.slice() : from.counts
    for (let index = 0; index < source.length; index++) {
      const count = source[index] as number
      if (count !== 0) this.record(narrowed(from.lowestAt(index)), count)
    }
  }

  // The values of the bucket at a counts index, as BigInts: the range one bucket covers is a power of two.

  private shiftAt (index: number): number {
    const bucket = (index >> this.halfMagnitude) - 1
    return (bucket > 0 ? bucket : 0) + this.unitMagnitude
  }

  /** `hdr_value_at_index`: the lowest value that counts at `index`. */
  lowestAt (index: number): bigint {
    let bucket = (index >> this.halfMagnitude) - 1
    let sub = (index & (this.subBucketHalfCount - 1)) + this.subBucketHalfCount
    if (bucket < 0) {
      sub -= this.subBucketHalfCount
      bucket = 0
    }
    return BigInt(sub) << BigInt(bucket + this.unitMagnitude)
  }

  /** `hdr_size_of_equivalent_value_range` of the values at `index`. */
  private sizeAt (index: number): bigint {
    return 1n << BigInt(this.shiftAt(index))
  }

  private highestAt (index: number): bigint {
    return this.lowestAt(index) + this.sizeAt(index) - 1n
  }

  private medianAt (index: number): bigint {
    return this.lowestAt(index) + (this.sizeAt(index) >> 1n)
  }

  /** The counts index a value is in, ignoring the room laid out: `lowest_equivalent_value` and the rest read the bucket arithmetic, not `counts`. */
  private bucketAndSub (value: Value): readonly [number, number] {
    const bucket = this.bucketOf(value)
    return [bucket, this.subBucketOf(value, bucket)]
  }

  /** `highest_equivalent_value`: the last value that counts with `value`. */
  private highestEquivalent (value: Value): bigint {
    const [bucket, sub] = this.bucketAndSub(value)
    const adjusted = sub >= this.subBucketCount ? bucket + 1 : bucket
    const size = 1n << BigInt(this.unitMagnitude + adjusted)
    return (BigInt(sub) << BigInt(bucket + this.unitMagnitude)) + size - 1n
  }

  private lowestEquivalent (value: Value): bigint {
    const [bucket, sub] = this.bucketAndSub(value)
    return BigInt(sub) << BigInt(bucket + this.unitMagnitude)
  }

  /** `hdr_min`. */
  min (): bigint {
    if ((this.counts[0] as number) > 0) return 0n
    if (this.minValue === INT64_MAX) return INT64_MAX
    return this.lowestEquivalent(this.minValue)
  }

  /** `hdr_max`. */
  max (): bigint {
    if (this.maxValue <= 0) return 0n
    return this.highestEquivalent(this.maxValue)
  }

  /** `hdr_mean`: every value counted as the middle of its bucket, summed as an int64. */
  mean (): number {
    let total = 0n
    let seen = 0
    for (let index = 0; index < this.countsLength && seen < this.totalCount; index++) {
      const count = this.counts[index] as number
      if (count === 0) continue
      seen += count
      total += BigInt(count) * this.medianAt(index)
    }
    return Number(BigInt.asIntN(64, total)) / this.totalCount
  }

  /** `hdr_stddev`. */
  stddev (): number {
    const mean = this.mean()
    let squares = 0
    for (let index = 0; index < this.countsLength; index++) {
      const count = this.counts[index] as number
      if (count === 0) continue
      const deviation = Number(this.medianAt(index)) - mean
      squares += (deviation * deviation) * count
    }
    return Math.sqrt(squares / this.totalCount)
  }

  /** `hdr_value_at_percentile` for a percentile in (0, 100]. */
  percentile (percentile: number): bigint {
    const requested = percentile < 100 ? percentile : 100
    const wanted = Math.trunc(((requested / 100) * this.totalCount) + 0.5)
    const target = wanted > 0 ? wanted : 1
    let seen = 0
    for (let index = 0; index < this.countsLength; index++) {
      seen += this.counts[index] as number
      if (seen >= target) return this.highestAt(index)
    }
    return this.highestEquivalent(0)
  }

  /**
   * The library's percentile iterator at one tick per half distance: every call of `emit` is one step, with the
   * percentile it reports and the counts index it stands at (-1 before the first non-empty one, which reads as 0).
   */
  percentiles (emit: (percentile: number, index: number) => void): void {
    const total = this.totalCount
    let index = -1
    let count = 0
    let cumulative = 0
    let seenLast = false
    let iterateTo = 0
    let reported = 0
    const advance = (): boolean => {
      if (cumulative >= total || index >= this.countsLength) return false
      index += 1
      count = this.counts[index] as number
      cumulative += count
      return true
    }
    for (;;) {
      if (cumulative >= total) {
        if (seenLast) return
        seenLast = true
        reported = 100
        emit(reported, index)
        continue
      }
      if (index === -1 && !advance()) return
      let emitted = false
      do {
        const current = (100 * cumulative) / total
        if (count !== 0 && iterateTo <= current) {
          reported = iterateTo
          emit(reported, index)
          const exponent = Math.trunc(Math.log(100 / (100 - iterateTo)) / Math.log(2)) + 1
          iterateTo += 100 / 2 ** exponent
          emitted = true
          break
        }
      } while (advance())
      // The library answers the last step again when the walk runs out, which a Map keyed by percentile folds away.
      if (!emitted) emit(reported, index)
    }
  }
}

// ---- the handle: what Node's native histogram keeps beside the library's counts ----

/** The `now` of `recordDelta`, in nanoseconds. */
function nanoseconds (): number {
  return Math.round(globalThis.performance.now() * 1e6)
}

/** Node's `Histogram` of `src/histogram.cc`: the counts, how many values were recorded, how many did not fit, and the last `recordDelta` time. */
export class HistogramHandle {
  readonly hdr: Hdr
  count = 0
  exceeds = 0
  #previous = 0

  constructor (lowest: Value, highest: Value, figures: number) {
    this.hdr = new Hdr(lowest, highest, figures)
  }

  record (value: Value): void {
    if (this.hdr.record(value)) this.count += 1
    else this.exceeds += 1
  }

  /** Records the time since the last call, in nanoseconds; the first call only starts the clock. */
  recordDelta (): void {
    const time = nanoseconds()
    if (this.#previous > 0) this.record(time - this.#previous)
    this.#previous = time
  }

  add (other: HistogramHandle): void {
    this.count += other.count
    this.exceeds += other.exceeds
    this.hdr.add(other.hdr)
  }

  reset (): void {
    this.hdr.reset()
    this.count = 0
    this.exceeds = 0
    this.#previous = 0
  }
}

// ---- the classes ----

const kHandle = Symbol('kHandle')
const kMap = Symbol('kMap')
const kRecordable = Symbol('kRecordable')
const kSkipThrow = Symbol('kSkipThrow')
const kInspect = Symbol.for('nodejs.util.inspect.custom')

export { kHandle, kMap, kSkipThrow }

type Inspect = (value: unknown, options: unknown) => string

/** Node's `isHistogram`. */
export function isHistogram (object: unknown): boolean {
  return (object as { [kHandle]?: unknown } | null | undefined)?.[kHandle] !== undefined
}

function handleOf (histogram: unknown): HistogramHandle {
  if (!isHistogram(histogram)) throw invalidThis('Histogram')
  return (histogram as { [kHandle]: HistogramHandle })[kHandle]
}

function validatePercentile (percentile: unknown): asserts percentile is number {
  if (typeof percentile !== 'number') throw invalidType('percentile', 'of type number', percentile)
  if (Number.isNaN(percentile) || percentile <= 0 || percentile > 100) throw outOfRangeError('percentile', '> 0 && <= 100', percentile)
}

/** Node's `Histogram`: the read side shared by a recordable histogram and the event-loop one. */
export class Histogram {
  declare [kHandle]: HistogramHandle
  declare [kMap]: Map<number, number | bigint>

  constructor (skipThrow: symbol | undefined = undefined) {
    if (skipThrow !== kSkipThrow) throw illegalConstructor()
  }

  [kInspect] (depth: number, options: { depth?: number | null }, inspect?: Inspect): unknown {
    if (depth < 0) return this
    const summary = {
      min: this.min,
      max: this.max,
      mean: this.mean,
      exceeds: this.exceeds,
      stddev: this.stddev,
      count: this.count,
      percentiles: this.percentiles
    }
    if (inspect === undefined) return summary
    return `Histogram ${inspect(summary, { ...options, depth: options.depth == null ? null : options.depth - 1 })}`
  }

  get count (): number { return handleOf(this).count }
  get countBigInt (): bigint { return BigInt(handleOf(this).count) }
  get min (): number { return Number(handleOf(this).hdr.min()) }
  get minBigInt (): bigint { return handleOf(this).hdr.min() }
  get max (): number { return Number(handleOf(this).hdr.max()) }
  get maxBigInt (): bigint { return handleOf(this).hdr.max() }
  get mean (): number { return handleOf(this).hdr.mean() }
  get exceeds (): number { return handleOf(this).exceeds }
  get exceedsBigInt (): bigint { return BigInt(handleOf(this).exceeds) }
  get stddev (): number { return handleOf(this).hdr.stddev() }

  percentile (percentile: number): number {
    const handle = handleOf(this)
    validatePercentile(percentile)
    return Number(handle.hdr.percentile(percentile))
  }

  percentileBigInt (percentile: number): bigint {
    const handle = handleOf(this)
    validatePercentile(percentile)
    return handle.hdr.percentile(percentile)
  }

  get percentiles (): Map<number, number | bigint> {
    const handle = handleOf(this)
    const map = this[kMap]
    map.clear()
    handle.hdr.percentiles((percentile, index) => { map.set(percentile, index < 0 ? 0 : Number(handle.hdr.lowestAt(index))) })
    return map
  }

  get percentilesBigInt (): Map<number, number | bigint> {
    const handle = handleOf(this)
    const map = this[kMap]
    map.clear()
    handle.hdr.percentiles((percentile, index) => { map.set(percentile, index < 0 ? 0n : handle.hdr.lowestAt(index)) })
    return map
  }

  reset (): void {
    handleOf(this).reset()
  }

  toJSON (): unknown {
    return {
      count: this.count,
      min: this.min,
      max: this.max,
      mean: this.mean,
      exceeds: this.exceeds,
      stddev: this.stddev,
      percentiles: Object.fromEntries(Map.prototype.entries.call(this.percentiles) as IterableIterator<[string, unknown]>)
    }
  }
}

/** The `RecordableHistogram` `createHistogram` answers. */
export class RecordableHistogram extends Histogram {
  declare [kRecordable]: true | undefined

  constructor (skipThrow: symbol | undefined = undefined) {
    if (skipThrow !== kSkipThrow) throw illegalConstructor()
    super(skipThrow)
  }

  record (value: number | bigint): void {
    if (this[kRecordable] === undefined) throw invalidThis('RecordableHistogram')
    if (typeof value === 'bigint') {
      if (value < 1n || value > INT64_MAX) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'value is out of range')
      this[kHandle].record(narrowed(value))
      return
    }
    validateInteger(value, 'val', 1)
    this[kHandle].record(value)
  }

  recordDelta (): void {
    if (this[kRecordable] === undefined) throw invalidThis('RecordableHistogram')
    this[kHandle].recordDelta()
  }

  add (other: RecordableHistogram): void {
    if (this[kRecordable] === undefined) throw invalidThis('RecordableHistogram')
    if (other[kRecordable] === undefined) throw invalidType('other', 'an instance of RecordableHistogram', other)
    this[kHandle].add(other[kHandle])
  }
}

function createRecordableHistogram (handle: HistogramHandle): RecordableHistogram {
  const histogram = new RecordableHistogram(kSkipThrow)
  histogram[kRecordable] = true
  histogram[kMap] = new Map()
  histogram[kHandle] = handle
  ;(histogram as { constructor: unknown }).constructor = RecordableHistogram
  return histogram
}

/** Node's `ERR_INVALID_ARG_VALUE.RangeError`: `The property 'options.highest' is invalid. Received 8n`. */
function invalidRangeValue (name: string, value: bigint): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_INVALID_ARG_VALUE', `The property '${name}' is invalid. Received ${value}n`)
}

export function createHistogram (options: unknown = {}): RecordableHistogram {
  validateObject(options, 'options')
  const { lowest = 1, highest = MAX_SAFE, figures = 3 } = options as { lowest?: unknown, highest?: unknown, figures?: unknown }
  if (typeof lowest !== 'bigint') validateInteger(lowest, 'options.lowest', 1, MAX_SAFE)
  if (typeof highest !== 'bigint') {
    validateInteger(highest, 'options.highest', 2 * (lowest as number), MAX_SAFE)
  } else if (highest < 2n * (lowest as bigint)) {
    throw invalidRangeValue('options.highest', highest)
  }
  validateInteger(figures, 'options.figures', 1, 5)
  return createRecordableHistogram(new HistogramHandle(lowest as Value, highest as Value, figures))
}
