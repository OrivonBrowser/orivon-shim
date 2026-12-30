// Files a program made, read by its threads from the copy the kernel keeps (kernel/vfs/thread-copies.ts, shared-reads.ts).

import { truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { localFunctions } from '../guest/local/index.js'
import { signalsFunctions } from '../guest/local/signals.js'
import type { Guest } from '../guest/types.js'
import { Descriptors } from '../kernel/descriptors.js'
import type { Call } from '../kernel/types.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { told } from '../../fs/outside.js'
import { renamePath } from '../kernel/vfs/names.js'
import { answered } from '../kernel/vfs/fresh.js'
import { openPath } from '../kernel/vfs/open.js'
import { MAX_READ } from '../kernel/vfs/positioned.js'
import { LIFE_MS } from '../kernel/vfs/seen.js'
import { READS_LATER, SETTLED_MS } from '../kernel/vfs/thread-copies.js'
import { Vfs } from '../kernel/vfs/vfs.js'
import { COPY, sameFile, SharedReads } from '../shared-reads.js'

let disk: RealDiskFs | undefined
const made: Array<{ vfs: Vfs, fds: Descriptors }> = []
afterEach(async () => { for (const { vfs, fds } of made.splice(0)) { await fds.closeAll(); vfs.release() }; await disk?.cleanup(); disk = undefined })

const noCall = undefined as unknown as Call
const [BUFFER, IOVS, RESULT, PASSED] = [1024, 16, 512, 99]
const [CREAT, TRUNC, READ, WRITE] = [1, 8, 2n | 4n, 64n]
const at = (n: number): number => (n * 7 + (n >> 8)) & 255
const bytesOf = (from: number, length: number): number[] => Array.from({ length }, (_, n) => at(from + n))

/** Until what was just written is old enough for a copy. */
const settled = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, SETTLED_MS + 10) }) }

async function program () {
  disk ??= await createRealDiskFs()
  const vfs = new Vfs(disk.orivon.fs)

  const fds = new Descriptors()
  fds.reads = new SharedReads(undefined, true)
  made.push({ vfs, fds })
  const memory = new GuestMemory()
  memory.bind(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }))
  const guest = { run: { reads: fds.reads.buffer, copies: fds.reads.copies }, channel: { lent: false }, memory, attend: () => {}, call: () => PASSED } as unknown as Guest
  const own = Object.fromEntries(localFunctions(guest, [signalsFunctions])) as Record<string, (...args: never[]) => number>
  const open = async (path: string, oflags = 0, rights = READ): Promise<RegularFile> => await openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 }) as RegularFile
  const write = async (path: string, data: readonly number[]): Promise<void> => {
    const file = await open(path, CREAT | TRUNC, WRITE)
    await file.write(noCall, Uint8Array.from(data))
    await file.release()
    await settled()
  }
  /** What a thread reads by itself, or undefined where it has to ask the kernel. */
  const thread = (fd: number, length: number, offset?: bigint): number[] | undefined => {
    memory.u32(IOVS, BUFFER)
    memory.u32(IOVS + 4, length)
    const errno = offset === undefined ? own.fd_read!(...[fd, IOVS, 1, RESULT] as never[]) : own.fd_pread!(...[fd, IOVS, 1, offset, RESULT] as never[])
    return errno === PASSED ? undefined : [...memory.bytes(BUFFER, memory.readU32(RESULT))]
  }
  const seek = (fd: number, to: number): number => own.fd_seek!(...[fd, BigInt(to), 0, RESULT] as never[])
  /** A read the kernel answers, and what it does after. */
  const asked = async (file: RegularFile, length = 1): Promise<number[]> => {
    const data = [...await file.read(noCall, length)]
    await vfs.copies.read(fds, file)
    return data
  }
  /** A file of 40,000 bytes the program made, open to be read at `fd` and read there by threads. */
  const inUse = async (path: string, fd = 3): Promise<RegularFile> => {
    await write(path, bytesOf(0, 40_000))
    const file = await open(path)
    fds.add(file, { minimum: fd })
    for (let n = 0; n < 3; n++) await asked(file)
    return file
  }
  return { vfs, fds, open, write, thread, seek, asked, inUse }
}

