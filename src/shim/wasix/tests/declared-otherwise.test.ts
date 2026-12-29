// A library that declares the functions of the program otherwise than they are is opened, and its calls are converted as those
// through a pointer are, in the thread that opens it and in one that starts later.

import esbuild from 'esbuild'
import { beforeAll, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const plugin = (from: number): string => `two ${from} 2\nnothing\n0\n${from + 1} 1 ${from}.5\n`

it('opens a library that declares the program\'s functions otherwise, and converts its calls', async () => {
  const files = { 'plugin.so': fixture('declared-otherwise', 'shared:plugin') }
  const result = await runProgram(fixture('declared-otherwise', 'dynamic'), { guestSource, files })
  expect(result).toMatchObject({ code: 0, stderr: '', stdout: `${plugin(4)}${plugin(5)}1 1.5\n` })
})
