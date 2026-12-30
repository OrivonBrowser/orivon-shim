// A thread that yields in a loop (guest/local/yields.ts): it gives its processor up while the family waits for the browser, and is
// held by nothing else. What a system does with a browser that gets no processor cannot be shown here; a Worker that is late can.

import esbuild from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { E } from '../errno.js'
import { yielding } from '../guest/local/yields.js'
import type { Guest } from '../guest/types.js'
import type { KernelProcess, KernelThread } from '../kernel/process.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

afterEach(() => { vi.restoreAllMocks() })

/** A thread on a clock of the test's, which each yield moves by `between` ms, and each question by one. */
function thread (answer: () => number): { readonly run: (ms: number, between: number) => void, readonly asked: number[] } {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const asked: number[] = []
  const yields = yielding({ call: (name: string) => { expect(name).toBe('$yield'); asked.push(now); now += 1; return answer() } } as unknown as Guest)
  return { asked, run: (ms, between) => { for (const until = now + ms; now < until; now += between) yields() } }
}

describe('a thread that yields', () => {
  it('and computes in between never asks', () => {
    const { run, asked } = thread(() => E.SUCCESS)
    run(2000, 0.05)
    expect(asked).toEqual([])
  })

  it('and does nothing else asks after a millisecond, then ever less often where nothing is on its way', () => {
    const { run, asked } = thread(() => E.SUCCESS)
    run(1000, 0.0005)
    expect(asked[0]).toBeGreaterThanOrEqual(1)
    expect(asked[0]).toBeLessThan(2)
    expect(asked.length).toBeLessThan(75)
  })

  it('asks at each yield while something is, and yields freely once it has come', () => {
    let owed = true
    const { run, asked } = thread(() => owed ? E.AGAIN : E.SUCCESS)
    run(200, 0.0005)
    // Of the first 200 ms all but the first is spent in the kernel.
    expect(asked.length).toBeGreaterThan(190)
    owed = false
    const before = asked.length
    run(200, 0.0005)
    expect(asked.length - before).toBeLessThan(25)
  })
})

describe('a program whose thread waits by yielding for one whose Worker is late', () => {
  it('leaves the processor to the browser meanwhile', async () => {
    const LATE_MS = 500
    let used: (() => number) | undefined
    let meanwhile = NaN
    const result = await runProgram(fixture('threads'), {
      guestSource: await buildGuest(esbuild),
      args: ['threads.wasm', 'spin-exit'],
      onStart: (kernel) => {
        const process = kernel.processes.get(1) as KernelProcess
        const first = [...process.threads.values()][0] as KernelThread
        used = () => process.cpu.thread(first.cpuSlot)
      },
      onWorker: (worker) => {
        const post = worker.postMessage.bind(worker)
        worker.postMessage = (message) => {
          if (message.type !== 'run' || message.entry.kind !== 'thread') { post(message); return }
          const before = used?.() ?? NaN
          setTimeout(() => { meanwhile = (used?.() ?? NaN) - before; post(message) }, LATE_MS)
        }
      }
    })
    expect(result).toMatchObject({ code: 3, stdout: 'leaving a thread that computes\n' })
    expect(meanwhile).toBeLessThan(LATE_MS / 4)
  }, 30_000)
})
