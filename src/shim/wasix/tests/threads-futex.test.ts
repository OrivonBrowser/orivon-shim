// The futex functions a guest answers itself, over a real shared memory and a real waiting thread.

import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { E } from '../errno.js'
import { createChannel, Flag, GuestChannel, KernelChannel } from '../channel.js'
import { CpuTimes, createCpuTimes } from '../cpu-time.js'
import { futexFunctions } from '../guest/local/futex.js'
import type { Guest } from '../guest/types.js'

const WORD = 64
const OTHER = 68
const TIMEOUT = 128
const WOKEN = 160

interface Fake {
  readonly memory: WebAssembly.Memory
  readonly kernel: KernelChannel
  readonly attended: number[]
  readonly signalOnTheWay: (signal: number) => void
  readonly futex: (address: number, expected: number, timeout: number, woken: number) => number
  readonly wake: (address: number, woken: number) => number
  readonly wakeAll: (address: number, woken: number) => number
  readonly words: () => Int32Array
  readonly bytes: () => Uint8Array
}

function fake (): Fake {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true })
  const buffer = createChannel()
  const channel = new GuestChannel(buffer, () => {})
  const kernel = new KernelChannel(buffer)
  const attended: number[] = []
  // As a guest's: it takes what is flagged. `arrives` is a signal that lands just after the first look.
  let arrives: number | undefined
  const view = new GuestMemory()
  view.bind(memory)
  const guest = {
    run: { memory, cpuSlot: 0 },
    cpu: new CpuTimes(createCpuTimes()),
    memory: view,
    channel,
    // A short wait that ended late is told to the kernel.
    call: () => E.SUCCESS,
    attend: () => {
      if (channel.flags !== 0) attended.push(channel.takeSignals().length)
      if (arrives !== undefined) kernel.addSignal(arrives)
      arrives = undefined
    }
  } as unknown as Guest
  const table = futexFunctions(guest) as unknown as Record<string, (...args: number[]) => number>
  return {
    memory,
    kernel,
    attended,
    signalOnTheWay: (signal) => { arrives = signal },
    futex: table.futex_wait as Fake['futex'],
    wake: table.futex_wake as Fake['wake'],
    wakeAll: table.futex_wake_all as Fake['wakeAll'],
    words: () => new Int32Array(memory.buffer),
    bytes: () => new Uint8Array(memory.buffer)
  }
}

function timeoutOf (memory: WebAssembly.Memory, nanoseconds: bigint | undefined): void {
  const view = new DataView(memory.buffer)
  view.setUint8(TIMEOUT, nanoseconds === undefined ? 0 : 1)
  view.setBigUint64(TIMEOUT + 8, nanoseconds ?? 0n, true)
}

