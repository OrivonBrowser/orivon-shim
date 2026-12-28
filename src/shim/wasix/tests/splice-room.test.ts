// `splice` and `tee` into a pipe move what it has room for and answer that count, as Linux does.

import { describe, expect, it } from 'vitest'
import { linuxMoving } from '../kernel/calls/linux-moving.js'
import type { PipeEnd } from '../kernel/waiting/pipe.js'
import { createPipe } from '../kernel/waiting/pipe.js'
import { FifoNode, openFifo } from '../kernel/vfs/fifo.js'
import { host, settled, testCall, type TestCall } from './support/kernel-call.js'

const NONBLOCK = 2n
const CAPACITY = 65_536
const HELD = 20_000
const ROOM = CAPACITY - HELD

function pipe (call: TestCall): { from: number, to: number, out: PipeEnd & { read: (call: TestCall, max: number) => Promise<Uint8Array> } } {
  const [reading, writing] = createPipe()
  return { from: call.fds.add(reading), to: call.fds.add(writing), out: writing as never }
}

const fill = async (call: TestCall, fd: number, length: number): Promise<number> =>
  await call.fds.need(fd).file.write(call, new Uint8Array(length))

const splice = async (call: TestCall, from: number, to: number, flags: bigint): Promise<number> =>
  await host(linuxMoving[76])(call, BigInt(from), 0n, BigInt(to), 0n, BigInt(CAPACITY), flags) as number

describe('moving into a pipe with less room than asked', () => {
  for (const [how, flags] of [['told not to wait', NONBLOCK], ['left to wait', 0n]] as const) {
    it(`splices from a pipe what fits, ${how}, and leaves the rest`, async () => {
      const call = testCall()
      const source = pipe(call)
      const target = pipe(call)
      await fill(call, source.to, CAPACITY)
      await fill(call, target.to, HELD)
      const moved = splice(call, source.from, target.to, flags)
      expect(await settled(moved)).toBe(true)
      expect(await moved).toBe(ROOM)
      expect(source.out.room).toBe(ROOM)
      expect(target.out.room).toBe(0)
    })
  }

  it('splices from a file what fits, and moves the file\'s position by that', async () => {
    const call = testCall()
    const name = call.place(2)
    call.memory.bytes(name, 2).set([0x66, 0])
    const file = await host(linuxMoving[279])(call, BigInt(name), 0n) as number
    const opened = call.fds.need(file).file as unknown as { writeAt: (offset: number, data: Uint8Array) => Promise<number>, tell: () => number }
    await opened.writeAt(0, new Uint8Array(CAPACITY))
    const target = pipe(call)
    await fill(call, target.to, HELD)
    const moved = splice(call, file, target.to, 0n)
    expect(await settled(moved)).toBe(true)
    expect(await moved).toBe(ROOM)
    expect(opened.tell()).toBe(ROOM)
  })

  it('splices what fits into a named pipe as into any', async () => {
    const call = testCall()
    const source = pipe(call)
    const node = new FifoNode()
    const reading = await openFifo(node, call, true, false, 4)
    const writing = await openFifo(node, call, false, true, 0)
    const target = call.fds.add(writing)
    call.fds.add(reading)
    await fill(call, source.to, CAPACITY)
    await fill(call, target, HELD)
    const moved = splice(call, source.from, target, 0n)
    expect(await settled(moved)).toBe(true)
    expect(await moved).toBe(ROOM)
  })

  it('tees what fits, and leaves the source as it was', async () => {
    const call = testCall()
    const source = pipe(call)
    const target = pipe(call)
    await fill(call, source.to, CAPACITY)
    await fill(call, target.to, HELD)
    const copied = host(linuxMoving[77])(call, BigInt(source.from), BigInt(target.to), BigInt(CAPACITY), 0n) as Promise<number>
    expect(await settled(copied)).toBe(true)
    expect(await copied).toBe(ROOM)
    expect(source.out.room).toBe(0)
  })
})
