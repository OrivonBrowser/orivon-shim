// Small writes a thread goes on from without an answer (fixtures/linux-posted.c, shared-reads.ts): the expected text is what the
// same source prints on Linux.

import { readFileSync } from 'node:fs'
import esbuild from 'esbuild'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

afterEach(() => { vi.unstubAllGlobals() })

const program = fixture('linux-posted', 'asyncify')
const expected = readFileSync(new URL('./fixtures/linux-posted-expected', import.meta.url), 'utf8')

describe('small writes to sockets, pipes and event counters', () => {
  it.each([['the first program', []], ['a program it started', ['child']]])('are there for whoever the writer told, in their order, up to the last: %s', async (_whose, args) => {
    const calls: Record<string, number> = {}
    const result = await runProgram(program, { guestSource, args: ['linux-posted', ...args], counted: (name) => { calls[name] = (calls[name] ?? 0) + 1 } })
    expect(result.stdout).toBe(expected)
    expect(result.code).toBe(0)
    // Most of them were posted: the rest would tell nothing here.
    expect(calls['fd_write, posted'] ?? 0).toBeGreaterThan(15_000)
    // Four in each of 4,500 rounds, two of which find nothing that came since the last.
    expect(calls['epoll_wait'] ?? 0).toBeLessThan(9_500)
  }, 60_000)

  it('are as they are where a message rings the kernel', async () => {
    vi.stubGlobal('Atomics', new Proxy(Atomics, { get: (target, name) => name === 'waitAsync' ? undefined : Reflect.get(target, name) }))
    expect((await runProgram(program, { guestSource })).stdout).toBe(expected)
  }, 60_000)

  it('are not lost with a program that crashes after them', async () => {
    for (const bytes of [1, 13, 14, 15, 16, 17, 18, 40]) {
      const result = await runProgram(program, { guestSource, args: ['linux-posted', String(bytes)] })
      expect(result.stdout).toBe(`a program that ended: ${'goodby'.repeat(7).slice(0, bytes)}\nthen the end: 0\n`)
      expect(result.signal).not.toBeNull()
    }
  }, 60_000)
})
