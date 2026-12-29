// How many guest Workers wait ready: by what a program imports, made one after another, and kept when one has run.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS } from '../kernel/limits.js'
import { sparesFor, WorkerPool } from '../kernel/workers.js'
import type { GuestWorker } from '../messages.js'
import type { ModuleInfo } from '../module-info.js'

interface Fake extends GuestWorker { gone: boolean, ready: () => void }

function pool (): { pool: WorkerPool, made: Fake[], alive: () => number, later: () => Promise<void> } {
  const made: Fake[] = []
  const create = (): Fake => {
    const worker: Fake = {
      onmessage: null,
      onerror: null,
      gone: false,
      postMessage: () => {},
      terminate () { this.gone = true },
      ready () { this.onmessage?.({ data: { type: 'ready' } }) }
    }
    made.push(worker)
    return worker
  }
  // Each one says it is ready as soon as it is made, as far as the next task goes.
  const later = async (): Promise<void> => {
    for (let turn = 0; turn < 4 * LIMITS.idleWorkers; turn++) {
      await vi.advanceTimersByTimeAsync(1)
      made.at(-1)?.ready()
    }
  }
  return { pool: new WorkerPool(create), made, alive: () => made.filter((worker) => !worker.gone).length, later }
}

const taken = (from: WorkerPool): GuestWorker => from.take(() => {}, () => {})

const imports = (...names: string[]): ModuleInfo => ({ imports: names.map((name) => ({ kind: 'function', module: 'wasix_32v1', name })) }) as unknown as ModuleInfo

describe('the Workers kept ready', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('follow what a program imports', () => {
    expect(sparesFor(imports('fd_write', 'thread_exit', 'thread_id'))).toBe(0)
    expect(sparesFor(imports('proc_spawn3'))).toBe(1)
    expect(sparesFor(imports('proc_fork', 'thread_spawn_v2'))).toBe(5)
    expect(sparesFor(imports('thread-spawn'))).toBe(5)
  })

  it('are none beyond the first for a program that starts neither a thread nor a program', async () => {
    const { pool: one, made, later } = pool()
    taken(one)
    one.want(0)
    await later()
    expect(made).toHaveLength(1)
  })

  it('give the next thread one that has run before one whose thread never began', async () => {
    const { pool: one, later } = pool()
    const [ran, over] = [taken(one), taken(one)]
    one.want(LIMITS.idleWorkers - 2)
    one.give(ran)
    one.give(over, true)
    await later()
    expect(taken(one)).toBe(ran)
    expect(taken(one)).not.toBe(ran)
  })

  it('are made in later tasks, the next once the last is ready', async () => {
    const { pool: one, made } = pool()
    taken(one)
    one.want(LIMITS.idleWorkers)
    expect(made).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(made).toHaveLength(2)
    made[1]!.ready()
    await vi.advanceTimersByTimeAsync(1000)
    expect(made).toHaveLength(3)
    one.close()
  })

  it('serve five threads without one being made, and are filled again', async () => {
    const { pool: one, made, alive, later } = pool()
    taken(one)
    one.want(5)
    await later()
    expect(made).toHaveLength(6)
    for (let thread = 0; thread < 5; thread++) taken(one)
    expect(made).toHaveLength(6)
    await later()
    expect(alive()).toBe(11)
    one.close()
    expect(alive()).toBe(0)
  })

  it('keep the one a thread has left, and make none for one started and joined over and over', async () => {
    const { pool: one, made, alive, later } = pool()
    taken(one)
    one.want(LIMITS.idleWorkers)
    await later()
    const first = taken(one)
    one.give(first)
    expect(taken(one)).toBe(first)
    for (let round = 0; round < 20; round++) {
      one.give(first)
      taken(one)
      await later()
    }
    expect(made).toHaveLength(LIMITS.idleWorkers + 1)
    one.give(first)
    expect(alive()).toBe(LIMITS.idleWorkers + 1)
    one.close()
  })

  it('make no more after one could not load', async () => {
    const { pool: one, made } = pool()
    taken(one)
    one.want(LIMITS.idleWorkers)
    await vi.advanceTimersByTimeAsync(1)
    made[1]!.onerror?.({ message: 'no script' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(made).toHaveLength(2)
    one.close()
  })
})
