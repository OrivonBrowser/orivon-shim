// What the held picks of a realm may cost: many large files, and many small ones behind the call budget.

import { describe, expect, it, vi } from 'vitest'
import { heldBytes } from '../picked-budget.js'
import { holdPickedDirectory, holdPickedFile, readdirPickedSync, readPickedSync, statPickedSync, HOLD_LIMITS } from '../picked-sync.js'
import type { DirectoryHandle, FileHandle } from '../../contracts/handles.js'

const MIB = 1024 * 1024
const report = vi.fn()

/** A file of `size` bytes, each `fill`, made only as it is read. */
function largeFile (size: number, fill: number): FileHandle {
  return {
    id: String(fill),
    closed: new Promise<void>(() => {}),
    stat: async () => ({ size, isFile: true, isDirectory: false, mtimeMs: 1 }),
    read: async ({ position, length }: { position: number, length: number }) => new Uint8Array(Math.max(0, Math.min(length, size - position))).fill(fill)
  } as unknown as FileHandle
}

/** A folder of `count` small files behind a budget of `burst` calls, then `perSecond`. */
function budgetedFolder (count: number, burst: number, perSecond: number): { handle: DirectoryHandle, calls: () => number } {
  let tokens = burst
  let last = Date.now()
  let calls = 0
  const spend = (): void => {
    calls++
    const now = Date.now()
    tokens = Math.min(burst, tokens + (now - last) * perSecond / 1000)
    last = now
    if (tokens < 1) throw Object.assign(new Error('called too frequently'), { code: 'limit' })
    tokens--
  }
  const names = Array.from({ length: count }, (_, index) => `f${String(index).padStart(4, '0')}`)
  const handle = {
    id: 'folder',
    closed: new Promise<void>(() => {}),
    readdir: async () => { spend(); return names },
    stat: async () => { spend(); return { size: 1, isFile: true, isDirectory: false, mtimeMs: 1 } },
    readFile: async () => { spend(); return new Uint8Array([7]) }
  } as unknown as DirectoryHandle
  return { handle, calls: () => calls }
}

const codeOf = (run: () => unknown): string | undefined => {
  try { run() } catch (error) { return (error as { code?: string }).code }
  return undefined
}

describe('the bytes held of picks', () => {
  it('stay under the total for forty files of 20 MB, and a file let go is read again, never missing', async () => {
    const paths: string[] = []
    for (let index = 0; index < 40; index++) paths.push(await holdPickedFile(largeFile(20 * MIB, index + 1), `${String(index)}.bin`, report))
    expect(heldBytes()).toBeLessThanOrEqual(HOLD_LIMITS.totalBytes)
    const first = paths[0] as string
    expect(statPickedSync(first)?.size).toBe(20 * MIB)
    expect(codeOf(() => readPickedSync(first))).toBe('EAGAIN')
    expect(readPickedSync(paths[39] as string)?.[0]).toBe(40)
    await vi.waitFor(() => { expect(readPickedSync(first)?.[0]).toBe(1) })
    expect(heldBytes()).toBeLessThanOrEqual(HOLD_LIMITS.totalBytes)
  }, 60_000)

  it('reads no bytes where the program names no synchronous file call, and reads a file asked for', async () => {
    const before = heldBytes()
    const path = await holdPickedFile(largeFile(MIB, 3), 'a.bin', report, HOLD_LIMITS, false)
    expect(heldBytes()).toBe(before)
    expect(codeOf(() => readPickedSync(path))).toBe('EAGAIN')
    await vi.waitFor(() => { expect(readPickedSync(path)?.length).toBe(MIB) })
  })
})

describe('a folder of 3,000 small files behind the call budget', () => {
  it('asks a bounded number of calls, and no file that exists is ENOENT', async () => {
    const { handle, calls } = budgetedFolder(3000, 200, 100)
    const path = await holdPickedDirectory(handle, report, { ...HOLD_LIMITS, waitMs: 1500 })
    expect(calls()).toBeLessThan(700)
    const names = readdirPickedSync(path) as string[]
    expect(names).toHaveLength(3000)
    const answers = new Set(names.map((name) => codeOf(() => statPickedSync(`${path}/${name}`))))
    expect([...answers].sort()).toEqual(['EAGAIN', undefined].sort())
    expect(codeOf(() => statPickedSync(`${path}/nope`))).toBe('ENOENT')
  }, 30_000)

  it('names only the folder\'s own level where the program names no synchronous file call', async () => {
    const { handle, calls } = budgetedFolder(3000, 200, 100)
    const path = await holdPickedDirectory(handle, report, HOLD_LIMITS, false)
    expect(calls()).toBe(1)
    expect(readdirPickedSync(path)).toHaveLength(3000)
    expect(codeOf(() => statPickedSync(`${path}/f0000`))).toBe('EAGAIN')
    await vi.waitFor(() => { expect(statPickedSync(`${path}/f0000`)?.size).toBe(1) })
  })
})
