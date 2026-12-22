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

  it('counts the buffer a file holds, and gives it back when the file is cut short', async () => {
    const memory = new MemoryFs(100)
    for (let i = 0; i < 4; i++) {
      const file = memory.open(memory.create(`f${i}`), 0, RIGHTS)
      await file.write(undefined, bytes(90))
      await file.setSize(0)
      file.release()
      expect((await file.stat()).size).toBe(0n)
    }
    const node = memory.need('f0')
    expect(node.kind === 'file' && node.data.length).toBe(0)
  })

  it('bounds the names, targets and folders too, and gives their room back', () => {
    const memory = new MemoryFs(100, 4000)
    memory.symlink('x'.repeat(1000), 'a')
    expect(() => memory.symlink('x'.repeat(1000), 'b')).toThrow()
    memory.unlink('a')
    memory.symlink('x'.repeat(1000), 'b')
    memory.unlink('b')
    for (let i = 0; i < 7; i++) memory.mkdir(`d${i}`)
    expect(() => memory.create('one-more')).toThrow()
    memory.rename('d0', 'e0')
    memory.rmdir('e0')
    memory.create('one-more')
  })
})
