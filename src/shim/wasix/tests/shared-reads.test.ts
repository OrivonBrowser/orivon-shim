// Files the site ships, read by a program's threads without the kernel (shared-reads.ts, guest/local/reads.ts).

import { afterEach, describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { servedFilesFs } from '../../worker/served-files-fs.js'
import { localFunctions } from '../guest/local/index.js'
import { signalsFunctions } from '../guest/local/signals.js'
import type { Guest } from '../guest/types.js'
import { Descriptors } from '../kernel/descriptors.js'
import type { Call } from '../kernel/types.js'
import { openPath } from '../kernel/vfs/open.js'
import type { Positioned } from '../kernel/vfs/positioned.js'
import { Vfs } from '../kernel/vfs/vfs.js'
import { shareBytes } from '../shared-bytes.js'
import { SharedReads } from '../shared-reads.js'

let disk: RealDiskFs | undefined
afterEach(async () => { await disk?.cleanup(); disk = undefined })

const noCall = undefined as unknown as Call
const BUFFER = 1024
const IOVS = 16
const RESULT = 512
const PASSED = 99
const at = (n: number): number => (n * 7 + (n >> 8)) & 255

/** A shipped file of 40,000 bytes at descriptor 3, a small one at 4, and one thread's functions over them. */
async function start (): Promise<{ fds: Descriptors, file: Positioned, reads: Record<string, (...args: never[]) => number>, read: (fd: number, length: number, offset?: bigint) => { data: number[], errno: number }, seek: (fd: number, by: bigint, whence: number) => number, passed: string[] }> {
  disk = await createRealDiskFs()
  const vfs = new Vfs(servedFilesFs(disk.orivon.fs, [
    { path: 'app.jar', bytes: shareBytes(Uint8Array.from({ length: 40_000 }, (_, n) => at(n))) },
    { path: 'small', bytes: shareBytes(new Uint8Array(10)) }
  ], '.'))
  const fds = new Descriptors()
  fds.reads = new SharedReads(undefined, true)
  const open = async (path: string): Promise<Positioned> => await openPath(vfs, noCall, { base: '/', path, follow: true, oflags: 0, rights: 2n, fdflags: 0 }) as Positioned
  const file = await open('/app.jar')
  fds.add(file, { minimum: 3 })
  fds.add(await open('/small'), { minimum: 4 })
  const raw = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
  const memory = new GuestMemory()
  memory.bind(raw)
  const passed: string[] = []
  const guest = { run: { reads: fds.reads.buffer, files: vfs.sharedFiles()?.files }, memory, attend: () => {}, call: (name: string) => { passed.push(name); return PASSED } } as unknown as Guest
  // Beside the part that asks again after a signal, which has `fd_read` too.
  const reads = Object.fromEntries(localFunctions(guest, [signalsFunctions])) as Record<string, (...args: never[]) => number>
  const read = (fd: number, length: number, offset?: bigint): { data: number[], errno: number } => {
    // Two buffers, so that a read is spread over them.
    const first = Math.min(3, length)
    for (const [n, word] of [BUFFER, first, BUFFER + first, length - first].entries()) memory.u32(IOVS + n * 4, word)
    const errno = offset === undefined ? reads.fd_read!(...[fd, IOVS, 2, RESULT] as never[]) : reads.fd_pread!(...[fd, IOVS, 2, offset, RESULT] as never[])
    return { errno, data: errno === 0 ? [...memory.bytes(BUFFER, memory.readU32(RESULT))] : [] }
  }
  const seek = (fd: number, by: bigint, whence: number): number => {
    const errno = reads.fd_seek!(...[fd, by, whence, RESULT] as never[])
    return errno === 0 ? Number(memory.readU64(RESULT)) : -errno
  }
  return { fds, file, reads, read, seek, passed }
}

const expected = (from: number, length: number): number[] => Array.from({ length }, (_, n) => at(from + n))

describe('a file the site ships', () => {
  it('is read, sought and read at a place by the thread itself, to its end', async () => {
    const { read, seek, passed } = await start()
    expect(read(3, 10).data).toEqual(expected(0, 10))
    expect(read(3, 5).data).toEqual(expected(10, 5))
    expect(seek(3, 300n, 0)).toBe(300)
    expect(seek(3, -100n, 1)).toBe(200)
    expect(read(3, 4).data).toEqual(expected(200, 4))
    expect(read(3, 6, 39_998n).data).toEqual(expected(39_998, 2))
    expect(read(3, 6, 50_000_000_000n).data).toEqual([])
    expect(seek(3, 0n, 1)).toBe(204)
    expect(seek(3, 0n, 2)).toBe(40_000)
    expect(read(3, 10)).toEqual({ errno: 0, data: [] })
    expect(passed).toEqual([])
  })

  it('has one position for the kernel, every thread and every copy of the descriptor', async () => {
    const { fds, file, read, seek } = await start()
    fds.add(file, { minimum: 20 })
    seek(3, 100n, 0)
    expect([...await file.read(noCall, 2)]).toEqual(expected(100, 2))
    expect(read(20, 2).data).toEqual(expected(102, 2))
    await file.seek(7n, 0)
    expect(read(3, 1).data).toEqual(expected(7, 1))
    expect(file.tell()).toBe(8)
  })

  it('is the kernel\'s to answer for once its descriptor is closed or another file\'s, and for all it would refuse', async () => {
    const { fds, reads, read, seek, passed } = await start()
    expect(read(4, 1).errno).toBe(PASSED)
    expect(seek(3, -1n, 0)).toBe(-PASSED)
    expect(seek(3, 0n, 9)).toBe(-PASSED)
    expect(reads.fd_read!(...[3, 0, 1, RESULT] as never[])).toBe(PASSED)
    expect(reads.fd_read!(...[3, 0xfffffff0 | 0, 1, RESULT] as never[])).toBe(PASSED)
    expect(passed).toHaveLength(5)
    await fds.move(3, 30)
    expect(read(3, 1).errno).toBe(PASSED)
    expect(read(30, 1).data).toEqual(expected(0, 1))
    await fds.close(30)
    expect(read(30, 1).errno).toBe(PASSED)
  })

  it('gives its place to the next open file', async () => {
    const table = new SharedReads(undefined, true)
    const slots = Array.from({ length: 512 }, () => table.open(0))
    expect(new Set(slots).size).toBe(512)
    expect(table.open(0)).toBeUndefined()
    table.close(slots[7] as number)
    expect(table.open(1)).toBe(slots[7])
  })
})
