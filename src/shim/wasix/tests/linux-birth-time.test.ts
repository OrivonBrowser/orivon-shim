// The birth time of a new file (fixtures/linux-birth-time.c): the expected output is what the same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-birth-time')
const expected = readFileSync(new URL('./fixtures/linux-birth-time-expected', import.meta.url), 'utf8')

describe('the time a file was made', () => {
  it('is its change time, whatever its mode', async () => {
    const result = await runProgram(program, { guestSource })
    expect(result.stdout).toBe(expected)
  }, 60_000)
})
