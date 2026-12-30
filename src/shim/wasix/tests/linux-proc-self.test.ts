// What /proc says of a running program (fixtures/linux-start-text.c, linux-proc-io.c, linux-made-names.c): the expected output is what the same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('/proc of a running program', () => {
  it.each([
    ['its arguments and environment as its memory holds them', 'linux-start-text'],
    ['what its reads and writes moved', 'linux-proc-io'],
    ['no new names, nor has a read-only /sys', 'linux-made-names']
  ])('has %s', async (_what, name) => {
    const program = fixture(name)
    const expected = readFileSync(new URL(`./fixtures/${name}-expected`, import.meta.url), 'utf8')
    const result = await runProgram(program, { guestSource, path: '/program.wasm', args: ['/program.wasm'], files: { 'program.wasm': program } })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: expected })
  }, 60_000)
})
