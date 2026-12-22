// What a port that `receiveMessageOnPort` can read from a blocked thread keeps beside its web port: a growable
// SharedArrayBuffer for each direction, one writer and one reader. A web port delivers only by event, so a thread
// blocked in `Atomics.wait` never sees what was posted; it does see this memory. The writer files a record for every
// message and then posts on the web port; the reader takes records from here as it is asked, or as the web message
// arrives, whichever comes first, and never both (node-port.ts).
//
// The web message says which record it is (`{ 'orivon.mail': seq }`) only once the reader has said it is there
// (`attach`). Until then it is the value itself, so an end that does not know this memory reads what it always did,
// and the reader that attaches later counts those (`raw`) to know which record each one was.
//
// A record is `inline` (the value in V8's serialized form, v8/value-serializer.ts) or `platform` (only the web message
// carries it: a transferred port, a Blob, shared memory, and everything else that form cannot hold).

import { ValueDeserializer } from '../v8/value-deserializer.js'
import { ValueSerializer } from '../v8/value-serializer.js'
import { classify } from '../v8/brands.js'

const LOCK = 0
/** Where the next record goes, and where the oldest unread one is. */
const END = 1
const START = 2
/** The sequence number of the next record. */
const SENT = 3
/** How many records were written while no reader had attached; their web message is the bare value. */
const PRE = 4
const ATTACHED = 5
const GONE = 6
/** Raw values a reader is owed that have no record of their own: what it posted again as it handed a port on. */
const AHEAD = 7
/** How many of the `PRE` messages the reader has seen arrive. */
const RAW_SEEN = 8
const SLOTS = 9
const HEADER_BYTES = SLOTS * 4
const RECORD_BYTES = 12

const INITIAL_BYTES = 1 << 16
/**
 * A direction's memory grows to this; a message that does not fit goes through the web port only. The whole of it is
 * reserved as addresses when the port is made, so a realm that has no room left for that gets the smaller one.
 */
const MAX_BYTES = 1 << 28
const SMALL_MAX_BYTES = 1 << 24
/** What a direction holds for a reader that has not attached, past which its messages are not filed. */
const UNATTACHED_BYTES = 1 << 22
/** A thread that ends holding the lock must not freeze the other end. */
const LOCK_LIMIT_MS = 1000

export const INLINE = 1
export const PLATFORM = 2

type GrowableSharedBuffer = new (length: number, options: { maxByteLength: number }) => SharedArrayBuffer

export interface MailRecord {
  readonly seq: number
  readonly kind: number
  /** A copy of the record's bytes, the reader's own. */
  readonly bytes: Uint8Array
}

function reserve (): SharedArrayBuffer {
  // Read here and not as the module loads: a site that is not cross-origin isolated has no such global.
  const GrowableSharedBuffer = SharedArrayBuffer as unknown as GrowableSharedBuffer
  try {
    return new GrowableSharedBuffer(INITIAL_BYTES, { maxByteLength: MAX_BYTES })
  } catch {
    return new GrowableSharedBuffer(INITIAL_BYTES, { maxByteLength: SMALL_MAX_BYTES })
  }
}

const padded = (length: number): number => (length + 3) & ~3

export class Mailbox {
  readonly buffer: SharedArrayBuffer
  readonly #header: Int32Array

