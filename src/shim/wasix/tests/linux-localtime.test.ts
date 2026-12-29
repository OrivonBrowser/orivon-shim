// The time zone a program asks for by name (fixtures/linux-localtime.c): the expected output is what the same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-localtime')
const expected = readFileSync(new URL('./fixtures/linux-localtime-expected', import.meta.url), 'utf8')

describe('the time zone', () => {
  it('is a link into the folder of zones', async () => {
    const result = await runProgram(program, { guestSource, args: ['linux-localtime.wasm'], machine: { timeZone: 'Europe/Rome' } })
    expect(result.stdout).toBe(expected)
  }, 60_000)
})
