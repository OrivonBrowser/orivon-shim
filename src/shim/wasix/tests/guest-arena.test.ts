// What the guest answers itself (guest/local/) reaches shared memory: a pointer in the arena is a pointer like any other.

import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { ARENA } from '../arena/layout.js'
import { createChannel } from '../channel.js'
import { E } from '../errno.js'
import { createGuest } from '../guest/guest.js'
import { clocksFunctions } from '../guest/local/clocks.js'
import { futexFunctions } from '../guest/local/futex.js'
import { Snapshots } from '../guest/snapshots.js'
import { Budget, stringArray } from '../kernel/programs/arguments.js'
import type { Run } from '../messages.js'

const AT = ARENA + 0x100

function memories (): { memory: WebAssembly.Memory, arena: WebAssembly.Memory } {
  return {
    memory: new WebAssembly.Memory({ initial: 1, maximum: ARENA / 65536, shared: true }),
    arena: new WebAssembly.Memory({ initial: 1, maximum: 16, shared: true })
  }
}

function guestOf (): { guest: ReturnType<typeof createGuest>, arena: WebAssembly.Memory } {
  const { memory, arena } = memories()
  const run = { channel: createChannel(), memory, arena, clockOffsets: new SharedArrayBuffer(32), startedAt: 0 }
  return { guest: createGuest(run as unknown as Run, () => {}, WebAssembly), arena }
}

type Local = (...args: Array<number | bigint>) => number

describe('a call the guest answers, given a pointer into shared memory', () => {
  it('writes random bytes, the time and the resolution of a clock there', () => {
    const { guest, arena } = guestOf()
    const calls = clocksFunctions(guest) as unknown as Record<string, Local>
    expect(calls['random_get']?.(AT | 0, 64)).toBe(0)
    expect(new Uint8Array(arena.buffer, 0x100, 64).some((byte) => byte !== 0)).toBe(true)
    expect(calls['clock_time_get']?.(0, 1n, AT | 0)).toBe(0)
    expect(new DataView(arena.buffer).getBigUint64(0x100, true) > 0n).toBe(true)
    expect(calls['clock_res_get']?.(0, (AT + 8) | 0)).toBe(0)
    expect(new DataView(arena.buffer).getBigUint64(0x108, true)).toBe(1n)
  })

  it('reads a futex timeout there and writes the woken flag there', () => {
    const { guest, arena } = guestOf()
    const calls = futexFunctions(guest) as unknown as Record<string, Local>
    const view = new DataView(arena.buffer)
    view.setUint8(0x200, 1)
    // Longer than the waits a thread tells its kernel of when they end late: there is no kernel here to answer.
    view.setBigUint64(0x208, 40_000_000n, true)
    expect(calls['futex_wait']?.(AT | 0, 0, (ARENA + 0x200) | 0, (ARENA + 0x300) | 0)).toBe(0)
    expect(view.getUint8(0x300)).toBe(0)
    view.setUint8(0x300, 9)
    expect(calls['futex_wake']?.(AT | 0, (ARENA + 0x300) | 0)).toBe(0)
    expect(view.getUint8(0x300)).toBe(0)
    expect(calls['futex_wake']?.(AT | 0, 0xfffffff0 | 0)).toBe(E.FAULT)
  })

  it('keeps a jmp_buf there, and finds it when it looks for what is still held', () => {
    const { memory: own, arena } = memories()
    const memory = new GuestMemory()
    memory.bind(own)
    memory.bindUpper(arena, ARENA)
    const snapshots = new Snapshots()
    const snapshot = { frames: new Uint8Array(1000), globals: {}, handlers: [], loop: 0 }
    snapshots.take(memory, AT, 0, snapshot)
    // Enough more, over one place in own memory, that the table is searched and drops what nothing names.
    for (let index = 0; index < 500; index++) snapshots.take(memory, 64, 0, snapshot)
    expect(snapshots.kept.size).toBeLessThan(400)
    expect(snapshots.find(memory, AT)).toBe(snapshot)
  })

  it('reads an argument list and its strings there, as the kernel does for exec', () => {
    const { memory: own, arena } = memories()
    const memory = new GuestMemory()
    memory.bind(own)
    memory.bindUpper(arena, ARENA)
    new Uint8Array(arena.buffer).set(new TextEncoder().encode('hi\0'), 0x400)
    memory.u32(64, ARENA + 0x400)
    expect(stringArray(memory, 64, 1, new Budget())).toEqual(['hi'])
  })
})
