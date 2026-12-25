// Gives an ended program's memory back. The kernel and each guest that ran it are left holding it as garbage, and nothing
// makes either collect: shared memory does not count towards the engine's limits, and a page may hold only some hundred
// of them, however small, before the next one cannot be had. An ordinary ArrayBuffer does count, so each side makes and
// drops one, and the collection that causes takes the memories too.

import { dropBuffer } from '../collect.js'
import type { GuestWorker } from '../messages.js'

/** A memory this large is given back as soon as its program has ended. */
const WORTH_COLLECTING = 32 * 1024 * 1024
/** How many ended memories, whatever their size, a Worker holds before it collects. */
const HELD_BEFORE_COLLECTING = 4
/**
 * How many, or how many of their bytes, the kernel holds before it collects. Its isolate holds the family's files and
 * descriptors, so a collection there takes some milliseconds: one for every few small programs cost a fork half its time.
 */
const KERNEL_HELD_BEFORE_COLLECTING = 24
const KERNEL_BYTES_BEFORE_COLLECTING = 256 * 1024 * 1024
/** With this many programs running, those of the kernel would take the place of programs still to come. */
const FULL = 64
const KERNEL_HELD_WHEN_FULL = 4
/**
 * With this many memories in all, those of the programs that run and the ended ones their Workers hold, a Worker gives back what
 * it holds before it runs the next program. That takes it some ten milliseconds, so a smaller family does not pay it.
 */
const CROWDED = 48
/** Enough to bring on a collection in an isolate that holds little else. The engine does it in steps, between other tasks. */
const ENOUGH_TO_COLLECT = 1024 * 1024 * 1024
/** Above half of the largest heap an isolate may have, where the engine collects at once: steps stand still once nothing goes on. */
const ENOUGH_TO_COLLECT_AT_ONCE = 3 * ENOUGH_TO_COLLECT

/** The pauses before a memory that could not be had is asked for again, about a second in all. */
const RETRY_MS = [5, 20, 50, 100, 200, 300, 300]

export class Reclaimer {
  readonly #ran = new WeakMap<WebAssembly.Memory, Set<GuestWorker>>()
  readonly #held = new WeakMap<GuestWorker, number>()
  /** The Workers that have run a thread and are still there, to be asked to collect when memory runs out. */
  readonly #workers = new Set<GuestWorker>()
  #ownHeld = 0
  #ownBytes = 0

  /** A thread of the program with this memory started on this Worker. */
  ran (memory: WebAssembly.Memory, worker: GuestWorker): void {
    let workers = this.#ran.get(memory)
    if (workers === undefined) this.#ran.set(memory, workers = new Set())
    workers.add(worker)
    this.#workers.add(worker)
  }

  /**
   * The Worker is given a thread next. Until that thread has left it, it can neither be asked to collect nor go on with a
   * collection it has begun: what it still holds goes first, and at once.
   */
  running (worker: GuestWorker, programs: number): void {
    if ((this.#held.get(worker) ?? 0) === 0) return
    let memories = programs
    for (const one of this.#workers) memories += this.#held.get(one) ?? 0
    if (memories >= CROWDED) this.#collect(worker, ENOUGH_TO_COLLECT_AT_ONCE)
  }

  /** The Worker was terminated, so it holds nothing. */
  gone (worker: GuestWorker): void {
    this.#workers.delete(worker)
  }

  /** No thread and no program uses this memory any more, and `programs` go on. */
  ended (memory: WebAssembly.Memory, programs: number): void {
    const workers = this.#ran.get(memory)
    if (workers === undefined) return
    this.#ran.delete(memory)
    // A thread sees another's growth when it next asks.
    memory.grow(0)
    const bytes = memory.buffer.byteLength
    const large = bytes >= WORTH_COLLECTING
    for (const worker of workers) {
      const held = (this.#held.get(worker) ?? 0) + 1
      if (large || held >= HELD_BEFORE_COLLECTING) this.#collect(worker)
      else this.#held.set(worker, held)
    }
    this.#ownBytes += bytes
    if (large || ++this.#ownHeld >= (programs < FULL ? KERNEL_HELD_BEFORE_COLLECTING : KERNEL_HELD_WHEN_FULL) || this.#ownBytes >= KERNEL_BYTES_BEFORE_COLLECTING) this.#collectHere()
  }

  #collect (worker: GuestWorker, bytes = ENOUGH_TO_COLLECT): void {
    this.#held.set(worker, 0)
    worker.postMessage({ type: 'collect', bytes })
  }

  #collectHere (): void {
    this.#ownHeld = 0
    this.#ownBytes = 0
    // In a later task, when what still names the memory here has been dropped.
    setTimeout(() => { dropBuffer(ENOUGH_TO_COLLECT_AT_ONCE) }, 0)
  }

  /**
   * What `make` returns. Where it throws, the ended memories that are still held are asked back and it is tried again:
   * a Worker that is blocked in a call collects only once its thread has left it, so this waits about a second.
   */
  async retrying<T> (make: () => T): Promise<T> {
    for (const pause of RETRY_MS) {
      try {
        return make()
      } catch {
        for (const worker of this.#workers) this.#collect(worker)
        this.#collectHere()
        await new Promise((resolve) => setTimeout(resolve, pause))
      }
    }
    return make()
  }
}
