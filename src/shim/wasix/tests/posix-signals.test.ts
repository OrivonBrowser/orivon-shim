// Cases the Open POSIX tests hold a host to (fixtures/posix-signals.c): a signal whose handler writes while the program
// sleeps, `abort` inside a handler and out of one, and mapping a file opened for writing only.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (which: string): Promise<RunResult> =>
  await runProgram(fixture('posix-signals', 'asyncify'), { guestSource, args: ['posix-signals.wasm', which] })

describe('a signal in a sleep or a handler, and mapping a file', () => {
  // The C library turns any error of a sleep into ENOTSUP, so a handler runs and the sleep goes on, as in Wasmer.
  it('sleeps on until its time after a handler that writes', async () => {
    const result = await run('sleep')
    expect(result.stdout).toBe('handler\nresult=0 full=1\n')
  }, 25_000)

  it('goes on after a handler raises SIGABRT, and ends by the signal when a handler aborts', async () => {
    const result = await run('abort')
    expect(result.stdout).toBe('raised\nalive runs=2\nsignaled=1\n')
  })

  it('refuses to map a file that cannot be read with EACCES', async () => {
    const result = await run('mmap')
    expect(result.stdout).toBe('failed=1 eacces=1\n')
  })
})
