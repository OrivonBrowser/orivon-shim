// A mapped file that grows past what its region holds: the new part is filled from the file before anybody sees it, and
// nothing that was never filled is written back.

import { describe, expect, it } from 'vitest'
import { PROT_READ, PROT_WRITE, settle, store, world } from './support/shared-world.js'

const MB = 1 << 20
const FAR = 2 * MB
const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

/** A small file, mapped, and then written far past the region the mapping made. */
async function grown () {
  const disk = store('start')
  const w = world(disk.file)
  const at = await w.mmap(4096)
  await disk.file.writeAt(FAR, encode('far away'))
  return { disk, w, at }
}

describe('a later mapping of more of a file that grew', () => {
  it('holds what the file holds there', async () => {
    const { w } = await grown()
    const more = await w.mmap(3 * MB)
    expect(w.seen(more + FAR, 8)).toBe('far away')
    expect(w.seen(more, 5)).toBe('start')
  })

  it('writes back only what was changed, never a zero over what was not loaded', async () => {
    const { disk, w } = await grown()
    const more = await w.mmap(3 * MB)
    w.put(more + FAR, 'FAR')
    await w.msync(more, 3 * MB)
    expect(disk.text().slice(FAR)).toBe('FAR away')
  })

  it('answers a read of the file with the file while the new part loads', async () => {
    const { disk, w } = await grown()
    const loading = disk.hold('read')
    const mapping = w.mmap(3 * MB)
    await loading
    const read = await disk.file.readAt(FAR, 8)
    disk.release('read')
    await mapping
    expect(new TextDecoder().decode(read)).toBe('far away')
  })

  it('has what was written while the new part loaded', async () => {
    const { disk, w } = await grown()
    const loading = disk.hold('read')
    const mapping = w.mmap(3 * MB)
    await loading
    const written = disk.file.writeAt(FAR, encode('new'))
    await settle()
    disk.release('read')
    const more = await mapping
    await written
    expect(w.seen(more + FAR, 8)).toBe('new away')
  })

  it('shows nobody the new part before it is loaded', async () => {
    const { disk, w } = await grown()
    const loading = disk.hold('read')
    const first = w.mmap(3 * MB)
    await loading
    let early: string | undefined
    const second = w.mmap(3 * MB).then((at) => { early = w.seen(at + FAR, 8); return at })
    await settle()
    disk.release('read')
    await Promise.all([first, second])
    expect(early).toBe('far away')
  })

  it('is not given back while it waits for the new part, however the other mappings go', async () => {
    const { disk, w, at } = await grown()
    const loading = disk.hold('read')
    const mapping = w.mmap(3 * MB)
    await loading
    const gone = w.munmap(at, 4096)
    await settle()
    disk.release('read')
    const more = await mapping
    await gone
    await settle()
    expect(w.seen(more + FAR, 8)).toBe('far away')
    expect(disk.log).toEqual([])
    w.put(more, 'START')
    await w.munmap(more, 3 * MB)
    await settle()
    expect(disk.text(5)).toBe('START')
    expect(disk.log).toEqual(['close'])
  })
})

describe('mremap of a file that grew', () => {
  it('holds what the file holds in the new part', async () => {
    const disk = store('start')
    const w = world(disk.file)
    const at = await w.mmap(MB)
    await disk.file.writeAt(FAR, encode('far away'))
    expect(await w.mremap(at, MB, 3 * MB)).toBe(at)
    expect(w.seen(at + FAR, 8)).toBe('far away')
    w.put(at + FAR, 'FAR')
    await w.msync(at, 3 * MB)
    expect(disk.text().slice(FAR)).toBe('FAR away')
  })

  it('grows a mapping that does not reach the end of its region', async () => {
    const { w, at } = await grown()
    expect(await w.mremap(at, 4096, 3 * MB)).toBe(at)
    expect(w.seen(at + FAR, 8)).toBe('far away')
  })
})

describe('a file that grows inside its region', () => {
  it('shows a mapping of its beginning made after one further in', async () => {
    const disk = store('start'.padEnd(2 * 65536, '.') + 'further in')
    const w = world(disk.file)
    const further = await w.mmap(4096, PROT_READ | PROT_WRITE, 2 * 65536)
    const beginning = await w.mmap(4096)
    expect(w.seen(further, 10)).toBe('further in')
    expect(w.seen(beginning, 5)).toBe('start')
  })

  it('shows in a longer mapping what ftruncate and write add', async () => {
    const disk = store('ab')
    const w = world(disk.file)
    const at = await w.mmap(MB)
    await disk.file.setSize(8192)
    await disk.file.writeAt(4096, encode('added'))
    expect(w.seen(at, 2)).toBe('ab')
    expect(w.seen(at + 4096, 5)).toBe('added')
    await w.msync(at, MB)
    expect(disk.size()).toBe(8192)
    expect(disk.text(8192).slice(4096, 4101)).toBe('added')
  })
})
