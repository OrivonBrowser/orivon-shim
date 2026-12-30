// Record locks and flock with a real program (fixtures/linux.c): between the descriptors and processes of one family,
// against what Linux prints for the same source (fixtures/linux-expected), and between two programs that share no kernel.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunningKernel } from '../kernel/kernel.js'
import { Lock, Locks, TO_THE_END } from '../kernel/locks.js'
import { fakeLocks, type FakeLocks } from './support/fake-locks.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = (): Uint8Array => fixture('linux', 'asyncify')
const expected = (name: string): string => readFileSync(fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)), 'utf8')

describe('the locks of one family of programs', () => {
  it('are what Linux gives for the same program', async () => {
    const result = await runProgram(program(), { guestSource, locks: fakeLocks().manager })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(expected('linux-expected'))
    expect(result.code).toBe(0)
  }, 60_000)

  it('are the same through the C library\'s own fcntl, flock and lockf', async () => {
    const bytes = fixture('libc-locks')
    const result = await runProgram(bytes, { guestSource, files: { 'self.wasm': bytes }, args: ['/self.wasm'], locks: fakeLocks().manager })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(expected('libc-locks-expected'))
    expect(result.code).toBe(0)
  }, 60_000)
})

interface Running {
  readonly ended: Promise<RunResult>
  readonly kernel: () => RunningKernel
  /** Settles once the program has written `text`. */
  says (text: string): Promise<void>
  readonly input: InputQueue
}

describe('a lock taken just after one was given back', () => {
  it('is granted although the browser lets the old one go a little later', async () => {
    const { manager } = fakeLocks()
    // A browser frees a Web Lock some time after its callback ends.
    const slow = { request: async (name: string, options: LockOptions, run: LockGrantedCallback<unknown>) => await manager.request(name, options, async (lock) => {
      try { return await run(lock) } finally { await new Promise((resolve) => setTimeout(resolve, 20)) }
    }) } as unknown as typeof manager
    const locks = new Locks(() => slow)
    const target = { identity: {}, path: '/f' }
    const owner = { pid: 1 } as never
    const call = undefined as never
    for (let round = 0; round < 3; round++) {
      await locks.setRange(call, target, { owner, type: Lock.WRITE, start: 0n, end: TO_THE_END }, false, () => true)
      await locks.setRange(call, target, { owner, type: Lock.NONE, start: 0n, end: TO_THE_END }, false, () => true)
      expect(await locks.blocking(target, { owner, type: Lock.WRITE, start: 0n, end: TO_THE_END })).toBeUndefined()
    }
  })
})

describe('two programs that share no kernel', () => {
  let dir = ''
  let locks: FakeLocks
  const running: Running[] = []

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-locks-'))
    locks = fakeLocks()
  })
  afterEach(async () => {
    for (const each of running.splice(0)) {
      each.kernel().close()
      await each.ended
    }
    rmSync(dir, { recursive: true, force: true })
  })

  function start (mode: 'hold' | 'try' | 'wait', options: Partial<RunOptions> = {}): Running {
    let text = ''
    let kernel!: RunningKernel
    const listening = new Set<() => void>()
    const input = new InputQueue()
    const ended = runProgram(program(), {
      guestSource,
      dir,
      locks: locks.manager,
      args: ['linux', mode],
      stdin: input,
      stdout: (data) => {
        text += new TextDecoder().decode(data)
        for (const listener of listening) listener()
      },
      onStart: (started) => { kernel = started },
      ...options
    }).then((result) => ({ ...result, stdout: text }))
    const made: Running = {
      ended,
      input,
      kernel: () => kernel,
      says: async (wanted) => await new Promise((resolve) => {
        const look = (): void => { if (text.includes(wanted)) { listening.delete(look); resolve() } }
        listening.add(look)
        look()
      })
    }
    running.push(made)
    return made
  }

  it('hold a file one at a time, whichever bytes and whichever kind of lock they want', async () => {
    const holder = start('hold')
    await holder.says('holds: ok')
    expect(locks.held()).toEqual(['orivon.wasix.lock:lockfile'])
    const other = await start('try').ended
    expect(other.stderr).toBe('')
    expect(other.stdout).toBe('other bytes: EAGAIN\nflock: EAGAIN\nprobe: write 100 1 by a description\n')
    holder.input.end()
    await holder.ended
    await vi.waitFor(() => { expect(locks.held()).toEqual([]) })
  })

  it('let one that waits go on when the other ends, however it ends', async () => {
    for (const way of ['ends', 'is killed'] as const) {
      const holder = start('hold')
      await holder.says('holds: ok')
      const waiter = start('wait')
      await vi.waitFor(() => { expect(locks.queued()).toBe(1) }, 20_000)
      if (way === 'ends') holder.input.end()
      else holder.kernel().close()
      const result = await waiter.ended
      expect(result.stdout).toBe('asks\nwaited: ok\n')
      await vi.waitFor(() => { expect(locks.held()).toEqual([]) })
    }
  })

  it('take back the request of one that is killed while it waits', async () => {
    const holder = start('hold')
    await holder.says('holds: ok')
    const waiter = start('wait')
    await vi.waitFor(() => { expect(locks.queued()).toBe(1) }, 20_000)
    waiter.kernel().close()
    await waiter.ended
    await vi.waitFor(() => { expect(locks.queued()).toBe(0) })
    holder.input.end()
    await holder.ended
    await vi.waitFor(() => { expect(locks.held()).toEqual([]) })
  })

  it('refuse a lock where the browser has no Web Locks to hold it under', async () => {
    const navigator = globalThis.navigator
    vi.stubGlobal('navigator', { platform: navigator.platform })
    try {
      const result = await start('wait', { locks: undefined }).ended
      expect(result.stdout).toBe('asks\nwaited: No locks available\n')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
