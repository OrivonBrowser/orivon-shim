// Where a write moves the open file's place, or is answered, before the store has it: a program family that ends there
// leaves the store with what it took, and nothing that another family waits for.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call, OpenFile } from '../kernel/types.js'
import { gate, site, type Site } from './support/two-kernels.js'

let here: Site

afterEach(async () => { await here.end() })

const call = undefined as unknown as Call
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const text = (data: Uint8Array): string => new TextDecoder().decode(data)

/** `before` is awaited ahead of each write of an open handle of the store. */
function holdWrites (before: () => Promise<void> | undefined): void {
  const fs = here.disk.orivon.fs as unknown as { open: (...args: unknown[]) => Promise<Record<string, unknown>> }
  const open = fs.open.bind(fs)
  fs.open = async (...args: unknown[]) => {
    const handle = await open(...args)
    const write = (handle['write'] as (...a: unknown[]) => Promise<unknown>).bind(handle)
    return { ...handle, write: async (...a: unknown[]) => { await before(); return await write(...a) } }
  }
}

type Writer = OpenFile & { write: (call: Call, data: Uint8Array) => Promise<number>, read: (call: Call, max: number) => Promise<Uint8Array>, tell: () => number, release: () => Promise<void> }

async function open (vfs: Awaited<ReturnType<Site['family']>>, path: string): Promise<Writer> {
  return await here.of(vfs).openPath(vfs, call, { base: '/', path, follow: true, oflags: Oflags.CREAT, rights: 2n | 4n | 64n, fdflags: 0 }) as unknown as Writer
}

/** What another family reads, after it has changed something of its own beside. */
async function another (path: string): Promise<string> {
  const vfs = await here.family()
  const file = await open(vfs, path)
  const found = text(await file.read(call, 1 << 20))
  await file.release()
  return found
}

describe('a write the store never answers', () => {
  it('has moved the place in the family that made it alone, and another reads what the store has', async () => {
    here = await site()
    const held = gate()
    let armed = false
    holdWrites(() => { if (!armed) return undefined; held.reach(); return held.wait })
    const file = await open(await here.family(), 'd/t1')
    armed = true
    void file.write(call, new Uint8Array(1 << 17).fill(65)).catch(() => {})
    await held.reached
    armed = false
    expect(file.tell()).toBe(1 << 17)
    expect(await another('d/t1')).toBe('first file')
    expect(await readFile(join(here.disk.root, 'd/t1'), 'utf8')).toBe('first file')
  })
})

describe('a small write that is answered before the store has it', () => {
  it('is answered, and another reads the bytes the store took before it', async () => {
    here = await site()
    const held = gate()
    let armed = false
    holdWrites(() => armed ? held.wait : undefined)
    const file = await open(await here.family(), 'd/new')
    await file.write(call, bytes('one\n'))
    await file.write(call, bytes('two\n'))
    armed = true
    let answered = false
    void file.write(call, bytes('three\n')).then(() => { answered = true }, () => {})
    await new Promise((resolve) => setTimeout(resolve, 50))
    armed = false
    expect(answered).toBe(true)
    expect(await another('d/new')).toBe('one\n')
    held.open()
  })
})
