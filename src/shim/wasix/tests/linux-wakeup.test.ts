// Waits that must end (fixtures/linux-wakeup.c): each expected text is what the same source prints on Linux. The last is
// the report a stalled program gets where one is asked for.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (mode: string): Promise<RunResult> =>
  await runProgram(fixture('linux-wakeup', 'asyncify'), { guestSource, args: ['linux-wakeup.wasm', mode] })

const done = (stdout: string): RunResult => ({ code: 0, signal: null, stderr: '', stdout })

describe('no wake is lost', () => {
  it('times out a wait whose deadline is now', async () => {
    expect(await run('deadline')).toEqual(done('deadlines that did not time out: 0\n'))
    // Three thousand waits, each of which Windows rounds up to its clock's 15 ms.
  }, 120_000)

  it('leaves the thread lock free after vfork beside other threads', async () => {
    expect(await run('vfork')).toEqual(done('vfork children that ended: 4\n'))
  }, 30_000)

  it('keeps a signal blocked while it was in flight', async () => {
    expect(await run('blocked')).toEqual(done('the signal blocked in flight was kept\n'))
  }, 30_000)

  it('runs the handler of a thread that only computed before it can be joined', async () => {
    expect(await run('thread-end')).toEqual(done('handlers that had not run when their thread was joined: 0\n'))
  }, 30_000)

  it('marks a waiter that could go on in the report of a stall', async () => {
    const stdin = new InputQueue()
    let report = ''
    const result = await runProgram(fixture('linux-wakeup', 'asyncify'), {
      guestSource,
      env: ['ORIVON_WASIX_STALL=1'],
      args: ['linux-wakeup.wasm', 'stall'],
      stdin,
      // The program waits to be told, so the report is out however late a busy computer writes it.
      stalled: (said) => {
        report += said
        stdin.push(new Uint8Array([10]))
      }
    })
    expect(result).toMatchObject({ stdout: 'woken at last\n', stderr: '' })
    expect(report).toContain('nothing has moved for 1 s')
    expect(report).toMatch(/futex 0x[0-9a-f]+ \(private\) waits while 0, now 1, .*COULD GO ON: the word has changed/)
  }, 30_000)
})
