// What programs tried as they come asked of the host (fixtures/linux-fresh.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('the parent of the first program', () => {
  it('is there for a program that asks after it, and takes no signal', async () => {
    const result = await runProgram(fixture('linux-fresh', 'asyncify'), { guestSource, args: ['linux-fresh.wasm'], parentPid: 4321 })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: "parent 1\nsignalled 1\nchild's parent 1\n" })
  })
})