describe('a file the program made', () => {
  it('is read by the threads themselves once it was read a few times, from where it was', async () => {
    const { fds, open, write, thread, seek, asked } = await program()
    await write('/index', bytesOf(0, 40_000))
    const file = await open('/index')
    fds.add(file, { minimum: 3 })
    expect(await asked(file, 5)).toEqual(bytesOf(0, 5))
    expect(await asked(file, 5)).toEqual(bytesOf(5, 5))
    expect(thread(3, 4)).toBeUndefined()
    expect(await asked(file, 5)).toEqual(bytesOf(10, 5))
    expect(thread(3, 4)).toEqual(bytesOf(15, 4))
    expect(thread(3, 9, 39_998n)).toEqual(bytesOf(39_998, 2))
    expect(seek(3, 300)).toBe(0)
    expect([...await file.read(noCall, 2)]).toEqual(bytesOf(300, 2))
    expect(thread(3, 2)).toEqual(bytesOf(302, 2))
  })

  it('is the kernel\'s to read as soon as the family writes it, and is not copied for ever anew', async () => {
    const { open, thread, asked, inUse } = await program()
    const file = await inUse('/log')
    const writer = await open('/log', 0, WRITE)
    for (let round = 0; round < 3; round++) {
      expect(thread(3, 1, 0n)).toEqual(round < 2 ? [round === 0 ? at(0) : 100 + round - 1] : undefined)
      await writer.writeAt(0, Uint8Array.of(100 + round))
      expect(thread(3, 1, 0n)).toBeUndefined()
      expect([...await file.readAt(0, 1)]).toEqual([100 + round])
      await settled()
      for (let n = 0; n < 4; n++) await asked(file)
    }
    expect(thread(3, 1, 0n)).toBeUndefined()
    // The position went back to the kernel with the reads of the threads counted.
    expect(file.tell()).toBe(15)
  })

  it('is given up where it is cut, and its bytes are the file\'s again', async () => {
    const { open, thread, inUse } = await program()
    const file = await inUse('/cut')
    await (await open('/cut', 0, WRITE)).setSize(10)
    expect(thread(3, 5, 8n)).toBeUndefined()
    expect([...await file.readAt(8, 5)]).toEqual(bytesOf(8, 2))
  })

  it('keeps its own bytes when it is renamed, and another takes its name', async () => {
    const { vfs, open, write, thread, asked, fds, inUse } = await program()
    await inUse('/a')
    await renamePath(vfs, undefined, '/', '/a', '/', '/b')
    await write('/a', [1, 2, 3])
    expect(thread(3, 3, 0n)).toEqual(bytesOf(0, 3))
    // Still the program's own under its new name.
    const again = await open('/b')
    fds.add(again, { minimum: 9 })
    expect(thread(9, 3, 0n)).toEqual(bytesOf(0, 3))
    expect(await asked(again, 3)).toEqual(bytesOf(0, 3))
  })

  it('that somebody else changes without a word is read as it is now within a look', async () => {
    const { thread, asked, inUse } = await program()
    const file = await inUse('/page')
    await disk!.orivon.fs.writeFile('page', Uint8Array.of(9, 9))
    expect(thread(3, 2, 0n)).toEqual(bytesOf(0, 2))
    await vi.waitFor(() => { expect(thread(3, 2, 0n)).toBeUndefined() }, { timeout: LIFE_MS * 6 })
    expect([...await file.readAt(0, 4)]).toEqual([9, 9])
    // It is not this program's alone any more.
    for (let n = 0; n < 5; n++) await asked(file)
    expect(thread(3, 2, 0n)).toBeUndefined()
  })

  it('is looked at before it is read by the threads again once the site has told the program something', async () => {
    const { thread, asked, inUse } = await program()
    const file = await inUse('/told')
    const other = await inUse('/still', 4)
    expect([thread(3, 2, 0n), thread(4, 2, 0n)]).toEqual([bytesOf(0, 2), bytesOf(0, 2)])
    await disk!.orivon.fs.writeFile('told', new Uint8Array(40_000).fill(9))
    told()
    expect([thread(3, 2, 0n), thread(4, 2, 0n)]).toEqual([undefined, undefined])
    expect([...await file.readAt(0, 2)]).toEqual([9, 9])
    await asked(file)
    await asked(other)
    // The one that is as it was goes on where it was, and a file somebody else writes is no more read so.
    expect([thread(3, 2, 0n), thread(4, 2, 0n), thread(4, 2)]).toEqual([undefined, bytesOf(0, 2), bytesOf(4, 2)])
    await other.release()
    told()
    expect(thread(4, 2, 0n)).toBeUndefined()
  })

  it('that somebody else changed is the store\'s to read once the program has taken its turn, and is copied anew for more reads each time', async () => {
    const { vfs, fds, thread, asked, inUse } = await program()
    const file = await inUse('/db')
    const turn = (name: string, args: readonly unknown[], errno = 0): void => { answered(vfs.fresh, { fds } as unknown as Call, name, args, errno) }
    // A lock that was refused is a look at the turn too; the other names are turns only where somebody else is there.
    for (const [round, number] of [25, 32].entries()) {
      expect(thread(3, 1, 0n)).toEqual([round === 0 ? at(0) : 50])
      await disk!.orivon.fs.writeFile('db', Uint8Array.of(50 + round, 1, 2))
      turn('syscall', [number])
      expect(thread(3, 1, 0n)).toBeUndefined()
      expect([...await file.readAt(0, 1)]).toEqual([50 + round])
      await settled()
      const wanted = 3 << (round + 1)
      for (let n = 0; n < wanted - 1; n++) await asked(file)
      expect(thread(3, 1, 0n)).toBeUndefined()
      await asked(file)
    }
    expect(thread(3, 1, 0n)).toEqual([51])
    turn('path_create_directory', [])
    expect(thread(3, 1, 0n)).toEqual([51])
  })

  it('is looked at once, and not at each read, where it is too large to be copied', async () => {
    const { fds, thread, asked, write, open } = await program()
    await write('/large', [1])
    await truncate(join(disk!.root, 'large'), MAX_READ + 1)
    const file = await open('/large')
    fds.add(file, { minimum: 3 })
    const looks = vi.spyOn(file, 'current')
    for (let n = 0; n < 50; n++) await asked(file)
    expect([looks.mock.calls.length, thread(3, 1, 0n)]).toEqual([1, undefined])
  })

  it('is not copied where a turn came while the copy was being made', async () => {
    const { vfs, fds, thread, asked, write, open } = await program()
    await write('/db', [1, 2, 3])
    const file = await open('/db')
    fds.add(file, { minimum: 3 })
    const current = file.current.bind(file)
    let looks = 0
    vi.spyOn(file, 'current').mockImplementation(async () => {
      const stat = await current()
      if (++looks === 2) answered(vfs.fresh, { fds } as unknown as Call, 'syscall', [25], 0)
      return stat
    })
    for (let n = 0; n < 3; n++) await asked(file)
    expect([looks, thread(3, 1, 0n)]).toEqual([2, undefined])
  })

  it('is not copied while it is so new that a second change would not show in its date', async () => {
    const { fds, thread, asked, write, open } = await program()
    await write('/db', [1, 2, 3])
    await disk!.orivon.fs.writeFile('db', Uint8Array.of(4, 5, 6))
    const file = await open('/db')
    fds.add(file, { minimum: 3 })
    for (let n = 0; n < 3; n++) await asked(file)
    expect(thread(3, 1, 0n)).toBeUndefined()
    await settled()
    for (let n = 0; n < READS_LATER + 2; n++) await asked(file)
    expect(thread(3, 1, 0n)).toBeUndefined()
    await asked(file)
    expect(thread(3, 1, 0n)).toEqual([4])
  })

  it('that somebody else changed is read as it is now by who opens it again', async () => {
    const { fds, open, thread, inUse } = await program()
    await inUse('/doc')
    await disk!.orivon.fs.writeFile('doc', Uint8Array.of(9, 9))
    const again = await open('/doc')
    fds.add(again, { minimum: 9 })
    expect([thread(9, 2, 0n), thread(3, 2, 0n)]).toEqual([undefined, undefined])
    expect([...await again.read(noCall, 4)]).toEqual([9, 9])
  })

  it('is read through the kernel where something watches for reads, which it tells', async () => {
    const { vfs, thread, asked, inUse } = await program()
    const file = await inUse('/watched')
    vfs.events.folder('/', () => {})
    expect(thread(3, 1, 0n)).toBeUndefined()
    for (let n = 0; n < 5; n++) await asked(file)
    expect(thread(3, 1, 0n)).toBeUndefined()
  })

  it('gives its memory to another once it is closed', async () => {
    const { fds, thread, inUse } = await program()
    await inUse('/one', 3)
    const size = fds.reads!.copies!.byteLength
    await fds.close(3)
    expect(thread(3, 1)).toBeUndefined()
    await inUse('/two', 5)
    expect(fds.reads!.copies!.byteLength).toBe(size)
    expect(thread(5, 3, 7n)).toEqual(bytesOf(7, 3))
  })
})

