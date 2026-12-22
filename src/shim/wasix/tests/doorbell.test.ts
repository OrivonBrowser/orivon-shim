// The kernel hears every call of every thread: eight threads calling as fast as they can, over a wait on a word of each
// channel and over a message where there is no `Atomics.waitAsync`. A program that cannot be given memory fails to
// start, and the kernel goes on.

import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { E } from '../errno.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('program')
const options = (args: string[], more: Partial<RunOptions> = {}): RunOptions => ({ guestSource, args: ['program', ...args], ...more })

/** A namespace whose memory runs out, as a browser's does at about 124 shared memories. */
function withoutMemory (full: () => boolean): typeof WebAssembly {
  const Memory = function (description: WebAssembly.MemoryDescriptor): WebAssembly.Memory {
    if (full()) throw new RangeError('WebAssembly.Memory(): could not allocate memory')
    return new WebAssembly.Memory(description)
  }
  return new Proxy(WebAssembly, { get: (target, name) => name === 'Memory' ? Memory : Reflect.get(target, name) })
}

describe('the doorbell', () => {
  // Enough to meet every order of ring and wait, and few enough for a loaded runner, where one call takes a hundred times
  // as long. `calls` with no number makes 100,000 each: the longer run is `node scripts/wasix-run.mjs` on the same fixture.
  it('loses no call of eight threads that call as fast as they can', async () => {
    expect((await runProgram(program, options(['calls', '2000']))).stdout).toBe('answered 16000\n')
  }, 120_000)

  describe('without Atomics.waitAsync', () => {
    beforeAll(() => { vi.stubGlobal('Atomics', new Proxy(Atomics, { get: (target, name) => name === 'waitAsync' ? undefined : Reflect.get(target, name) })) })
    afterAll(() => { vi.unstubAllGlobals() })

    it('is told of calls by message', async () => {
      expect((await runProgram(program, options(['threads']))).stdout).toBe('sum 56\n')
    })
  })
})

describe('a program with no memory left for it', () => {
  it('fails to start with ENOMEM', async () => {
    await expect(runProgram(program, options(['hello'], { wasm: withoutMemory(() => true) }))).rejects.toMatchObject({ errno: E.NOMEM })
  })

  it('is refused to a running program without harm to it', async () => {
    let full = false
    let refused: unknown
    let after = 0
    const result = await runProgram(program, options(['threads'], {
      wasm: withoutMemory(() => full),
      onStart: (kernel) => {
        full = true
        const first = kernel.processes.values().next().value!
        try {
          kernel.startProcess({ program: first.program, args: [], env: [], cwd: '/', fds: first.fds.copy(), parent: first })
        } catch (error) {
          refused = error
        }
        after = kernel.processes.size
      }
    }))
    expect(refused).toMatchObject({ errno: E.NOMEM })
    expect(after).toBe(1)
    expect(result).toMatchObject({ code: 0, stdout: 'sum 56\n' })
  })
})
