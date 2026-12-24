// Programs that would wait for ever (fixtures/linux-waits.c).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const printed = 'child: steps 2\nparent: child 5, steps 1\nvfork: child 4\na new thread: 1\nv6only: bind 0, listen 0\n'

describe('waits that would never end', () => {
  it('forks in a context, makes a thread after vfork, and shares a port between the two wildcards', async () => {
    const result = await runProgram(fixture('linux-waits', 'asyncify'), { guestSource })
    expect(result).toEqual({ code: 0, signal: null, stderr: '', stdout: printed })
  })
})
