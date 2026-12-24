// What a family of programs shares (fixtures/linux-ipc.c): System V semaphores and messages, POSIX message queues and
// named semaphores. Each expected text is what the same source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (name: string): Promise<RunResult> =>
  await runProgram(fixture('linux-ipc', 'asyncify'), { guestSource, args: ['linux-ipc.wasm', name] })

const done = (stdout: string): RunResult => ({ code: 0, signal: null, stderr: '', stdout })

describe('what programs share', () => {
  it('counts System V semaphores, undoes what an ended process took and wakes waiters on removal', async () => {
    expect(await run('semaphores')).toEqual(done('create ok 1\nagain 3\ngroup 1\nuntouched ok 0\ntaken ok 0\nundone ok 0\nwaiter 2\nremoved ok 0\n'))
  })

  it('passes System V messages by type', async () => {
    expect(await run('messages')).toEqual(done('short 7\nlowest ok 4\n1 one\nrest ok 4\n2 two\nempty 5\nfrom child ok 4\n'))
  })

  it('orders a POSIX queue by priority and tells by signal and by thread', async () => {
    expect(await run('queues')).toEqual(done('open ok 1\nnotify ok 0\nbusy 6\nfull 1\n5 3 high\n4 1 low\nsignalled 1\nthread ok 0\ncalled 9\nunlink ok 0\ngone 4\n'))
  })

  it('shares a named semaphore through fork', async () => {
    expect(await run('named')).toEqual(done('open ok 1\nsame ok 1\nempty 1\nwait ok 0\nunlink ok 0\nabsent 4\nvalue ok 1\n'))
  })
})
