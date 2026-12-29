// What a listing says each name is (fixtures/linux-listed-kinds.c): the expected output is what the same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a listing', () => {
  it('says of each name what kind it is, a socket among them', async () => {
    const name = 'linux-listed-kinds'
    const program = fixture(name)
    const expected = readFileSync(new URL(`./fixtures/${name}-expected`, import.meta.url), 'utf8')
    const result = await runProgram(program, { guestSource, path: '/program.wasm', args: ['/program.wasm'], files: { 'program.wasm': program } })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: expected })
  }, 60_000)
})
