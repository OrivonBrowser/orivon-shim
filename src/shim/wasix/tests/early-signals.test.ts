// Signals sent to a child the moment it is made, before its C library has registered its handlers again
// (fixtures/fork.c and fixtures/linux-programs.c). The signal is sent as the fork is answered, which is before the
// kernel serves any call of the child's.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { jobOf } from '../kernel/jobs/groups.js'
import type { RunningKernel } from '../kernel/kernel.js'
import { threadSignals } from '../kernel/signal-state.js'
import type { Process } from '../kernel/types.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

/** Runs a fixture, and calls `made` on the first child that `call` makes. */
async function run (
  name: 'fork' | 'linux-programs', mode: string, call: RegExp, made: (kernel: RunningKernel, child: Process) => void
): Promise<RunResult> {
  const program = fixture(name, 'asyncify')
  let kernel: RunningKernel
  let done = false
  return await runProgram(program, {
    guestSource,
    args: ['/program.wasm', mode, '/program.wasm'],
    files: { 'program.wasm': program },
    onStart: (started) => { kernel = started },
    trace: (line) => {
      if (done || !call.test(line)) return
      done = true
      made(kernel, [...kernel.processes.values()].at(-1)!)
    }
  })
}

const sends = (...signals: number[]) => (kernel: RunningKernel, child: Process): void => {
  for (const signal of signals) kernel.sendSignal(child, signal)
}

const FORK = /\$fork_copy\(/
const VFORK = /(\$fork_borrow|proc_fork_env)\(/
/** What `fork-handlers` writes when its child takes SIGUSR1 and SIGTERM, and when a signal ends the child. */
const HEARD = 'handler\nhandler\nchild heard 2\nexited 1 code 2\n'
const ENDED = 'exited 0 code 0\n'

describe('a signal that comes right after a fork', () => {
  it('runs the handler the child has from its parent, once for each', async () => {
    expect((await run('fork', 'fork-handlers', FORK, sends(10, 15, 10))).stdout).toBe(HEARD)
  }, 20_000)

  it('ends a child that has no handler for it', async () => {
    expect((await run('fork', 'fork-handlers', FORK, sends(1))).stdout).toBe(ENDED)
  }, 20_000)

  it('ends the child at once when it is SIGKILL, whatever waits', async () => {
    expect((await run('fork', 'fork-handlers', FORK, sends(10, 9))).stdout).toBe(ENDED)
  }, 20_000)

  it('stops the child at once when it is SIGSTOP', async () => {
    let stopped = 0
    const result = await run('fork', 'fork-handlers', FORK, (kernel, child) => {
      kernel.sendSignal(child, 19)
      stopped = jobOf(child).stopped
      kernel.sendSignal(child, 18)
    })
    expect(stopped).toBe(19)
    expect(result.stdout).toBe(HEARD)
  }, 20_000)

  it('is dropped by a child that ignores it', async () => {
    const result = await run('fork', 'fork-handlers', FORK, (kernel, child) => {
      jobOf(child).signals.ignored |= 1
      kernel.sendSignal(child, 1)
    })
    expect(result.stdout).toBe(HEARD)
  }, 20_000)

  it('arrives in the order sent, each real-time one for itself, at the first call after the registration', async () => {
    const program = fixture('linux-programs', 'asyncify')
    let kernel: RunningKernel
    let child: Process | undefined
    let queued: Array<number | undefined> | undefined
    await runProgram(program, {
      guestSource,
      args: ['/program.wasm', 'stopped-queue'],
      files: { 'program.wasm': program },
      onStart: (started) => { kernel = started },
      trace: (line) => {
        if (child === undefined && FORK.test(line)) {
          child = [...kernel.processes.values()].at(-1)!
          for (const value of [9, 8]) kernel.sendSignal(child, 35, undefined, { signal: 35, code: -1, value })
          return
        }
        // The child's first call of its own, answered: what was held is now on its thread and not yet asked about.
        if (child === undefined || queued !== undefined || !line.startsWith(`[${child.pid}:`) || line.includes('callback_signal')) return
        queued = [...child.threads.values()].flatMap((thread) => threadSignals(thread).delivering.map((info) => info.value))
      }
    })
    expect(queued).toEqual([9, 8])
  }, 20_000)

  it('stays pending over an exec, for the new program\'s default action', async () => {
    // A real-time signal: what a program does with one is its own to say, so it waits for the library.
    const result = await run('linux-programs', 'ignore', FORK, sends(35))
    expect(result.stdout).toContain('child: killed by 35\n')
  }, 20_000)

  it('runs the handler a vfork child shares with its parent before its exec', async () => {
    // The child takes it at once, so the program it becomes runs; the helper then signals the parent.
    const result = await run('linux-programs', 'trapped-loading', VFORK, sends(15))
    expect(result.stdout).toBe('command: exit 0\nsender: exit 0\ntrap ran for 15\n')
  }, 20_000)
})
