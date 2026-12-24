// A thread that only computes, in a program started with ORIVON_PREEMPT=1 (fixtures/linux-preempt.c): its signals
// reach it at the head of its loops, in the build with exceptions and in the one with asyncify.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const SAW = 'returned into the loop\njumped out of the loop\njumped out of the loop\nrecursion 1 1\ncancelled 1\n'

describe('signals to a thread that only computes', () => {
  for (const build of ['exceptions', 'asyncify'] as const) {
    it(`are taken in its loops (${build})`, async () => {
      const result = await runProgram(fixture('linux-preempt', build), { guestSource, env: ['ORIVON_PREEMPT=1'] })
      expect(result).toMatchObject({ code: 0, signal: null, stdout: SAW })
    }, 60_000)
  }
})
