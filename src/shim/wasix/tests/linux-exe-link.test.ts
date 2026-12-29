// A program started through a symbolic link (fixtures/linux-exe-link.c): the expected output is what the same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('linux-exe-link')
const expected = readFileSync(new URL('./fixtures/linux-exe-link-expected', import.meta.url), 'utf8')

describe('a program started through a link', () => {
  it('is the file to /proc/self/exe and goes by the name of the link', async () => {
    const result = await runProgram(program, { guestSource, path: '/program.wasm', args: ['/program.wasm'], files: { 'program.wasm': program } })
    expect(result.stdout).toBe(expected)
  }, 60_000)
})
