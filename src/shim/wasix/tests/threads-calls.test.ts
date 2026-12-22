// The thread calls the kernel answers, against a kernel that only records what it was asked.

import { describe, expect, it } from 'vitest'
import { Errno } from '../../wasi/errno.js'
import { PathError } from '../../wasi/fds.js'
import { GuestMemory } from '../../wasi/memory.js'
import { threadsCalls } from '../kernel/calls/threads.js'
import { NEVER, type Call, type Thread, type WaitOptions } from '../kernel/types.js'

const START = 1024
const TID_AT = 512

interface Fake {
  readonly call: Call
  readonly memory: WebAssembly.Memory
  readonly started: unknown[]
  readonly ended: unknown[]
  readonly waits: Array<WaitOptions | undefined>
  readonly threads: Map<number, Thread>
  full: boolean
}

function fake (exports = [{ kind: 'function', name: 'wasi_thread_start' }]): Fake {
  const raw = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true })
  const memory = new GuestMemory()
  memory.bind(raw)
  const view = new DataView(raw.buffer)
  view.setUint32(START, 0x9000, true)
  view.setUint32(START + 56, 0x1000, true)
  const state: Fake = {
    memory: raw, started: [], ended: [], waits: [], threads: new Map(), full: false, call: undefined as unknown as Call
  }
  const call = {
    memory,
    thread: { tid: 1 },
    process: { threads: state.threads, program: { info: { exports } } },
    kernel: {
      startThread: (_process: unknown, entry: unknown) => {
        if (state.full) throw new PathError(Errno.AGAIN)
        state.started.push(entry)
        return { tid: 9 }
      },
      endThread: (thread: unknown) => { state.ended.push(thread) }
    },
    wait: async (_sources: unknown, check: () => unknown, options?: WaitOptions) => { state.waits.push(options); return check() }
  }
  return Object.assign(state, { call: call as unknown as Call })
}

const answer = async (name: string, state: Fake, ...args: Array<number | bigint>): Promise<unknown> =>
  await (threadsCalls[name] as unknown as (call: Call, ...args: Array<number | bigint>) => unknown)(state.call, ...args)

describe('starting a thread', () => {
  it('writes the number of the new thread, which starts from the struct', async () => {
    const state = fake()
    expect(await answer('thread_spawn_v2', state, START, TID_AT)).toBe(Errno.SUCCESS)
    expect(new DataView(state.memory.buffer).getUint32(TID_AT, true)).toBe(9)
    expect(state.started).toEqual([{ kind: 'thread', start: START }])
  })

  it('answers the number itself to the older import, and an errno as a negative number', async () => {
    const state = fake()
    expect(await answer('thread-spawn', state, START)).toBe(9)
    state.full = true
    expect(await answer('thread-spawn', state, START)).toBe(-Errno.AGAIN)
    expect(await answer('thread-spawn', state, 65536 - 4)).toBe(-Errno.FAULT)
  })

  it('starts nothing for a bad pointer, a stack larger than its top, or a program with no thread entry', async () => {
    const state = fake()
    await expect(answer('thread_spawn_v2', state, START, 65536)).rejects.toThrow(RangeError)
    new DataView(state.memory.buffer).setUint32(START + 56, 0x9001, true)
    await expect(answer('thread_spawn_v2', state, START, TID_AT)).rejects.toMatchObject({ errno: Errno.INVAL })
    await expect(answer('thread_spawn_v2', fake([]), START, TID_AT)).rejects.toMatchObject({ errno: Errno.NOTCAPABLE })
    expect(state.started).toEqual([])
  })
})

describe('joining, ending and sleeping', () => {
  it('joins at once a thread that is not there, and waits for one that is', async () => {
    const state = fake()
    expect(await answer('thread_join', state, 77)).toBe(Errno.SUCCESS)
    expect(state.waits).toHaveLength(0)
    state.threads.set(2, { ended: false } as unknown as Thread)
    await answer('thread_join', state, 2)
    expect(state.waits).toHaveLength(1)
  })

  it('ends the calling thread and never answers it', async () => {
    const state = fake()
    expect(await answer('thread_exit', state, 0)).toBe(NEVER)
    expect(state.ended).toEqual([state.call.thread])
  })

  it('sleeps until the time asked for, and not at all for zero', async () => {
    const state = fake()
    await answer('thread_sleep', state, 0n)
    expect(state.waits).toHaveLength(0)
    const before = performance.now()
    expect(await answer('thread_sleep', state, 40_000_000n)).toBe(Errno.SUCCESS)
    const until = state.waits[0]?.until as number
    expect(until - before).toBeGreaterThanOrEqual(40)
    expect(until - before).toBeLessThan(100)
  })
})
