// Threads and futexes with a real program (fixtures/threads.c): what `wasmer run` prints for the same cases, except
// that a main thread that calls pthread_exit leaves the others running, as POSIX has it, and a futex wake says
// whether it woke anyone.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('threads')

async function run (name: string): Promise<RunResult> {
  return await runProgram(program, { guestSource, args: ['threads', name] })
}

describe('a program with threads', () => {
  it.each([
    ['basic', 'sum 20 high 20000002\n'],
    ['sync', 'counter 16000 rw 4000 once 1 serial 1 turns 800 sem 6003000\n'],
    ['timed', 'cond timeout waited 1\nsem -1 timeout\nmutex timeout\n'],
    ['many', '1000 threads\n'],
    ['crowd', '64 met 2016\n'],
    ['detach', '50 detached\n'],
    ['locals', 'local 1000 destroyed 36\n'],
    ['stacks', 'depth 1500\n'],
    ['main-exit', 'main leaves\nlast thread\n'],
    ['cancel', 'cancel 0\nafter cancel\n'],
    ['grow', 'written past the old end\n']
  ])('%s', async (name, stdout) => {
    expect(await run(name)).toMatchObject({ stdout, code: 0 })
  }, 15_000)

  it('ends with the code a thread exits with while others wait', async () => {
    expect(await run('exit-thread')).toMatchObject({ stdout: 'thread exits the program\n', code: 7 })
  })

  it('ends at once while a thread only computes', async () => {
    const before = performance.now()
    expect(await run('spin-exit')).toMatchObject({ stdout: 'leaving a thread that computes\n', code: 3 })
    expect(performance.now() - before).toBeLessThan(2000)
  })

  it('answers the calls themselves as Wasmer does, but says a wake with nobody there woke nobody', async () => {
    const result = await run('calls')
    expect(result.stdout).toBe([
      'slept 1', 'join of none 0', 'done 1', 'other value 0 woken 1', 'timed out 0 woken 0', 'wake_all 0 1', ''
    ].join('\n'))
    expect(result.stderr).toBe('wake with nobody 0 0\n')
  })
})
