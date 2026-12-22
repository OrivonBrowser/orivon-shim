// A child's standard input as shared memory, so a thread blocked in Atomics.wait reads what its parent writes: a web
// message reaches it only between turns. One writer (the parent, or the child host for a child it runs) fills a ring of
// PIPE_BYTES; every reader (the child's process.stdin and its synchronous reads, and a child or thread that inherits
// descriptor 0) takes from the same position, so no byte is read twice and none is lost, as with an inherited pipe.
// The writer never blocks: what does not fit waits for Atomics.waitAsync to say a reader made room.
// SharedArrayBuffer exists only in a cross-origin isolated app.

/** What a Linux pipe holds: a writer ahead of its reader by this much has to wait. */
export const PIPE_BYTES = 1 << 16

/** Where a Worker keeps the pipe its descriptor 0 reads (PublishedStdin), registered so every bundle's copy of the shim finds it. */
export const STDIN_PIPE = Symbol.for('orivon.stdin.pipe')

export interface PublishedStdin {
  readonly buffer: SharedArrayBuffer
  /** process.stdin is this pipe too, so what it has buffered comes before what the pipe still holds. A thread's is not. */
  readonly stream: boolean
  /** Keeps the process alive until the returned function is called. */
  readonly hold?: () => () => void
}

const LOCK = 0
/** Bytes ever written and ever read, wrapping at 2^32: their difference is what the ring holds. */
const WRITTEN = 1
const READ = 2
const ENDED = 3
/** Bumped at every write and at the end: what a reader waits on. */
const SEQ = 4
const HEADER_BYTES = 32
/** A reader that was terminated holding the lock must not freeze the others. */
const LOCK_LIMIT_MS = 1000

type WaitAsync = (array: Int32Array, index: number, value: number) => { readonly async: boolean, readonly value: unknown }

/** Resolves once `array[index]` is no longer `value` and someone has said so. */
async function changedFrom (array: Int32Array, index: number, value: number): Promise<void> {
  const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync
  if (waitAsync === undefined) {
    while (Atomics.load(array, index) === value) await new Promise((resolve) => setTimeout(resolve, 4))
    return
  }
  const waiting = waitAsync(array, index, value)
  if (waiting.async) await waiting.value
}

export function createPipeBuffer (): SharedArrayBuffer {
  return new SharedArrayBuffer(HEADER_BYTES + PIPE_BYTES)
}

/** A pipe already at its end: what `ignore`, or a parent with no input, gives. */
export function endedPipeBuffer (): SharedArrayBuffer {
  const buffer = createPipeBuffer()
  Atomics.store(new Int32Array(buffer, 0, HEADER_BYTES / 4), ENDED, 1)
  return buffer
}

/** The offsets in the ring of `count` bytes from position `at`, as up to two runs. */
function runs (at: number, count: number): ReadonlyArray<readonly [number, number]> {
  const start = (at >>> 0) % PIPE_BYTES
  const first = Math.min(count, PIPE_BYTES - start)
  return first === count ? [[start, first]] : [[start, first], [0, count - first]]
}

export class PipeReader {
  readonly #header: Int32Array
  readonly #data: Uint8Array

  constructor (readonly buffer: SharedArrayBuffer) {
    this.#header = new Int32Array(buffer, 0, HEADER_BYTES / 4)
    this.#data = new Uint8Array(buffer, HEADER_BYTES, PIPE_BYTES)
  }

