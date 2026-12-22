// What a parent gives a child to read on descriptor 0. A child of the shared runtime made here, in a cross-origin
// isolated app, reads a pipe in shared memory (../worker/stdin-pipe.ts), which a blocked thread can read and which makes
// `write` answer false while the child is behind. Any other child is sent messages, as is everything where there is no
// shared memory. What is written before the child's launch has decided waits here.

import { PipeWriter, STDIN_PIPE, type PublishedStdin } from '../worker/stdin-pipe.js'
import { hasSharedMemory } from '../worker/sync-channel.js'
import type { ToWorker } from '../worker/protocol.js'

type Held = { readonly data: Uint8Array | undefined, readonly done: (() => void) | undefined }

export class ChildInput {
  #held: Held[] | undefined
  #writer: PipeWriter | undefined
  readonly #inherited: SharedArrayBuffer | undefined
  readonly #post: (message: ToWorker) => void

  /** `inherit`: the child's descriptor 0 is this process's own. `messages`: a thread, whose process.stdin is its parent's `worker.stdin`. */
  constructor (post: (message: ToWorker) => void, { inherit, messages }: { inherit: boolean, messages: boolean }) {
    this.#post = post
    if (messages || !hasSharedMemory()) return
    if (inherit) this.#inherited = (globalThis as unknown as Record<symbol, PublishedStdin | undefined>)[STDIN_PIPE]?.buffer
    if (this.#inherited === undefined) this.#held = []
  }

  /** The pipe is this process's own descriptor 0, so there is nothing to write or end. */
  get inherited (): boolean { return this.#inherited !== undefined }

  write (data: Uint8Array, done?: () => void): void {
    if (this.#writer !== undefined) this.#writer.write(data, done)
    else if (this.#held !== undefined) this.#held.push({ data: data.slice(), done })
    else if (this.#inherited === undefined) { this.#post({ type: 'stdin', data }); done?.() } else done?.()
  }

  end (done?: () => void): void {
    if (this.#writer !== undefined) this.#writer.end(done)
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
      this.#post(data === undefined ? { type: 'stdin-end' } : { type: 'stdin', data })
      done?.()
    }
  }

  /** The child is gone. */
  close (): void {
    this.#writer?.close()
    for (const { done } of this.#take()) done?.()
  }

  #take (): Held[] {
    const held = this.#held ?? []
    this.#held = undefined
    return held
  }
}
