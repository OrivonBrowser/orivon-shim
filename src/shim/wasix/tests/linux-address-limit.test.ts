// What a program is told that it can address (fixtures/linux-address-limit.c): 4 GiB less a page, on a computer that holds more.

import esbuild from 'esbuild'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)
afterEach(() => { vi.unstubAllGlobals() })

it('is just under 4 GiB until the program says otherwise, and a child has its parent\'s', async () => {
  vi.stubGlobal('navigator', { deviceMemory: 16, hardwareConcurrency: 4 })
  const { code, stdout, stderr } = await runProgram(fixture('linux-address-limit'), { guestSource, args: ['linux-address-limit'] })
  expect({ code, stderr, lines: stdout.trim().split('\n') }).toEqual({
    code: 0, stderr: '', lines: ['computer: 16384 MiB', 'start: 4095 MiB', 'child: 1024 MiB', 'lifted: unlimited']
  })
}, 60_000)
