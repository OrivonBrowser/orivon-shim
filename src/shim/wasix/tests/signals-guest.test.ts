// What a guest does with the INTR the kernel answers when a signal ends a wait: a read goes on after the handler, a
// sleep woken by a signal with nothing to do sleeps out the rest, and every other call answers the program.

import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { signalsFunctions } from '../guest/local/signals.js'
import type { Guest } from '../guest/types.js'

const INTR = 27

type Call = (...args: Array<number | bigint>) => number

/** A guest whose kernel answers each call with the next of `answers`: a result, and the signals to deliver first. */
function guestOf (answers: Array<{ result: number, signals?: number[] }>): { guest: Guest, calls: string[], memory: WebAssembly.Memory, local: (name: string) => Call } {
  const calls: string[] = []
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
  const view = new GuestMemory()
  view.bind(memory)
  const guest = {
    memory: view,
    run: { memory, tid: 1, pid: 1 },
    instance: { exports: {} },
    onSignals: (_signals: readonly number[]) => {},
    call (name: string, ...args: Array<number | bigint>): number {
      calls.push(`${name} ${args.join(' ')}`)
      const next = answers.shift() ?? { result: 0 }
      if (next.signals !== undefined) guest.onSignals(next.signals)
      return next.result
    }
  } as unknown as Guest
  const local = (name: string): Call => (signalsFunctions(guest) as Record<string, Call>)[name] as Call
  return { guest, calls, memory, local }
}

describe('a call a signal ends', () => {
  it('is made again for a read, after the handler', () => {
    const { calls, local } = guestOf([{ result: INTR, signals: [10] }, { result: 0 }])
    expect(local('fd_read')(0, 8, 1, 16)).toBe(0)
    expect(calls).toEqual(['fd_read 0 8 1 16', 'fd_read 0 8 1 16'])
  })

  it('answers INTR when nothing was delivered', () => {
    const { local } = guestOf([{ result: INTR }])
    expect(local('fd_read')(0, 8, 1, 16)).toBe(INTR)
  })

  it('sleeps out the rest after a signal nothing has to answer, and reports one a handler may need', () => {
    const harmless = guestOf([{ result: INTR, signals: [17] }, { result: 0 }])
    expect(harmless.local('thread_sleep')(1_000_000_000n)).toBe(0)
    expect(harmless.calls).toHaveLength(2)
    const left = BigInt(harmless.calls[1]?.split(' ')[1] as string)
    expect(left).toBeGreaterThan(0n)
    expect(left).toBeLessThanOrEqual(1_000_000_000n)

    const other = guestOf([{ result: INTR, signals: [10] }, { result: 0 }])
    expect(other.local('thread_sleep')(1_000_000_000n)).toBe(INTR)
    expect(other.calls).toHaveLength(1)
  })

  it('shortens a lone clock subscription while it sleeps out the rest, and puts its timeout back', () => {
    const { guest, memory, calls, local } = guestOf([{ result: INTR, signals: [28] }, { result: 0 }])
    const view = new DataView(memory.buffer)
    view.setBigUint64(24, 500_000_000n, true)
    const seen: bigint[] = []
    const call = guest.call.bind(guest)
    ;(guest as { call: Guest['call'] }).call = (name, ...args) => { seen.push(view.getBigUint64(24, true)); return call(name, ...args) }
    expect(local('poll_oneoff')(0, 100, 1, 200)).toBe(0)
    expect(calls).toHaveLength(2)
    expect(seen[0]).toBe(500_000_000n)
    expect(seen[1]).toBeLessThan(500_000_000n)
    expect(view.getBigUint64(24, true)).toBe(500_000_000n)
  })

  it('answers INTR to a poll of anything else', () => {
    const { memory, local } = guestOf([{ result: INTR, signals: [17] }])
    new DataView(memory.buffer).setUint8(8, 1)
    expect(local('poll_oneoff')(0, 100, 1, 200)).toBe(INTR)
  })
})
