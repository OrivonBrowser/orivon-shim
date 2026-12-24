// Calls through a pointer of another type (fixtures/linux-calls.c), which Linux allows and wasm refuses: the C library
// asks the host what a callback declares and calls it so. The expected text is what the source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('callbacks of another type', () => {
  it('are called as they are declared', async () => {
    expect(await runProgram(fixture('linux-calls'), { guestSource })).toEqual({
      code: 0,
      signal: null,
      stderr: '',
      stdout: 'handlers 4\nsorted 1 3 5 9, found 9\ndestroyed 4\nthread 5\nat exit\n'
    })
  })
})
