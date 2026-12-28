// The record of where a memfd lies in programs' own memory (../kernel/shared/own-memory.ts), where a program maps many
// pieces or many files: the work stays in proportion.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mapOwn, OwnViews, unmapOwn } from '../kernel/shared/own-memory.js'
import { linuxShared } from '../kernel/calls/linux-shared.js'
import type { Call, Process } from '../kernel/types.js'
import { MemoryFile, type MemoryFileNode } from '../kernel/vfs/memory.js'

const PAGE = 65_536
const processOf = (pages: number): Process => ({ rawMemory: new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true }), cleanups: new Set() }) as unknown as Process
const nodeOf = (size: number): MemoryFileNode => ({ size, data: new Uint8Array(size).fill(7), written: true, opens: 1 }) as unknown as MemoryFileNode

afterEach(() => { vi.restoreAllMocks() })

describe('a memfd held in a program\'s own memory', () => {
  it('mapped in many pieces and then whole is filled in one pass over them', () => {
    const pieces = 60
    const process = processOf(1 + 3 * pieces)
    const node = nodeOf(2 * pieces * PAGE)
    // Every other page, so that what no view holds lies between them.
    for (let piece = 0; piece < pieces; piece++) expect(mapOwn(process, node, (1 + piece) * PAGE, PAGE, 2 * piece * PAGE)).toBe(0)
    const bytes = new Uint8Array(process.rawMemory.buffer)
    bytes[PAGE + 5] = 9
    expect(mapOwn(process, node, (1 + pieces) * PAGE, 2 * pieces * PAGE, 0)).toBe(0)
    const whole = bytes.slice((1 + pieces) * PAGE)
    expect(whole[5]).toBe(9)
    whole[5] = 7
    expect(whole.every((byte) => byte === 7)).toBe(true)
  }, 5_000)

  it('is not looked at again once unmapped', () => {
    const process = processOf(3)
    const first = nodeOf(PAGE)
    mapOwn(process, first, PAGE, PAGE, 0)
    unmapOwn(process, PAGE, PAGE)
    mapOwn(process, nodeOf(PAGE), PAGE, PAGE, 0)
    const looked = vi.spyOn(OwnViews.prototype, 'remove')
    unmapOwn(process, PAGE, PAGE)
    expect(looked).toHaveBeenCalledTimes(1)
  })

  it('mapped by a second program says, once, that neither sees the other\'s writes', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const node = nodeOf(PAGE)
    const [one, other] = [processOf(3), processOf(3)]
    mapOwn(one, node, PAGE, PAGE, 0)
    mapOwn(one, node, 2 * PAGE, PAGE, 0)
    expect(warned).not.toHaveBeenCalled()
    mapOwn(other, node, PAGE, PAGE, 0)
    mapOwn(other, node, 2 * PAGE, PAGE, 0)
    expect(warned).toHaveBeenCalledTimes(1)
    expect(warned.mock.calls[0]?.[0]).toContain('ORIVON_MEMFD_OWN')
  })
})

describe('the host calls that say where a memfd lies', () => {
  // 10025 and 10026 are what a program linked earlier calls; 10030 and 10031 what the C library calls now.
  it.each([[10025, 10026], [10030, 10031]])('%i maps it and %i unmaps it', (map, unmap) => {
    const process = processOf(2)
    const node = Object.assign(nodeOf(PAGE), { seals: 0 })
    const file = Object.assign(Object.create(MemoryFile.prototype) as MemoryFile, { node })
    const call = { process, fds: { need: () => ({ file }) } } as unknown as Call
    const [mapped, unmapped] = [linuxShared[map], linuxShared[unmap]] as unknown as Array<(call: Call, ...values: bigint[]) => number>
    const removed = vi.spyOn(OwnViews.prototype, 'remove')
    expect(mapped!(call, 3n, BigInt(PAGE), BigInt(PAGE), 0n)).toBe(0)
    expect(new Uint8Array(process.rawMemory.buffer)[PAGE]).toBe(7)
    expect(unmapped!(call, BigInt(PAGE), BigInt(PAGE), 0n)).toBe(0)
    expect(removed).toHaveBeenCalledTimes(1)
  })
})
