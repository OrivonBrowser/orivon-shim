// Corners the Open POSIX tests hold a host to (fixtures/fix3.c): a handler that makes a call of its own while it
// interrupts a sleep, `abort` inside a handler and out of one, and mapping a file opened for writing only.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (which: string): Promise<RunResult> =>
  await runProgram(fixture('fix3', 'asyncify'), { guestSource, args: ['fix3.wasm', which] })

describe('signals and mappings at their corners', () => {
  it('ends a sleep for a handler that writes', async () => {
    const result = await run('sleep')
    expect(result.stdout).toBe('handler\nresult=-1 short=1\n')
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
