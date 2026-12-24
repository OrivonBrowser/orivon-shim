// Signals with real programs (fixtures/signals.c): handlers, default actions, what reaches which thread, the timers,
// and a signal from the site. What differs from Wasmer 7.6.0 here follows POSIX: an unhandled signal ends the program
// by that signal, `pthread_kill` reaches the thread it names, and the timers count nanoseconds.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { InputQueue } from '../kernel/input.js'
import type { RunningKernel } from '../kernel/kernel.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('signals')
const run = async (args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['signals.wasm', ...args], ...options })

/** Runs a program, sends it `signal` as the site does once it says it is ready, and answers how it ended. */
async function signalled (args: string[], signal: number): Promise<RunResult> {
  let kernel: RunningKernel | undefined
  let said = ''
  const result = await run(args, {
    onStart: (started) => { kernel = started },
    stdout: (data) => {
      said += new TextDecoder().decode(data)
      if (said === 'ready\n') {
        const first = kernel?.processes.values().next().value
        if (first !== undefined) kernel?.sendSignal(first, signal)
      }
    }
  })
  return { ...result, stdout: said }
}

describe('a signal a program sends itself', () => {
  it('ends the program by the signal when it has no handler, whether or not it ever called signal()', async () => {
    for (const [name, signal] of [['raise', 15], ['default-after-handler', 15], ['default-after-handler', 2]] as const) {
      const result = await run([name, String(signal)])
      expect(result, `${name} ${signal}`).toMatchObject({ code: null, signal })
      // The line a shell prints about a program a signal ended is the shell's: the program says nothing.
      expect(result.stderr).toBe('')
    }
  })

  it('does nothing for a signal whose default is nothing, before and after signal()', async () => {
    expect((await run(['raise', '17'])).stdout).toBe('before\nafter\n')
    expect((await run(['default-after-handler', '28'])).stdout).toBe('after\n')
  })

  it('ends by SIGABRT on abort()', async () => {
    expect(await run(['abort'])).toMatchObject({ code: null, signal: 6, stdout: 'aborting\n' })
  })

  it('runs a handler, honours SIG_IGN and leaves ignored defaults alone', async () => {
    expect(await run(['handled'])).toMatchObject({ code: 4, stdout: 'heard 15\ngot 1\n' })
  })

  it('answers kill as Linux does: a group reaches the caller, -1 with nobody else and a stranger are ESRCH', async () => {
    expect((await run(['kill'])).stdout).toBe('heard 10\nkill self 0 0\nheard 10\nkill 0 0 0\nkill -1 -1 71\nkill 999999 -1 71\nzero 0\ngot 2\n')
  })

  it('holds a blocked signal until it is unblocked', async () => {
    expect((await run(['blocked'])).stdout).toBe('blocked 0\nheard 10\nunblocked 1\n')
  })

  it('gives a signal to the process to its first thread, and one to a thread to that thread', async () => {
    expect((await run(['threads'])).stdout).toBe('process 1 0 0\nthread 1 1 0\n')
  })
})

describe('a signal while a program waits', () => {
  it('wakes a futex wait, which goes on after the handler', async () => {
    expect((await run(['interrupt-futex'])).stdout).toBe('heard 10\ncond timed out\n')
  })

  it('runs the handler during a read and leaves the read going', async () => {
    const stdin = new InputQueue()
    let said = ''
    const result = await run(['interrupt-read'], {
      stdin,
      stdout: (data) => {
        said += new TextDecoder().decode(data)
        if (said === 'heard 10\n') { stdin.push(new TextEncoder().encode('x')); stdin.end() }
      }
    })
    expect(result.code).toBe(0)
    expect(said).toBe('heard 10\nread 1 x\n')
  })
})

describe('the timers', () => {
  it('repeats, is cancelled by 0, fires once without repeat and is replaced by a later call', async () => {
    expect((await run(['timer'])).stdout).toBe('set 0\nrepeated yes\ncancelled yes\nonce 1\nreplaced 0\n')
  })

  it('reaches a thread that only computes at its next call', async () => {
    expect((await run(['spin'])).stdout).toBe('while computing 0\nafter a call 1\n')
  })
})

describe('a signal from the site', () => {
  it('runs the handler, which lets the program end with its own code', async () => {
    expect(await signalled(['site', '15'], 15)).toMatchObject({ code: 9, signal: null, stdout: 'ready\nheard 15\n' })
  })

  it('ends a program with no handler for it by the signal', async () => {
    expect(await signalled(['site'], 15)).toMatchObject({ code: null, signal: 15 })
    expect(await signalled(['site', '15'], 2)).toMatchObject({ code: null, signal: 2 })
  })

  it('ends a program at once on SIGKILL', async () => {
    expect(await signalled(['site', '9'], 9)).toMatchObject({ code: null, signal: 9, stdout: 'ready\n' })
  })
})