  constructor (buffer: SharedArrayBuffer = reserve()) {
    this.buffer = buffer
    this.#header = new Int32Array(buffer, 0, SLOTS)
    // Only the maker finds the offsets at zero: what joins an existing one finds them set.
    Atomics.compareExchange(this.#header, END, 0, HEADER_BYTES)
    Atomics.compareExchange(this.#header, START, 0, HEADER_BYTES)
  }

  /** The reader is here: it takes records, and reads the web message that says which. */
  attach (): void { Atomics.store(this.#header, ATTACHED, 1) }
  /** The reader closed: nothing more is filed. */
  close (): void { Atomics.store(this.#header, GONE, 1) }
  get closed (): boolean { return Atomics.load(this.#header, GONE) === 1 }

  /** Files one record; `raw` says the web message is to be the bare value. `undefined` when it does not fit (or nobody has attached and too much is held already). */
  write (kind: number, bytes: Uint8Array): { seq: number, raw: boolean } | undefined {
    return this.#locked(() => {
      const header = this.#header
      const raw = header[ATTACHED] !== 1
      const size = RECORD_BYTES + padded(bytes.length)
      if (header[START] === header[END]) header[START] = header[END] = HEADER_BYTES
      // Once one message went unfiled before the reader attached, none after it may be: the reader counts the filed ones.
      if (raw && (header[END] as number) + size > UNATTACHED_BYTES) return undefined
      if (raw && header[PRE] !== header[SENT]) return undefined
      if (!this.#room(size)) return undefined
      const at = header[END] as number
      const seq = header[SENT] as number
      new Int32Array(this.buffer, at, 3).set([seq, kind, bytes.length])
      new Uint8Array(this.buffer, at + RECORD_BYTES, bytes.length).set(bytes)
      header[END] = at + size
      header[SENT] = seq + 1
      if (raw) header[PRE] = seq + 1
      return { seq, raw }
    })
  }

  /** Takes back the record just written: its web message could not be posted. */
  retract (seq: number): void {
    this.#locked(() => {
      const header = this.#header
      let at = header[START] as number
      while (at < (header[END] as number)) {
        const [found, , length] = new Int32Array(this.buffer, at, 3) as unknown as [number, number, number]
        if (found === seq) { header[END] = at; break }
        at += RECORD_BYTES + padded(length)
      }
      if (header[SENT] === seq + 1) header[SENT] = seq
      if (header[PRE] === seq + 1) header[PRE] = seq
    })
  }

  /** The oldest unread record, left where it is. */
  peek (): MailRecord | undefined {
    return this.#locked(() => {
      const at = this.#header[START] as number
      if (at >= (this.#header[END] as number)) return undefined
      const [seq, kind, length] = new Int32Array(this.buffer, at, 3) as unknown as [number, number, number]
      return { seq, kind, bytes: new Uint8Array(this.buffer, at + RECORD_BYTES, length).slice() }
    })
  }

  /** Drops the oldest unread record. */
  shift (): void {
    this.#locked(() => {
      const at = this.#header[START] as number
      if (at >= (this.#header[END] as number)) return
      this.#header[START] = at + RECORD_BYTES + padded(new Int32Array(this.buffer, at, 3)[2] as number)
    })
  }

  /** `count` bare values are on their way that no record stands for. */
  announce (count: number): void { Atomics.add(this.#header, AHEAD, count) }
  get ahead (): number { return Atomics.load(this.#header, AHEAD) }

  /**
   * What a bare value that just arrived is: one of the announced ones, the record with this number (filed before the
   * reader attached), or a message no record stands for.
   */
  bare (): number | undefined {
    if (this.ahead > 0) { Atomics.sub(this.#header, AHEAD, 1); return undefined }
    const seen = Atomics.load(this.#header, RAW_SEEN)
    if (seen >= Atomics.load(this.#header, PRE)) return undefined
    Atomics.store(this.#header, RAW_SEEN, seen + 1)
    return seen
  }

  /** Makes room for `size` bytes at END: the unread records move to the front, then the memory grows. */
  #room (size: number): boolean {
    const header = this.#header
    const end = header[END] as number
    if (end + size <= this.buffer.byteLength) return true
    const start = header[START] as number
    if (start > HEADER_BYTES) {
      new Uint8Array(this.buffer).copyWithin(HEADER_BYTES, start, end)
      header[START] = HEADER_BYTES
      header[END] = end - (start - HEADER_BYTES)
    }
    const needed = (header[END] as number) + size
    if (needed <= this.buffer.byteLength) return true
    const { maxByteLength, grow } = this.buffer as unknown as { maxByteLength: number, grow: (length: number) => void }
    if (needed > maxByteLength) return false
    try {
      grow.call(this.buffer, Math.min(maxByteLength, Math.max(needed, this.buffer.byteLength * 2)))
    } catch {
      return false
    }
    return true
  }

  #locked<T> (run: () => T): T {
    const header = this.#header
    let since: number | undefined
    while (Atomics.compareExchange(header, LOCK, 0, 1) !== 0) {
      since ??= performance.now()
      if (performance.now() - since > LOCK_LIMIT_MS) break
    }
    try {
      return run()
    } finally {
      Atomics.store(header, LOCK, 0)
    }
  }
}

/** Whether V8's serialized form holds `value` as a structured clone would: platform objects and shared memory are not in it, and a getter would run twice. */
function plain (value: unknown, seen: Set<object>): boolean {
  if (typeof value !== 'object' || value === null) return typeof value !== 'function' && typeof value !== 'symbol'
  if (seen.has(value)) return true
  seen.add(value)
  const kind = classify(value)
  if (kind === 'refused' || kind === 'sharedarraybuffer') return false
  if (kind === 'typedarray' || kind === 'dataview') return Object.prototype.toString.call((value as ArrayBufferView).buffer) !== '[object SharedArrayBuffer]'
  if (kind === 'map') return [...value as Map<unknown, unknown>].every(([key, item]) => plain(key, seen) && plain(item, seen))
  if (kind === 'set') return [...value as Set<unknown>].every((item) => plain(item, seen))
  // A platform object (a Blob, a key, a port) says so in its tag; a class instance does not, and clones as its data.
  if (kind === 'object' && Object.prototype.toString.call(value) !== '[object Object]') return false
  if (kind !== 'object' && kind !== 'array' && kind !== 'error') return true
  for (const key of kind === 'error' ? ['cause'] : Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined) continue
    if (!('value' in descriptor) || !plain(descriptor.value, seen)) return false
  }
  return true
}

const refuse = (): never => { throw new Error('not serializable') }

/** The bytes of `value`, or `undefined` where only the web message can carry it. */
export function encode (value: unknown): Uint8Array | undefined {
  try {
    if (!plain(value, new Set())) return undefined
    const writer = new ValueSerializer({ throwDataCloneError: refuse, writeHostObject: refuse, getSharedArrayBufferId: refuse })
    writer.writeHeader()
    writer.writeValue(value)
    return writer.release()
  } catch {
    return undefined
  }
}

export function decode (bytes: Uint8Array): unknown {
  const reader = new ValueDeserializer(bytes, { readHostObject: refuse })
  reader.readHeader()
  return reader.readValue()
}
