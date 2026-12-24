// `ioctl`, run by a real program (fixtures/linux-ioctl.c). The expected text is what the same requests answer on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('ioctl', () => {
  it('answers what every file has, and ENOTTY to the rest', async () => {
    expect(await runProgram(fixture('linux-ioctl'), { guestSource, args: ['linux-ioctl.wasm'] })).toEqual({ code: 0, signal: null, stderr: '', stdout: `empty pipe waiting: 0
pipe waiting: 5
socket waiting: 3
file waiting: 6
folder waiting: ENOTTY 1
FIONBIO on: 0
O_NONBLOCK: 1
empty read: -1 1
FIONBIO off: 0
O_NONBLOCK: 0
close on exec: 1
close on exec: 0
FIOASYNC: 0 0
unknown request: -1 1
bad descriptor: -1 1
bad pointer: -1 1
` })
  })
})