  /** What to pass `changed`: read it before the read that finds nothing. */
  get sequence (): number { return Atomics.load(this.#header, SEQ) }

  /** Bytes in the pipe now. */
  get held (): number { return (Atomics.load(this.#header, WRITTEN) - Atomics.load(this.#header, READ)) | 0 }

  /** True once the writer has ended the input, whatever the pipe still holds. */
  get ended (): boolean { return Atomics.load(this.#header, ENDED) === 1 }

  /** At most `max` bytes now: empty at the end of input, `undefined` when there are none yet. */
  readNow (max: number): Uint8Array | undefined {
    if (max <= 0) return new Uint8Array(0)
    const header = this.#header
    let since: number | undefined
    while (Atomics.compareExchange(header, LOCK, 0, 1) !== 0) {
      since ??= performance.now()
      if (performance.now() - since > LOCK_LIMIT_MS) break
    }
    try {
      // The end is read first: it is set after the last byte, so an empty ring then is the end.
      const ended = Atomics.load(header, ENDED) === 1
      const read = Atomics.load(header, READ)
      const held = (Atomics.load(header, WRITTEN) - read) | 0
      if (held === 0) return ended ? new Uint8Array(0) : undefined
      const out = new Uint8Array(Math.min(max, held))
      let at = 0
      for (const [start, length] of runs(read, out.length)) {
        out.set(this.#data.subarray(start, start + length), at)
        at += length
      }
      Atomics.store(header, READ, (read + out.length) | 0)
      Atomics.notify(header, READ)
      return out
    } finally {
      Atomics.store(header, LOCK, 0)
    }
  }

  /** As `readNow`, blocking the thread until there is something. A page's main thread may not call it. */
  readSync (max: number): Uint8Array {
    for (;;) {
      const seen = this.sequence
      const bytes = this.readNow(max)
      if (bytes !== undefined) return bytes
      Atomics.wait(this.#header, SEQ, seen)
    }
  }

  /** Resolves once something was written, or the input ended, since `sequence` answered `seen`. */
  async changed (seen: number): Promise<void> {
    await changedFrom(this.#header, SEQ, seen)
  }

  async read (max: number): Promise<Uint8Array> {
    for (;;) {
      const seen = this.sequence
      const bytes = this.readNow(max)
      if (bytes !== undefined) return bytes
      await this.changed(seen)
    }
  }
}

interface Pending {
  readonly bytes: Uint8Array
  at: number
  readonly done: (() => void) | undefined
}

export class PipeWriter {
  readonly buffer: SharedArrayBuffer
  readonly #header: Int32Array
  readonly #data: Uint8Array
  readonly #queue: Pending[] = []
  #ending: Array<() => void> | undefined
  #waiting = false
  #closed = false

  constructor () {
    this.buffer = createPipeBuffer()
    this.#header = new Int32Array(this.buffer, 0, HEADER_BYTES / 4)
    this.#data = new Uint8Array(this.buffer, HEADER_BYTES, PIPE_BYTES)
  }

  /** `done` is called once the whole chunk is in the pipe, or the pipe has no reader left. */
  write (bytes: Uint8Array, done?: () => void): void {
    if (this.#closed) { done?.(); return }
    this.#queue.push({ bytes: bytes.slice(), at: 0, done })
    this.#pump()
  }

  /** The end of input, after everything written. */
  end (done?: () => void): void {
    if (this.#closed) { done?.(); return }
    this.#ending ??= []
    if (done !== undefined) this.#ending.push(done)
    this.#pump()
  }

  /** No reader is left: what still waits is dropped. */
  close (): void {
    if (this.#closed) return
    this.#closed = true
    const waiting = [...this.#queue.splice(0).map((pending) => pending.done), ...this.#ending?.splice(0) ?? []]
    for (const done of waiting) done?.()
  }

  #pump (): void {
    const header = this.#header
    while (!this.#closed) {
      const head = this.#queue[0]
      if (head === undefined) break
      const read = Atomics.load(header, READ)
      const written = Atomics.load(header, WRITTEN)
      const count = Math.min(head.bytes.length - head.at, PIPE_BYTES - ((written - read) | 0))
      if (count === 0 && head.at < head.bytes.length) { this.#awaitRoom(read); return }
      let at = head.at
      for (const [start, length] of runs(written, count)) {
        this.#data.set(head.bytes.subarray(at, at + length), start)
        at += length
      }
      head.at = at
      Atomics.store(header, WRITTEN, (written + count) | 0)
      this.#announce()
      if (head.at >= head.bytes.length) {
        this.#queue.shift()
        head.done?.()
      }
    }
    if (this.#closed || this.#ending === undefined || this.#queue.length > 0) return
    Atomics.store(header, ENDED, 1)
    this.#announce()
    for (const done of this.#ending.splice(0)) done()
  }

  #announce (): void {
    Atomics.add(this.#header, SEQ, 1)
    Atomics.notify(this.#header, SEQ)
  }

  #awaitRoom (read: number): void {
    if (this.#waiting) return
    this.#waiting = true
    void changedFrom(this.#header, READ, read).then(() => {
      this.#waiting = false
      this.#pump()
    })
  }
}
