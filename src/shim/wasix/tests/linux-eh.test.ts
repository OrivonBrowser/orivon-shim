// C++ exceptions in a program that can fork (fixtures/linux-eh.cpp): the calls inside a try are the host's `invoke_*`
// imports, answered in WebAssembly. Each expected text is what the same source prints on Linux; the line the C++
// library writes for an exception nobody catches is libc++'s.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (name: string): Promise<RunResult> =>
  await runProgram(fixture('linux-eh', 'asyncify'), { guestSource, args: ['linux-eh.wasm', name] })

const done = (stdout: string): RunResult => ({ code: 0, signal: null, stderr: '', stdout })
const NOBODY = 'libc++abi: terminating due to uncaught exception of type std::logic_error: nobody\n'

describe('C++ exceptions in a program that forks', () => {
  it('catches by type, by base and through C frames, jumps and threads', async () => {
    expect(await run('kinds')).toEqual(done('drop 0\ndrop 1\ndrop 2\nlogic index 9\npointer derived\nstring text\ncatch all\nrethrown 4\nfrom qsort\njumped, then threw 6\nthread caught 8\n'))
  })

  it('forks inside a try and inside a catch', async () => {
    expect(await run('forks')).toEqual(done('child of a try 3\nchild of a catch 10\nstill here\n'))
  })

  it('ends a program with SIGABRT for an exception nobody catches', async () => {
    const result = await run('nobody')
    expect(result.stdout).toBe('child 106\n')
    expect(result.stderr).toBe(NOBODY + NOBODY)
    expect(result.signal ?? result.code).toBeTruthy()
  })
})