describe('any other file', () => {
  it('is asked for each time: one that was there, one open to be written, one the browser has no growing memory for', async () => {
    const first = await program()
    await disk!.orivon.fs.writeFile('there', Uint8Array.from(bytesOf(0, 40_000)))
    await first.write('/own', bytesOf(0, 40_000))
    const files = [await first.open('/there'), await first.open('/own', 0, READ | WRITE)]
    for (const [n, file] of files.entries()) {
      first.fds.add(file, { minimum: 3 + n })
      for (let i = 0; i < 6; i++) await first.asked(file)
      expect(first.thread(3 + n, 1, 0n)).toBeUndefined()
    }
    const bare = new Descriptors()
    bare.reads = new SharedReads(new SharedReads(undefined, true).buffer)
    const own = await first.open('/own')
    bare.add(own, { minimum: 3 })
    for (let i = 0; i < 6; i++) { await own.read(noCall, 1); await first.vfs.copies.read(bare, own) }
    expect(bare.reads.slotOf(3)).toBe(-1)
  })
})

describe('the place of a copy', () => {
  it('is no longer held by who began to read before it was given back', () => {
    const reads = new SharedReads(undefined, true)
    const slot = reads.open({ file: COPY, from: 0, size: 8 }) as number
    const now = reads.now(slot)
    expect(reads.move(slot, now, 5)).toBe(true)
    expect(sameFile(reads.now(slot), now)).toBe(true)
    const before = reads.now(slot)
    expect(reads.close(slot)).toBe(5)
    expect([sameFile(reads.now(slot), before), reads.move(slot, before, 6), reads.fileOf(slot)]).toEqual([false, false, -1])
    expect(reads.open({ file: COPY, from: 8, size: 8 })).toBe(slot)
    expect([sameFile(reads.now(slot), before), reads.move(slot, before, 6)]).toEqual([false, false])
  })
})
