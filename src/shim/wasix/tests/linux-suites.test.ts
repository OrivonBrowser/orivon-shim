// What the public suites found the host answering wrongly (fixtures/linux-suites.c): the expected output is what the same
// source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-suites', 'asyncify')
const expected = readFileSync(new URL('./fixtures/linux-suites-expected', import.meta.url), 'utf8')

describe('fork in a handler and the process limit', () => {
  it('answers as Linux does', async () => {
    const result = await runProgram(program, { guestSource, args: ['linux-suites.wasm'] })
    expect(result.stdout).toBe(expected)
  }, 30_000)
})
