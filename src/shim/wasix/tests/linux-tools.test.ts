// What the everyday tools found wrong, run by a real program (fixtures/linux-tools.c). The expected text is what the same
// source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('what the everyday tools ask of files', () => {
  it('types, a link read through its own descriptor, names with a slash, and a first chdir', async () => {
    expect(await runProgram(fixture('linux-tools', 'asyncify'), { guestSource, args: ['linux-tools.wasm'] })).toEqual({ code: 0, signal: null, stderr: '', stdout: `IFTODT: 1
fifo's d_type: 1
the link's own: f
a file's own: -1 1
link of file/: -1 1
symlink to name/: -1 1
readlink file/: -1 1
rmdir ./: -1 1
before 1970: -1 500000000
chdir by name: 0
` })
  })
})
