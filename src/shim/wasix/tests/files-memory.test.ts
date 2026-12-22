// The file system in the kernel's memory, at the sizes and in the orders a program in the fixtures does not reach.

import { describe, expect, it } from 'vitest'
import { MemoryFs } from '../kernel/vfs/memory.js'

const RIGHTS = 2n | 64n
const bytes = (length: number): Uint8Array => new Uint8Array(length).fill(7)

describe('a memory file system', () => {
  it('holds as many bytes as its bound, and gives them back when the last name and descriptor are gone', async () => {
    const memory = new MemoryFs(100)
    const file = memory.open(memory.create('a'), 0, RIGHTS)
    await file.write(undefined, bytes(90))
    await expect(file.write(undefined, bytes(11))).rejects.toThrow()
    await expect(file.setSize(101)).rejects.toThrow()
    memory.link('a', 'b')
    memory.unlink('a')
    memory.unlink('b')
    const other = memory.open(memory.create('c'), 0, RIGHTS)
    // Still open, so its bytes are still held.
    await expect(other.write(undefined, bytes(20))).rejects.toThrow()
    expect((await file.stat()).nlink).toBe(0n)
    expect(await file.readAt(88, 10)).toEqual(bytes(2))
    file.release()
    expect(await other.write(undefined, bytes(100))).toBe(100)
  })

  it('reads zeros where nothing was written, after a shrink too', async () => {
    const memory = new MemoryFs()
    const file = memory.open(memory.create('a'), 0, RIGHTS)
    await file.write(undefined, bytes(8))
    await file.setSize(2)
    await file.writeAt(6, bytes(1))
    expect(await file.readAt(0, 16)).toEqual(new Uint8Array([7, 7, 0, 0, 0, 0, 7]))
  })
})
