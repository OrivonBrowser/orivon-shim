// What a thread's own side of the host holds to: contexts, vfork, signals while a program only reads the clock or retries a futex, fork while
// the memory grows, a signal handler below call_dynamic, a guest that cannot be made.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { createChannel } from '../channel.js'
import { runGuest } from '../guest/enter.js'
import { forkCalls } from '../kernel/calls/fork.js'
import type { Call } from '../kernel/types.js'
import { Snapshots } from '../guest/snapshots.js'
import type { FromGuest, RunMessage } from '../messages.js'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const run = async (what: string, build: FixtureBuild = 'exceptions'): Promise<RunResult> =>
  await runProgram(fixture('thread-side', build), { guestSource, args: ['thread-side', what] })

describe('a thread\'s own side of the host', () => {
  it('keeps each context on its own stack after one was destroyed inside call_dynamic', async () => {
    expect((await run('destroy')).stdout).toBe('wrong 0, shared 0\n')
  })

  // What `return 0` from main does is no call at all, so the child ends the program that lent it the thread.
  it.each(['exceptions', 'asyncify'] as const)('ends the program when a vfork child returns from main (%s)', async (build) => {
    expect((await run('vfork-return', build)).code).toBe(0)
  })

  it('dies by a signal that reaches it while its vfork child runs', async () => {
    expect((await run('vfork-signal')).signal).toBe(15)
  })

  it('takes a signal while the program only reads the clock', async () => {
    expect((await run('clock')).stdout).toBe('handler ran 1\n')
  })

  it('takes a signal while the program only retries a futex', async () => {
    expect((await run('futex')).stdout).toBe('handler ran 1\n')
  })

  it('runs a handler that uses setjmp below call_dynamic, and gives the stack pointer back', async () => {
    const result = await run('handler', 'asyncify')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('bad 0, handled 200\n')
  })

  it('ends as on Linux, by SIGSEGV, a program that recurses without end through an import', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await runProgram(fixture('deep-recursion'), { guestSource })
    expect(result).toEqual({ code: null, signal: 11, stdout: '', stderr: '' })
    await vi.waitFor(() => { expect(warned.mock.calls.map(String).join()).toMatch(/call stack/i) })
    warned.mockRestore()
  })

  it('says so when a guest cannot even be made', async () => {
    const posted: FromGuest[] = []
    const failing = { ...WebAssembly, Module: class { constructor () { throw new RangeError('out of memory') } } }
    const channel = createChannel()
    await runGuest({ channel, info: { types: [], imports: [] }, libraries: [], memory: new WebAssembly.Memory({ initial: 1 }) } as unknown as RunMessage, (message) => { posted.push(message) }, failing as unknown as typeof WebAssembly)
    expect(posted).toEqual([{ type: 'idle', trap: expect.objectContaining({ message: 'out of memory' }) }])
  })
})

describe('a fork', () => {
  // Another thread grows the memory between two looks at it: the second look is longer than the copy made for the first.
  it('copies what was there when it looked', async () => {
    const small = new SharedArrayBuffer(65536)
    const grown = new SharedArrayBuffer(131072)
    new Uint8Array(grown)[70000] = 1
    let looks = 0
    const process = {
      program: { info: { imports: [] } },
      rawMemory: { get buffer () { return looks++ === 0 ? small : grown } },
      signals: { ignored: new Set() }
    }
    const call = {
      memory: { bytes: () => new Uint8Array(4), u32: () => {} },
      thread: { entry: { kind: 'main' }, process },
      fds: { copy: () => ({ closeAll: async () => {} }) },
      process,
      kernel: { options: { wasm: WebAssembly }, startProcess: () => ({ pid: 2 }), withMemory: async (make: () => unknown) => make() }
    } as unknown as Call
    expect(await forkCalls.$fork_copy?.(call, 0 as never, 0 as never, 4 as never)).toBe(0)
  })
})

describe('the stacks setjmp saved', () => {
  const take = (snapshots: Snapshots, own: WebAssembly.Memory, count: number, bytes: number): void => {
    const memory = new GuestMemory()
    memory.bind(own)
    for (let i = 0; i < count; i++) snapshots.take(memory, 64, 0, { frames: new Uint8Array(bytes), globals: {}, handlers: [], loop: 0 })
  }

  it('are not searched for in a large memory while they hold little of it', () => {
    const snapshots = new Snapshots()
    take(snapshots, new WebAssembly.Memory({ initial: 256 }), 1000, 100)
    expect(snapshots.kept.size).toBe(1000)
  })

  it('are searched for once they hold a share of the memory', () => {
    const snapshots = new Snapshots()
    take(snapshots, new WebAssembly.Memory({ initial: 1 }), 200, 1000)
    expect(snapshots.kept.size).toBeLessThan(70)
  })
})
