// What a parent gives a child to read on descriptor 0. A child of the shared runtime made here, in a cross-origin
// isolated app, reads a pipe in shared memory (../worker/stdin-pipe.ts), which a blocked thread can read and which makes
// `write` answer false while the child is behind. Any other child is sent messages, as is everything where there is no
// shared memory. What is written before the child's launch has decided waits here. A child that says it paces its
// messages (`stdin-ack`) is sent at most a pipe's worth it has not read before `write` waits.

import { PIPE_BYTES, PipeWriter, STDIN_PIPE, type PublishedStdin } from '../worker/stdin-pipe.js'
import { hasSharedMemory } from '../worker/sync-channel.js'
import type { ToWorker } from '../worker/protocol.js'

/** Told that a write is done, or that nobody was left to read it. */
type Done = (error?: Error) => void
type Held = { readonly data: Uint8Array | undefined, readonly done: (() => void) | undefined }

const brokenPipe = (): Error => Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' })

export class ChildInput {
  #held: Held[] | undefined
  #writer: PipeWriter | undefined
  readonly #inherited: SharedArrayBuffer | undefined
  readonly #post: (message: ToWorker) => void
  /** Posted and not yet read by the child, and the writes that wait for it to catch up. */
  #unread = 0
  #paced = false
  /** The child runs, so it would have said by now that it paces its messages. */
  #runs = false
  #waiting: Array<() => void> = []
  #closed = false
  /** No program holds the descriptor any more, though the child may go on. */
  #broken = false

  /** `inherit`: the child's descriptor 0 is this process's own. `messages`: a thread, whose process.stdin is its parent's `worker.stdin`. */
  constructor (post: (message: ToWorker) => void, { inherit, messages }: { inherit: boolean, messages: boolean }) {
    this.#post = post
    this.#runs = messages
    if (messages || !hasSharedMemory()) return
    if (inherit) this.#inherited = (globalThis as unknown as Record<symbol, PublishedStdin | undefined>)[STDIN_PIPE]?.buffer
    if (this.#inherited === undefined) this.#held = []
  }

  /** The pipe is this process's own descriptor 0, so there is nothing to write or end. */
  get inherited (): boolean { return this.#inherited !== undefined }

  write (data: Uint8Array, told?: Done): void {
    const done = told === undefined ? undefined : (): void => { if (this.#broken) told(brokenPipe()); else told() }
    if (this.#closed) done?.()
    else if (this.#writer !== undefined) this.#writer.write(data, done)
    else if (this.#held !== undefined) this.#held.push({ data: data.slice(), done })
    else if (this.#inherited === undefined) this.#send(data, done)
    else done?.()
  }

  /** The child read `bytes` of what was posted; a first `0` says that it will say so. */
  acked (bytes: number): void {
    this.#paced = true
    this.#unread -= bytes
    if (this.#unread <= PIPE_BYTES) this.#resume()
  }

  /** The child has started: what it says of its messages it has said. */
  started (): void {
    this.#runs = true
    if (!this.#paced) this.#resume()
  }

  #send (data: Uint8Array, done: (() => void) | undefined): void {
    this.#unread += data.length
    this.#post({ type: 'stdin', data })
    if (done === undefined) return
    // A child that never says how far it has read is not waited for, once it runs.
    if ((this.#paced || !this.#runs) && this.#unread > PIPE_BYTES) this.#waiting.push(done)
    else done()
  }

  #resume (): void {
    for (const done of this.#waiting.splice(0)) done()
  }

  end (done?: () => void): void {
    if (this.#closed) done?.()
    else if (this.#writer !== undefined) this.#writer.end(done)
    else if (this.#held !== undefined) this.#held.push({ data: undefined, done })
    else if (this.#inherited === undefined) { this.#post({ type: 'stdin-end' }); done?.() } else done?.()
  }

  /** The pipe the child's Worker reads, for one that runs the shared runtime; `undefined` without shared memory. */
  share (): SharedArrayBuffer | undefined {
    if (this.#held === undefined) return this.#inherited
    const writer = new PipeWriter()
    this.#writer = writer
    for (const { data, done } of this.#take()) {
      if (data === undefined) writer.end(done)
      else writer.write(data, done)
    }
    return writer.buffer
  }

  /** The child reads messages: its host's, or a runtime of its own. */
  useMessages (): void {
    for (const { data, done } of this.#take()) {
      if (data !== undefined) this.#send(data, done)
      else { this.#post({ type: 'stdin-end' }); done?.() }
    }
  }

  /** The child closed its end: what waits to be read, and what is written from now on, fails. */
  broken (): void {
    this.#broken = true
    this.close()
  }

  /** The child is gone. */
  close (): void {
    this.#closed = true
    this.#writer?.close()
    for (const { done } of this.#take()) done?.()
    this.#resume()
  }

  #take (): Held[] {
    const held = this.#held ?? []
    this.#held = undefined
    return held
  }
}
