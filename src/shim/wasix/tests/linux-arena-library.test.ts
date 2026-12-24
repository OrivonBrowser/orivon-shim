// A library of a program that shares memory (fixtures/linux-arena-library.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a library of a program that shares memory', () => {
  it('reaches shared memory in a thread started after it was loaded', async () => {
    const files = { 'bump.so': fixture('linux-arena-library', 'shared:bump') }
    const result = await runProgram(fixture('linux-arena-library', 'dynamic'), { guestSource, files })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: 'first thread: 1\nnew thread: 2\n' })
  })
})
