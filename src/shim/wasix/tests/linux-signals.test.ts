// Signals, timers and cancellation as Linux answers them (fixtures/linux-signals.c): the expected output is what the
// same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-signals')
const expected = readFileSync(new URL('./fixtures/linux-signals-expected', import.meta.url), 'utf8')

describe('signals, timers and cancellation', () => {
  it('answers as Linux does', async () => {
    const result = await runProgram(program, { guestSource, args: ['linux-signals.wasm'] })
    expect(result.stdout).toBe(expected)
  }, 30_000)
})
