// Numbers a program writes where it means a name, run by a real program (fixtures/linux-literals.c). The expected text is
// what the same source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('numbers written for names', () => {
  it('open, fcntl, socket and shutdown take Linux\'s', async () => {
    expect(await runProgram(fixture('linux-literals'), { guestSource, args: ['linux-literals.wasm'] })).toEqual({ code: 0, signal: null, stderr: '', stdout: `flags &3=2 reads=1 writes=1
write only reads=0
dup at 30
nonblock 1
shutdown 0: 0
reads 1 0 writes 1
shutdown 1: 0
writes -1 EPIPE
` })
  })
})
