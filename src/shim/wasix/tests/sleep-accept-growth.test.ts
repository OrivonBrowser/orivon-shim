// What threaded and event-driven programs lean on (fixtures/sleep-accept-growth.c): a sleep a handler interrupts, an accept that asks not to wait
// on a listener left blocking, and a thread using memory another has only just grown.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (which: string): Promise<RunResult> =>
  await runProgram(fixture('sleep-accept-growth'), { guestSource, args: ['sleep-accept-growth.wasm', which] })

describe('sleeps, accepts and growing memory', () => {
  it('sleeps on until its time through handlers, and ends a poll on a file', async () => {
    const result = await run('sleeps')
    expect(result.stdout).toBe([
      'handler', 'handler', 'until result=0 whole=1',
      'handler', 'handler', 'for result=0 whole=1',
      'handler', 'poll result=-1 interrupted=1 early=1', 'handler', ''
    ].join('\n'))
  })

  it('answers EAGAIN to an accept that asks for a socket that does not wait', async () => {
    const result = await run('accept')
    expect(result.stdout).toBe('result=-1 again=1\n')
  })

  it('lets a thread use memory another thread has just grown', async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const result = await run('grow')
      expect(result.stderr).toBe('')
      expect(result.stdout).toBe('used=3000\n')
    }
  }, 60_000)
})
