// What is held in memory between a program and the site's store, against what another could notice: a place of the shared
// reads given to another file in the middle of a read, a lock that is a file,
// a store that refuses.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { Fdflags, Oflags } from '../../wasi/preview1/flags.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { servedFilesFs } from '../../worker/served-files-fs.js'
import type { FileHandle } from '../../../contracts/handles.js'
import type { StoreFs } from '../../fs/link-store.js'
import { localFunctions } from '../guest/local/index.js'
import { signalsFunctions } from '../guest/local/signals.js'
import type { Guest } from '../guest/types.js'
import { Descriptors } from '../kernel/descriptors.js'
import type { Call } from '../kernel/types.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { answered } from '../kernel/vfs/fresh.js'
import { openPath } from '../kernel/vfs/open.js'
import type { Positioned } from '../kernel/vfs/positioned.js'
import { remembered } from '../kernel/vfs/remember.js'
import { Vfs } from '../kernel/vfs/vfs.js'
import { shareBytes } from '../shared-bytes.js'
import { SharedReads } from '../shared-reads.js'

let disk: RealDiskFs | undefined
let vfs: Vfs | undefined
afterEach(async () => { vfs?.release(); await disk?.cleanup(); disk = vfs = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals() })

const noCall = undefined as unknown as Call
const [READ, WRITE] = [2n, 64n]
const bytes = (data: string): Uint8Array => new TextEncoder().encode(data)
const text = (data: Uint8Array): string => new TextDecoder().decode(data)
const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const open = async (path: string, oflags: number, rights: bigint, fdflags = 0): Promise<RegularFile> =>
  await openPath(vfs as Vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags }) as RegularFile

describe('a thread that reads a shipped file by itself', () => {
  const [IOVS, RESULT, BUFFER] = [16, 512, 1024]
  /** Two shipped files, the first at descriptor 3, and the functions of a thread which `between` meets in the middle of its next call. */
  async function start () {
    disk = await createRealDiskFs()
    const whole = (first: number): Uint8Array => shareBytes(Uint8Array.from({ length: 40_000 }, (_, n) => (first + n) & 255))
    vfs = new Vfs(servedFilesFs(disk.orivon.fs, [{ path: 'one', bytes: whole(0) }, { path: 'two', bytes: whole(100) }], '.'))
    const fds = new Descriptors()
    fds.reads = new SharedReads(undefined, true)
    fds.add(await open('/one', 0, READ), { minimum: 3 })
    const memory = new GuestMemory()
    memory.bind(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }))
    const guest = { run: { reads: fds.reads.buffer, files: vfs.sharedFiles()?.files }, memory, channel: { lent: false }, attend: () => {}, call: () => 99 } as unknown as Guest
    const calls = Object.fromEntries(localFunctions(guest, [signalsFunctions])) as Record<string, (...args: never[]) => number>
    const read = (fd: number, length: number): number[] => {
      memory.u32(IOVS, BUFFER); memory.u32(IOVS + 4, length)
      return calls.fd_read!(...[fd, IOVS, 1, RESULT] as never[]) === 0 ? [...memory.bytes(BUFFER, memory.readU32(RESULT))] : []
    }
    const seek = (fd: number, by: bigint, whence: number): number => { calls.fd_seek!(...[fd, by, whence, RESULT] as never[]); return Number(memory.readU64(RESULT)) }
    return { fds, read, seek }
  }
  type Step = 'slotOf' | 'now' | 'fileOf' | 'move'
  /** Has `what` happen just before the thread's next step of that name, as another thread's work may fall there. */
  const before = (step: Step, what: () => void): void => {
    const real = SharedReads.prototype[step] as (...args: unknown[]) => never
    const spy = vi.spyOn(SharedReads.prototype, step).mockImplementation(function (this: SharedReads, ...args: unknown[]) {
      spy.mockRestore()
      what()
      return real.apply(this, args)
    })
  }

  it.each<Step>(['slotOf', 'now', 'fileOf', 'move'])('moves no other file, where its own was closed and another opened before its %s', async (step) => {
    const { fds, read } = await start()
    const two = await open('/two', 0, READ) as Positioned
    before(step, () => { void fds.close(3); fds.add(two, { minimum: 4 }) })
    read(3, 10)
    expect(read(4, 3)).toEqual([100, 101, 102])
  })

  it('loses no move of another thread, where it seeks from where the file is', async () => {
    const { read, seek } = await start()
    before('move', () => { read(3, 10) })
    seek(3, 100n, 1)
    expect(seek(3, 0n, 1)).toBe(110)
  })

  it('loses no move of a thread, where the kernel seeks from where the file is, for a program that has it open too', async () => {
    const { fds, read, seek } = await start()
    before('move', () => { read(3, 10) })
    expect(await (fds.need(3).file as Positioned).seek(100n, 1)).toBe(110)
    expect(seek(3, 0n, 1)).toBe(110)
  })
})

