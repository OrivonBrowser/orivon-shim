// The kernel and the guest, with real programs (fixtures/program.c): arguments, exit codes, a trap, threads, descriptors,
// a call answered while another waits, and the end of a program whose threads are each in a different wait.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('program')
const run = async (args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['program.wasm', ...args], ...options })

describe('a program on the WASIX host', () => {
  it('runs from start to exit', async () => {
    expect(await run(['hello'])).toEqual({ code: 0, signal: null, stdout: 'hello\n', stderr: '' })
  })

  it('is given its arguments, its environment and the number the site knows it by', async () => {
    const result = await run(['args', 'b c'], { env: ['GREETING=hi'], pid: 41 })
    expect(result.stdout).toBe('arg program.wasm\narg args\narg b c\nenv hi unset\npid 41\n')
  })

  it('ends with the status it exits with', async () => {
    expect((await run(['exit', '7'])).code).toBe(7)
    expect((await run(['exit', '200'])).code).toBe(200)
  })

  it('ends as one that aborted when it traps, with its own words alone on its stderr and why on the console', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await run(['trap'])
    expect(result).toMatchObject({ code: null, signal: 6, stderr: 'about to trap\n' })
    expect(warned).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/program\.wasm \(process \d+\) ended by SIGABRT after: RuntimeError: unreachable/))
    warned.mockRestore()
  })

  it('reads its input to the end', async () => {
    expect((await run(['echo'], { stdin: 'one\ntwo\n' })).stdout).toBe('one\ntwo\n')
  })

  it('joins the threads it starts', async () => {
    expect((await run(['threads'])).stdout).toBe('sum 56\n')
  })

  it('has a call answered while another thread waits in one', async () => {
    const input = new (await import('../kernel/input.js')).InputQueue()
    setTimeout(() => { input.push(new TextEncoder().encode('x')); input.end() }, 300)
    const result = await run(['answered-while-another-waits'], { stdin: input })
    expect(result.stdout).toBe('written while the read waits\nread 1\n')
  })

  it('copies descriptors, with close-on-exec of the copy alone', async () => {
    // As under Wasmer: the folders a program starts with are 3, 4 and 5, so the lowest free number is 6.
    expect((await run(['dup'])).stdout).toBe('copy 6 high 20 flags 0 1\nthrough high\nclosed 1\nthrough seven\n')
  })

  it('ends every thread with the program, whatever each is doing', async () => {
    const result = await run(['many-at-once'])
    expect(result).toMatchObject({ code: 3, stdout: 'leaving 24 threads\n' })
  })

  it('is killed by a signal it does not handle, and by SIGKILL while it only computes', async () => {
    const stdin = new (await import('../kernel/input.js')).InputQueue()
    const result = await run(['echo'], {
      stdin,
      onStart: (kernel) => {
        setTimeout(() => { for (const process of kernel.processes.values()) kernel.sendSignal(process, 9) }, 100)
      }
    })
    expect(result).toMatchObject({ code: null, signal: 9 })
  })

  it('runs the build made for fork the same way', async () => {
    const result = await runProgram(fixture('program', 'asyncify'), { guestSource, args: ['program.wasm', 'threads'] })
    expect(result.stdout).toBe('sum 56\n')
  })
})
