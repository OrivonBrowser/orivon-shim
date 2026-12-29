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
import { PostedWrites, type SharedPart, SharedReads } from '../shared-reads.js'

let disk: RealDiskFs | undefined
afterEach(async () => { await disk?.cleanup(); disk = undefined })

const noCall = undefined as unknown as Call
const BUFFER = 1024
const IOVS = 16
const RESULT = 512
const PASSED = 99
const at = (n: number): number => (n * 7 + (n >> 8)) & 255

/** A shipped file of 40,000 bytes at descriptor 3, a small one at 4, those `inside` an archive (name, place, size) from 5 on, and one thread's functions over them. */
async function start (inside: ReadonlyArray<readonly [string, number, number]> = []): Promise<{ memory: GuestMemory, fds: Descriptors, file: Positioned, reads: Record<string, (...args: never[]) => number>, read: (fd: number, length: number, offset?: bigint) => { data: number[], errno: number }, seek: (fd: number, by: bigint, whence: number) => number, passed: string[] }> {
  disk = await createRealDiskFs()
  const archive = shareBytes(Uint8Array.from({ length: 40_000 }, (_, n) => at(n)))
  const vfs = new Vfs(servedFilesFs(disk.orivon.fs, [
    { path: 'app.jar', bytes: shareBytes(Uint8Array.from({ length: 40_000 }, (_, n) => at(n))) },
    { path: 'small', bytes: shareBytes(new Uint8Array(10)) },
    ...inside.map(([path, from, size]) => ({ path, bytes: archive.subarray(from, from + size) }))
  ], '.'))
  const fds = new Descriptors()
  fds.reads = new SharedReads(undefined, true)
  const open = async (path: string): Promise<Positioned> => await openPath(vfs, noCall, { base: '/', path, follow: true, oflags: 0, rights: 2n, fdflags: 0 }) as Positioned
  const file = await open('/app.jar')
  fds.add(file, { minimum: 3 })
  fds.add(await open('/small'), { minimum: 4 })
  for (const [path] of inside) fds.add(await open(`/${path}`), { minimum: 5 })
  const raw = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
  const memory = new GuestMemory()
  memory.bind(raw)
  const passed: string[] = []
  const guest = { run: { reads: fds.reads.buffer, files: vfs.sharedFiles()?.files }, memory, channel: { lent: false }, attend: () => {}, call: (name: string) => { passed.push(name); return PASSED } } as unknown as Guest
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
  return { memory, fds, file, reads, read, seek, passed }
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

  it('is read so where it is a small part of an archive, and never past its own end', async () => {
    const { fds, read, seek, passed } = await start([['one', 100, 7], ['two', 107, 20], ['none', 127, 0]])
    for (const [fd, from, size] of [[5, 100, 7], [6, 107, 20], [7, 127, 0]] as const) {
      expect(read(fd, 50).data).toEqual(expected(from, size))
      expect(read(fd, 50)).toEqual({ errno: 0, data: [] })
      expect(seek(fd, 0n, 2)).toBe(size)
      expect(read(fd, 50, 3n).data).toEqual(expected(from + 3, Math.max(0, size - 3)))
      expect(read(fd, 50, 1000n).data).toEqual([])
    }
    expect(passed).toEqual([])
    // Its number goes to another file: nothing of the first is read by it.
    await fds.close(5)
    expect(read(5, 1).errno).toBe(PASSED)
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

  it('is still the kernel\'s to refuse where a descriptor with fewer rights takes another number', async () => {
    const { fds, read } = await start()
    fds.need(3).rights = { base: 0n, inheriting: 0n }
    fds.reads?.put(3, undefined)
    await fds.move(3, 30)
    expect(read(30, 1).errno).toBe(PASSED)
  })

  it('keeps its place where one thread asks for it while another reads', async () => {
    const { memory, read, seek } = await start()
    read(3, 10)
    // The other thread reads as this one looks whether its pointers are good, between the look at the position and the answer.
    const look = memory.iovecs.bind(memory)
    let once = true
    memory.iovecs = (at, count) => {
      if (once) { once = false; expect(read(3, 5).data).toEqual(expected(10, 5)) }
      return look(at, count)
    }
    expect(seek(3, 0n, 1)).toBe(15)
    expect(read(3, 5).data).toEqual(expected(15, 5))
  })

  it('gives a program that shares the open file and a thread of the first one bytes of their own', async () => {
    const { file, read } = await start()
    const other = file.read(noCall, 10)
    await Promise.resolve()
    const mine = read(3, 10).data
    const theirs = [...await other]
    expect([mine, theirs].sort((a, b) => (a[0] as number) - (b[0] as number))).toEqual([expected(0, 10), expected(10, 10)])
    expect(file.tell()).toBe(20)
  })

  it('gives its place to the next open file', async () => {
    const table = new SharedReads(undefined, true)
    const part = (file: number): SharedPart => ({ file, from: 0, size: 1 })
    const slots = Array.from({ length: 512 }, () => table.open(part(0)))
    expect(new Set(slots).size).toBe(512)
    expect(table.open(part(0))).toBeUndefined()
    table.close(slots[7] as number)
    expect(table.open(part(1))).toBe(slots[7])
  })
})

describe('the count of posted writes', () => {
  it('does not take one for done that came while the kernel looked at who had posted', () => {
    const writes = new PostedWrites()
    // Of a thread that was ended in it: nobody finds that one.
    writes.posted()
    const { count } = writes
    writes.posted()
    writes.done(count)
    expect(writes.underWay).toBe(true)
    writes.done()
    expect(writes.underWay).toBe(false)
  })
})
