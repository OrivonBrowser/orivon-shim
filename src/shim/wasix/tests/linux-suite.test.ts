// What public suites found, run by a real program (fixtures/linux-suite.c). The expected text is what the source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('what public suites found', () => {
  it('moves a whole file in one call', async () => {
    const result = await runProgram(fixture('linux-suite'), { guestSource, args: ['linux-suite.wasm'] })
    expect(result.stdout).toBe('write 1\nread 1\n')
  })
})
