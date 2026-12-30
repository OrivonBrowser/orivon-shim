// The channel between a thread and the kernel, with a real second thread at the guest's end: it blocks in Atomics.wait as
// a guest does, so these tests are the kernel. The thread's script is channel.ts itself, bundled by esbuild.

import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { buildSync } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'
import { createChannel, DATA_BYTES, Flag, GuestChannel, KernelChannel, type PendingCall } from '../channel.js'

// The guest runs what it is told: `calls` makes each call in turn and posts what it got; `signals` spins as a program
// that computes does, taking signals whenever the flag says so and counting each in shared memory.
const GUEST = `
import { parentPort, workerData } from 'node:worker_threads'
import { Flag, GuestChannel } from './channel.js'

const { buffer, mode, calls, shared } = workerData
const channel = new GuestChannel(buffer, () => parentPort.postMessage({ ring: true }))
if (mode === 'calls') {
  for (const [name, args] of calls) {
    const result = channel.call(name, args)
    parentPort.postMessage({ result, data: channel.answerData(), flags: channel.flags })
  }
} else {
  const counts = new Int32Array(shared)
  parentPort.postMessage({ ready: true })
  while (Atomics.load(counts, 0) === 0) {
    if ((channel.flags & Flag.SIGNAL) === 0) continue
    for (const signal of channel.takeSignals()) Atomics.add(counts, signal, 1)
  }
}
`

const script = buildSync({
  stdin: { contents: GUEST, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false
}).outputFiles[0]?.text as string

const workers: Worker[] = []
afterEach(async () => { await Promise.all(workers.splice(0).map(async (worker) => await worker.terminate())) })

interface Answered { readonly result: number, readonly data: Uint8Array, readonly flags: number }

/** Starts a guest that makes `calls`; `serve` answers each as it arrives. Returns what the guest got back. */
async function run (
  calls: ReadonlyArray<readonly [string, ReadonlyArray<number | bigint>]>,
  serve: (kernel: KernelChannel, call: PendingCall, index: number) => void
): Promise<Answered[]> {
  const buffer = createChannel()
  const kernel = new KernelChannel(buffer)
  const worker = new Worker(script, { eval: true, workerData: { buffer, mode: 'calls', calls } })
  workers.push(worker)
  const answered: Answered[] = []
  let served = 0
  await new Promise<void>((resolve, reject) => {
    worker.on('error', reject)
    worker.on('message', (message: Answered | { ring: true }) => {
      try {
        if ('ring' in message) {
          const call = kernel.read()
          if (call === undefined) throw new Error('a ring with no call')
          serve(kernel, call, served++)
          return
        }
        answered.push(message)
        if (answered.length === calls.length) resolve()
      } catch (error) {
        reject(error as Error)
      }
    })
  })
  return answered
}

describe('a call across two threads', () => {
  it('carries i32 and i64 arguments to the kernel and its result back', async () => {
    const calls = [
      ['fd_seek', [3, -(2n ** 62n) - 5n, 1, 0x1000]],
      // A pointer above 2^31 crosses as the same 32 bits, read signed.
      ['fd_pread', [-1, 0x80000000, 0xffffffff, 2n ** 63n - 1n, 7]],
      ['proc_spawn3', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]],
      ['sched_yield', []]
    ] as const
    const seen: PendingCall[] = []
    const answered = await run(calls, (kernel, call, index) => {
      seen.push(call)
      kernel.answer(40 + index)
    })
    expect(seen).toEqual([
      { name: 'fd_seek', args: [3, -(2n ** 62n) - 5n, 1, 0x1000] },
      { name: 'fd_pread', args: [-1, -0x80000000, -1, 2n ** 63n - 1n, 7] },
      { name: 'proc_spawn3', args: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] },
      { name: 'sched_yield', args: [] }
    ])
    expect(answered.map((answer) => answer.result)).toEqual([40, 41, 42, 43])
  })

  it('keeps the thread blocked until the answer, and shows it the flags raised meanwhile', async () => {
    let answeredAt = 0
    let got = 0
    const answered = await run([['thread_sleep', [1n]]], (kernel) => {
      setTimeout(() => {
        kernel.raiseFlag(Flag.LINK)
        answeredAt = performance.now()
        kernel.answer(27)
      }, 50)
    }).then((value) => { got = performance.now(); return value })
    expect(answered[0]).toMatchObject({ result: 27, flags: Flag.LINK })
    expect(answeredAt).toBeGreaterThan(0)
    expect(got).toBeGreaterThanOrEqual(answeredAt)
  })

  it('carries bytes with an answer, up to DATA_BYTES, and none with the next that has none', async () => {
    const full = Uint8Array.from({ length: DATA_BYTES }, (_, index) => index % 251)
    const sends = [Uint8Array.of(1, 2, 3), undefined, full, new Uint8Array(0)]
    const answered = await run(sends.map(() => ['sched_yield', []] as const), (kernel, _, index) => kernel.answer(0, sends[index]))
    expect(answered.map((answer) => answer.data)).toEqual([Uint8Array.of(1, 2, 3), new Uint8Array(0), full, new Uint8Array(0)])
  })

  it('refuses an answer too large without ending the call', async () => {
    const answered = await run([['sched_yield', []]], (kernel) => {
      expect(() => kernel.answer(0, new Uint8Array(DATA_BYTES + 1))).toThrow(RangeError)
      expect(kernel.read()?.name).toBe('sched_yield')
      kernel.answer(61)
    })
    expect(answered[0]).toMatchObject({ result: 61, data: new Uint8Array(0) })
  })

  it('has no call to read before one is written or after it is answered', async () => {
    const buffer = createChannel()
    expect(new KernelChannel(buffer).read()).toBeUndefined()
    await run([['sched_yield', []]], (kernel) => {
      kernel.answer(0)
      expect(kernel.read()).toBeUndefined()
    })
  })
})

