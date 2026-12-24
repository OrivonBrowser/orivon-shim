// What threaded and event-driven programs lean on (fixtures/sleep-accept-growth.c): a sleep a handler interrupts, an accept that asks not to wait
// on a listener left blocking, and a thread using memory another has only just grown.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const run = async (which: string): Promise<RunResult> =>
  await runProgram(fixture('sleep-accept-growth'), { guestSource, args: ['sleep-accept-growth.wasm', which] })

describe('sleeps, accepts and growing memory', () => {
  it('ends a sleep and a poll on a file with EINTR when a handler runs', async () => {
    const result = await run('sleeps')
    expect(result.stdout).toBe([
      // Each sleep ends at its first signal, with EINTR (27 here) from clock_nanosleep and -1 from nanosleep.
      'handler', 'until result=27 whole=0',
      'handler', 'handler', 'for result=-1 whole=0',
      'handler', 'handler', 'poll result=-1 interrupted=1 early=1', 'handler', ''
    ].join('\n'))
  })

  it('gives accept4\'s SOCK_NONBLOCK to the new socket, and answers EAGAIN only on a listener that does not wait', async () => {
    const result = await run('accept')
    expect(result.stdout).toBe('taken=1 nonblocking=1\nresult=-1 again=1\n')
  })

  it('lets a thread use memory another thread has just grown', async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const result = await run('grow')
      expect(result.stderr).toBe('')
      expect(result.stdout).toBe('used=3000\n')
    }
  }, 60_000)
})