describe('a file read and written', () => {
  it('holds what another open file of it appended, at its end', async () => {
    disk = await createRealDiskFs()
    vfs = new Vfs(disk.orivon.fs)
    await writeFile(join(disk.root, 'log'), '0123456789')
    const file = await open('/log', 0, READ | WRITE)
    expect(text(await file.readAt(0, 100))).toBe('0123456789')
    const log = await open('/log', 0, WRITE, Fdflags.APPEND)
    await log.write(noCall, bytes('one'))
    expect(text(await file.readAt(0, 100))).toBe('0123456789one')
    await log.release()
    await file.release()
  })

  it('is asked of the store again, its first bytes too, once the program has made a file that nobody else could make, which is how some take turns', async () => {
    disk = await createRealDiskFs()
    vfs = new Vfs(disk.orivon.fs)
    await writeFile(join(disk.root, 'db'), 'old')
    const files = [await open('/db', 0, READ | WRITE), await open('/db', 0, READ)]
    expect(text(await (files[0] as RegularFile).readAt(0, 3))).toBe('old')
    await wait(30)
    // Another program of the site has the turn, writes, and gives it back.
    await writeFile(join(disk.root, 'db'), 'new')
    await open('/lock', Oflags.CREAT | Oflags.EXCL, WRITE)
    answered(vfs.fresh, { fds: { get: () => undefined } } as unknown as Call, 'path_open', [3, 1, 0, 4, Oflags.CREAT | Oflags.EXCL], 0)
    for (const file of files) expect(text(await file.readAt(0, 3))).toBe('new')
  })
})

describe('small writes the store refuses', () => {
  it('are followed by none that was made after them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    disk = await createRealDiskFs()
    const { fs } = disk.orivon
    let refuse = false
    const over: StoreFs = { ...fs, open: async (path, flags) => {
      const real = await fs.open(path, flags)
      return { ...real, write: async (opts) => { await wait(1); if (refuse) { refuse = false; throw Object.assign(new Error('no room'), { name: 'OrivonError', code: 'quota' }) } return await real.write(opts) } } as FileHandle
    } }
    vfs = new Vfs(over)
    const file = await open('/a', Oflags.CREAT | Oflags.TRUNC, READ | WRITE)
    await file.write(noCall, bytes('0'))
    refuse = true
    for (const [at, what] of [[1, '1'], [100, 'x'], [2, '2'], [50, 'y']] as const) await file.writeAt(at, bytes(what))
    await expect(file.sync()).rejects.toThrow('no room')
    expect(await readFile(join(disk.root, 'a'), 'utf8')).toBe('0')
    await file.write(noCall, bytes('z'))
    await file.release()
  })
})

describe('files that were only read, on their way to be closed', () => {
  it('leave their places to one that is made', async () => {
    disk = await createRealDiskFs()
    const { fs } = disk.orivon
    let held = 0
    const over: StoreFs = { ...fs, open: async (path, flags) => {
      if (held >= 2) throw Object.assign(new Error('too many open files'), { name: 'OrivonError', code: 'limit' })
      held++
      const real = await fs.open(path, flags)
      return { ...real, close: async () => { await wait(20); held--; await real.close() } } as FileHandle
    } }
    vfs = new Vfs(over)
    await writeFile(join(disk.root, 'r'), 'read')
    for (const _ of [1, 2]) { const file = await open('/r', 0, READ); await file.readAt(0, 4); await file.release() }
    const made = await open('/made', Oflags.CREAT | Oflags.EXCL, WRITE)
    await made.release()
  })

  // Windows removes and renames no file that is open; elsewhere nothing waits for the close.
  it.each([['Win32', ['closed f1', 'rm f1', 'closed f2', 'rename f2']], ['Linux x86_64', ['rm f1', 'rename f2']]] as const)('are closed behind the program, and before one is removed or renamed on Windows: %s', async (platform, order) => {
    vi.stubGlobal('navigator', { platform, locks: navigator.locks })
    const calls: string[] = []
    disk = await createRealDiskFs()
    for (const name of ['f1', 'f2']) await writeFile(join(disk.root, name), 'x')
    const real = disk.orivon.fs
    const fs = remembered({
      ...real,
      open: async (path, flags) => {
        const handle = await real.open(path, flags)
        return { ...handle, close: async () => { await new Promise((resolve) => setTimeout(resolve, 20)); await handle.close(); calls.push(`closed ${path}`) } } as FileHandle
      },
      rm: async (path) => { calls.push(`rm ${path}`); await real.rm(path) },
      rename: async (from, to) => { calls.push(`rename ${from}`); await real.rename(from, to) }
    })
    await (await fs.open('f1', 'r')).close()
    expect(calls).toEqual([])
    await fs.rm('f1')
    await (await fs.open('f2', 'r')).close()
    await fs.rename('f2', 'g2')
    await vi.waitFor(() => { expect(calls).toHaveLength(4) })
    // Where nothing waits for them, the two closes come after both, in whichever order.
    expect(calls.slice(0, order.length)).toEqual(order)
    expect([...calls].sort()).toEqual(['closed f1', 'closed f2', 'rename f2', 'rm f1'])
    fs.release()
  })
})