describe('a write the thread goes on from', () => {
  it('is no call it waits in, is begun once, and leaves room for the next once it is answered', () => {
    const buffer = createChannel()
    const kernel = new KernelChannel(buffer)
    const guest = new GuestChannel(buffer, () => {})
    const post = (write: number): void => {
      let counted = false
      guest.post(7, 3, write, (into) => { into.set([write, 2, 3]) }, () => {
        // Whoever hears of it finds it.
        counted = kernel.posted()?.write === write
      })
      expect(counted).toBe(true)
    }
    post(1)
    expect([kernel.read(), kernel.take()]).toEqual([undefined, undefined])
    expect(kernel.takePosted()).toEqual({ place: 7, write: 1, data: Uint8Array.of(1, 2, 3) })
    // To do it may end the program, which does what is posted first.
    expect([kernel.posted(), kernel.takePosted(), kernel.take()]).toEqual([undefined, undefined, undefined])
    kernel.answer(0)
    expect(kernel.posted()).toBeUndefined()
    post(2)
    expect(kernel.takePosted()?.write).toBe(2)
  })
})

describe('signals and flags', () => {
  const ends = (): { guest: GuestChannel, kernel: KernelChannel } => {
    const buffer = createChannel()
    return { guest: new GuestChannel(buffer, () => {}), kernel: new KernelChannel(buffer) }
  }

  it('takes every pending signal once, lowest first, and leaves the other flags', () => {
    const { guest, kernel } = ends()
    for (const signal of [64, 32, 2, 31, 1, 33, 2]) kernel.addSignal(signal)
    kernel.raiseFlag(Flag.END)
    expect(guest.flags).toBe(Flag.SIGNAL | Flag.END)
    expect(guest.takeSignals()).toEqual([1, 2, 31, 32, 33, 64])
    expect(guest.flags).toBe(Flag.END)
    expect(guest.takeSignals()).toEqual([])
    guest.clearFlag(Flag.END)
    expect(guest.flags).toBe(0)
    expect(kernel.hasFlag(Flag.END)).toBe(false)
  })

  // The kernel marks a signal and raises the flag in two steps: a thread may take it in between, and the flag that
  // follows stands for nothing. A call that waits must not end with EINTR for it.
  it('counts a signal as pending only while it is not taken', () => {
    const { guest, kernel } = ends()
    kernel.addSignal(10)
    expect(kernel.hasFlag(Flag.SIGNAL)).toBe(true)
    expect(guest.takeSignals()).toEqual([10])
    kernel.raiseFlag(Flag.SIGNAL)
    expect(kernel.hasFlag(Flag.SIGNAL)).toBe(false)
  })

  it('says which futex the thread waits on, at any 32-bit address', () => {
    const { guest, kernel } = ends()
    expect(kernel.futex).toBeUndefined()
    for (const address of [0, 16, 0x80000000, 0xfffffffc]) {
      guest.waitingOn(address)
      expect(kernel.futex).toBe(address)
    }
    guest.waitingOn(undefined)
    expect(kernel.futex).toBeUndefined()
  })

  // The second signal of a round lands while the thread may still be taking the first. Nothing else is sent until both
  // are counted, so one left pending with the flag down stays there and the round never ends.
  it('loses none of the signals added while the thread takes signals, over 100,000 rounds', async () => {
    const buffer = createChannel()
    const kernel = new KernelChannel(buffer)
    const shared = new SharedArrayBuffer(64 * 4)
    const counts = new Int32Array(shared)
    const worker = new Worker(script, { eval: true, workerData: { buffer, mode: 'signals', shared } })
    workers.push(worker)
    await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })

    const rounds = 100_000
    let lost: number | undefined
    for (let round = 1; round <= rounds && lost === undefined; round++) {
      // Each round has its own: a signal left pending stands still for ever, a busy computer only makes rounds slow.
      const deadline = Date.now() + 10_000
      kernel.addSignal(2)
      // A pause of changing length moves the second signal across the taking of the first.
      for (let spin = round % 64; spin > 0; spin--) Atomics.load(counts, 0)
      kernel.addSignal(40)
      for (let spins = 0; Atomics.load(counts, 40) < round || Atomics.load(counts, 2) < round; spins++) {
        if ((spins & 0xffff) === 0xffff && Date.now() > deadline) { lost = round; break }
      }
    }
    Atomics.store(counts, 0, 1)
    expect(lost).toBeUndefined()
    expect([counts[2], counts[40]]).toEqual([rounds, rounds])
  }, 600_000)
})
