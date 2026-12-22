// A closure prepared in one thread is called in the others (fixtures/closures.c), which a thread's own table needs the
// kernel's record for.

import esbuild from 'esbuild'
import { beforeAll, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

it('calls a closure in a thread that was running, one started after, and the thread that did not make it', async () => {
  const result = await runProgram(fixture('closures', 'dynamic'), { guestSource, args: ['closures.wasm'] })
  expect(result).toEqual({
    code: 0,
    signal: null,
    stdout: 'a thread already running: 22\nreflected there: 0 0 1 1\na thread started after: 11\nmade in a thread, called here: 23\nfreed elsewhere, used again: 1 1\n',
    stderr: ''
  })
})