/** A thread that waits on a word until something notifies it, and says how its wait ended. */
async function waiter (memory: WebAssembly.Memory, at: number): Promise<{ readonly ended: Promise<string> }> {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    const words = new Int32Array(workerData.buffer)
    parentPort.postMessage('waiting')
    parentPort.postMessage(Atomics.wait(words, workerData.index, 0, 5000))
  `, { eval: true, workerData: { buffer: memory.buffer, index: at / 4 } })
  let ready: () => void
  const started = new Promise<void>((resolve) => { ready = resolve })
  const ended = new Promise<string>((resolve) => {
    worker.on('message', (message: string) => {
      if (message === 'waiting') ready()
      else resolve(message)
    })
  })
  await started
  await new Promise((resolve) => setTimeout(resolve, 50))
  return { ended }
}

describe('futex_wait', () => {
  it('answers woken at once when the word no longer holds the value', () => {
    const f = fake()
    timeoutOf(f.memory, undefined)
    f.words()[WORD / 4] = 7
    expect(f.futex(WORD, 3, TIMEOUT, WOKEN)).toBe(E.SUCCESS)
    expect(f.bytes()[WOKEN]).toBe(1)
  })

  it('answers not woken when the time runs out', () => {
    const f = fake()
    timeoutOf(f.memory, 30_000_000n)
    f.bytes()[WOKEN] = 1
    const before = performance.now()
    expect(f.futex(WORD, 0, TIMEOUT, WOKEN)).toBe(E.SUCCESS)
    expect(performance.now() - before).toBeGreaterThanOrEqual(25)
    expect(f.bytes()[WOKEN]).toBe(0)
  })

  it('waits for ever where the time is further off than the engine can add to its clock', async () => {
    const f = fake()
    timeoutOf(f.memory, 9_223_372_035_000_000_000n)
    const waker = new Worker(`
      const { workerData } = require('node:worker_threads')
      setInterval(() => { Atomics.notify(new Int32Array(workerData), ${WORD / 4}, 1) }, 100)
    `, { eval: true, workerData: f.memory.buffer })
    const before = performance.now()
    expect(f.futex(WORD, 0, TIMEOUT, WOKEN)).toBe(E.SUCCESS)
    expect(f.bytes()[WOKEN]).toBe(1)
    expect(performance.now() - before).toBeGreaterThanOrEqual(50)
    await waker.terminate()
  }, 10_000)

  it('takes what was flagged before it waits', () => {
    const f = fake()
    timeoutOf(f.memory, 10_000_000n)
    f.kernel.addSignal(2)
    expect(f.futex(WORD, 0, TIMEOUT, WOKEN)).toBe(E.SUCCESS)
    expect(f.attended).toEqual([1])
    expect(f.bytes()[WOKEN]).toBe(0)
  })

  it('returns as a spurious wake, without waiting, when a signal arrives on the way in, and takes it', () => {
    const f = fake()
    timeoutOf(f.memory, 5_000_000_000n)
    f.signalOnTheWay(2)
    const before = performance.now()
    expect(f.futex(WORD, 0, TIMEOUT, WOKEN)).toBe(E.SUCCESS)
    expect(performance.now() - before).toBeLessThan(1000)
    expect(f.bytes()[WOKEN]).toBe(1)
    expect(f.attended).toEqual([1])
    expect(f.kernel.futex).toBeUndefined()
    expect(f.kernel.hasFlag(Flag.SIGNAL)).toBe(false)
  })

  it('refuses a misaligned or out-of-bounds address', () => {
    const f = fake()
    timeoutOf(f.memory, undefined)
    expect(f.futex(WORD + 2, 0, TIMEOUT, WOKEN)).toBe(E.INVAL)
    expect(f.futex(-4, 0, TIMEOUT, WOKEN)).toBe(E.FAULT)
    expect(f.futex(WORD, 0, 65536 - 8, WOKEN)).toBe(E.FAULT)
    expect(f.futex(WORD, 0, TIMEOUT, 65536)).toBe(E.FAULT)
  })

  it('reaches a word in memory another thread grew', () => {
    const f = fake()
    timeoutOf(f.memory, undefined)
    f.memory.grow(1)
    f.words()[70000 / 4] = 1
    expect(f.futex(70000, 0, TIMEOUT, WOKEN)).toBe(E.SUCCESS)
  })
})

describe('futex_wake', () => {
  it('says whether it woke a thread', async () => {
    const f = fake()
    expect(f.wake(WORD, WOKEN)).toBe(E.SUCCESS)
    expect(f.bytes()[WOKEN]).toBe(0)
    const one = await waiter(f.memory, WORD)
    f.wake(WORD, WOKEN)
    expect(f.bytes()[WOKEN]).toBe(1)
    expect(await one.ended).toBe('ok')
  })

  it('wakes every thread on the word with futex_wake_all, and answers true with none there', async () => {
    const f = fake()
    const threads = [await waiter(f.memory, OTHER), await waiter(f.memory, OTHER)]
    expect(f.wakeAll(OTHER, WOKEN)).toBe(E.SUCCESS)
    expect(await Promise.all(threads.map(async (t) => await t.ended))).toEqual(['ok', 'ok'])
    f.bytes()[WOKEN] = 0
    f.wakeAll(OTHER, WOKEN)
    expect(f.bytes()[WOKEN]).toBe(1)
  })
})
