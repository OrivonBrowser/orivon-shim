// Closures in a program linked statically with libffi (fixtures/closures-static.c): what Linux prints for it.

import esbuild from 'esbuild'
import { beforeAll, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const threads = ['made 1', 'running thread calls 11', 'its closure 42', 'thread started after 43']

it.each([
  ['exceptions', []],
  ['asyncify', ['child 15 45 105', 'parent 16 exit 0']]
] as const)('makes them in any thread of the %s build', async (build, forked) => {
  const result = await runProgram(fixture('closures-static', build), { guestSource, args: ['closures-static'] })
  expect(result.stderr).toBe('')
  expect(result.stdout).toBe([...threads, ...forked, ''].join('\n'))
  expect(result.code).toBe(0)
})
