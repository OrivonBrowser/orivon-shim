// Gives an ended program's memory back. The kernel and each guest that ran it are left holding it as garbage, and nothing
// makes either collect: shared memory a program grew does not count towards the engine's limits. An ordinary ArrayBuffer
// does, so once the program has left, each side makes and drops one of the memory's size, and the collection that causes
// takes the memory too.

import { dropBuffer } from '../collect.js'
import type { GuestWorker } from '../messages.js'

/** Below this the memory is left to the engine's own collections, which a small program's ordinary garbage brings on. */
const WORTH_COLLECTING = 32 * 1024 * 1024

export class Reclaimer {
  readonly #ran = new WeakMap<WebAssembly.Memory, Set<GuestWorker>>()

  /** A thread of the program with this memory started on this Worker. */
  ran (memory: WebAssembly.Memory, worker: GuestWorker): void {
    let workers = this.#ran.get(memory)
    if (workers === undefined) this.#ran.set(memory, workers = new Set())
    workers.add(worker)
  }

  /** No thread and no program uses this memory any more. */
  ended (memory: WebAssembly.Memory): void {
    const workers = this.#ran.get(memory)
    if (workers === undefined) return
    this.#ran.delete(memory)
    // A thread sees another's growth when it next asks.
    memory.grow(0)
    const bytes = memory.buffer.byteLength
    if (bytes < WORTH_COLLECTING) return
    for (const worker of workers) worker.postMessage({ type: 'collect', bytes })
    // In a later task, when what still names the memory here has been dropped.
    setTimeout(() => { dropBuffer(bytes) }, 0)
  }
}
