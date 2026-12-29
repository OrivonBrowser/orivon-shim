// The addresses of a connection inside one program (fixtures/linux-stream-ends.c): the expected output is what the same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-stream-ends')
const expected = readFileSync(new URL('./fixtures/linux-stream-ends-expected', import.meta.url), 'utf8')

describe('the ends of a connection inside one program', () => {
  it('are where the client bound itself', async () => {
    const result = await runProgram(program, { guestSource })
    expect(result.stdout).toBe(expected)
  }, 60_000)
})
