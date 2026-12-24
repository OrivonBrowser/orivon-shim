// Running out of stack (fixtures/linux-stack.c): the stack lies below the data, so a recursion that goes too deep traps
// with the data untouched, and the program hears of it as SIGSEGV.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (build: 'exceptions' | 'asyncify' | 'dynamic', mode: string): Promise<RunResult> =>
  await runProgram(fixture('linux-stack', build), { guestSource, args: ['linux-stack.wasm', mode] })

describe.each(['exceptions', 'asyncify', 'dynamic'] as const)('a recursion too deep, %s', (build) => {
  it('ends by SIGSEGV', async () => {
    expect((await run(build, 'plain')).signal).toBe(11)
  }, 60_000)

  it('runs a handler on the alternate stack', async () => {
    expect(await run(build, 'handle')).toMatchObject({ code: 7, stdout: 'handled on the alternate stack, data intact\n' })
  }, 60_000)

  it('ends by SIGSEGV from another thread', async () => {
    expect((await run(build, 'thread')).signal).toBe(11)
  }, 60_000)

  it('tells of 8 MiB where the engine has the room', async () => {
    expect((await run(build, 'limit')).stdout).toBe(`${8 << 20}\n`)
  }, 60_000)
})

describe('siglongjmp out of the handler', () => {
  it('goes on, again and again, in a build with fork', async () => {
    const rounds = [1, 2, 3].map((round) => `round ${round}: back by 1, data intact 1\n`).join('')
    expect(await run('asyncify', 'jump')).toMatchObject({ code: 0, stdout: rounds })
  }, 60_000)

  it('ends by SIGSEGV in a build with exceptions, which has no stack to put back', async () => {
    expect((await run('exceptions', 'jump')).signal).toBe(11)
  }, 60_000)
})
