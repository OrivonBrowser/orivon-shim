// What a review of fork, threads and memory found that only the host can show (fixtures/linux-fork-review.c).

import esbuild from 'esbuild'
import { beforeAll, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

// A browser ends a computing Worker some two seconds after terminate() returns; Node ends it at once.
const LINGERS_MS = 1500

const run = async (mode: string): Promise<string> =>
  (await runProgram(fixture('linux-fork-review', 'asyncify'), { guestSource, args: ['program', mode] })).stdout

it('writes the frames of a jump from an alternate stack into the stack that was left', async () => {
  expect(await run('altstack')).toBe('jumped out of the handler\n')
}, 30_000)

it('runs a thread\'s handler while another thread\'s vfork child waits', async () => {
  expect(await run('vfork')).toBe('the handler ran during the vfork\n')
}, 30_000)

it('keeps a killed child\'s shared pages until its Worker has stopped', async () => {
  const result = await runProgram(fixture('linux-fork-review', 'asyncify'), {
    guestSource,
    args: ['program', 'killed'],
    onWorker: (worker) => {
      const end = worker.terminate.bind(worker)
      worker.terminate = () => { setTimeout(end, LINGERS_MS) }
    }
  })
  expect(result.stdout).toBe('a new mapping after the wait: its own\n')
}, 30_000)
