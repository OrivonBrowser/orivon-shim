// A null pointer in a program started with ORIVON_NULL_CHECKS=1 (fixtures/linux-null.c): SIGSEGV as on Linux, with a
// handler that may leave by siglongjmp, and one that returns ends the program after running once.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a read or write near address 0', () => {
  it('is SIGSEGV when the checks are asked for', async () => {
    const result = await runProgram(fixture('linux-null', 'exceptions'), { guestSource, env: ['ORIVON_NULL_CHECKS=1'] })
    expect(result).toMatchObject({ code: null, signal: 11, stdout: 'read 1\nwrite 2\nhandled\n' })
  }, 30_000)

  it('is memory like any other otherwise', async () => {
    const result = await runProgram(fixture('linux-null', 'exceptions'), { guestSource })
    expect(result.stdout).toContain('still here')
  }, 30_000)
})
