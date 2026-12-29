// How a program ends by a signal that not every thread blocks (fixtures/linux-signal-ends.c): the expected output is what
// the same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-signal-ends')
const expected = readFileSync(new URL('./fixtures/linux-signal-ends-expected', import.meta.url), 'utf8')

describe('a signal that ends a program', () => {
  it('ends it where one thread blocks it, and where its handler raises it again', async () => {
    const result = await runProgram(program, { guestSource, args: ['/program.wasm'], files: { 'program.wasm': program } })
    expect(result.stdout).toBe(expected)
  }, 60_000)
})
