// Small writes that go to the store together (kernel/vfs/late-writes.ts): fewer calls, the same bytes for every reader, the order the program wrote in, and no failure lost.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { FileHandle } from '../../../contracts/handles.js'
import type { StoreFs } from '../../fs/link-store.js'
import { Fdflags, Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import { RegularFile } from '../kernel/vfs/file.js'
import { LateWrites } from '../kernel/vfs/late-writes.js'
import { openPath } from '../kernel/vfs/open.js'
import { heardOutside } from '../kernel/vfs/seen.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined
let vfs: Vfs | undefined

afterEach(async () => {
  vfs?.release()
  await disk?.cleanup()
  disk = vfs = undefined
  vi.restoreAllMocks()
})

const noCall = undefined as unknown as Call
const [READ, WRITE] = [2n, 64n]
const text = (data: Uint8Array): string => new TextDecoder().decode(data)
const bytes = (data: string): Uint8Array => new TextEncoder().encode(data)

/** A file system whose handles' calls are listed as `write path at:text`; `before` runs first, and may refuse or wait. */
async function start (before: (call: string) => Promise<void> | void = () => {}): Promise<{ vfs: Vfs, calls: string[], root: string }> {
  disk = await createRealDiskFs()
  const calls: string[] = []
  const { fs } = disk.orivon
  const over: StoreFs = {
    ...fs,
    open: async (path, flags) => {
      const real = await fs.open(path, flags)
      const told = async (call: string): Promise<void> => { calls.push(call); await before(call) }
      return {
        ...real,
        read: async (opts) => { await told(`read ${path}`); return await real.read(opts) },
        write: async (opts) => { await told(`write ${path} ${String(opts.position)}:${text(opts.data)}`); return await real.write(opts) },
        sync: async () => { await told(`sync ${path}`); await real.sync() },
        close: async () => { await told(`close ${path}`); await real.close() }
      } as FileHandle
    }
  }
  vfs = new Vfs(over)
  return { vfs, calls, root: disk.root }
}

const open = async (path: string, oflags: number, rights: bigint, fdflags = 0): Promise<RegularFile> =>
  await openPath(vfs as Vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags }) as RegularFile
const make = async (path: string, rights = WRITE, fdflags = 0): Promise<RegularFile> => await open(path, Oflags.CREAT | Oflags.TRUNC, rights, fdflags)
/** Writes a text a byte at a time, as streams without a buffer do. */
const dribble = async (file: RegularFile, what: string): Promise<void> => { for (const one of what) await file.write(noCall, bytes(one)) }
const writes = (calls: readonly string[]): string[] => calls.filter((call) => call.startsWith('write'))

describe('small writes one after the other', () => {
  it('go to the store together after the first, and are all there once the file is closed', async () => {
    const { calls, root } = await start()
    const file = await make('/a')
    await dribble(file, 'one byte at a time')
    expect(writes(calls)).toEqual(['write a 0:o'])
    await file.release()
    expect(writes(calls)).toEqual(['write a 0:o', 'write a 1:ne byte at a time'])
    expect(await readFile(join(root, 'a'), 'utf8')).toBe('one byte at a time')
  })

  it('are there without another call a moment later', async () => {
    const { root } = await start()
    await dribble(await make('/a'), 'left alone')
    await vi.waitFor(async () => { expect(await readFile(join(root, 'a'), 'utf8')).toBe('left alone') })
  })

  it('keep the order they were made in, over two files', async () => {
    const { vfs, calls } = await start()
    const [a, b] = [await make('/a'), await make('/b')]
    await dribble(a, 'abc')
    await dribble(b, 'xyz')
    await dribble(a, 'def')
    await vfs.late.flush()
    expect(writes(calls)).toEqual(['write a 0:a', 'write a 1:bc', 'write b 0:x', 'write b 1:yz', 'write a 3:def'])
  })

  it('are one after the other in the store, never two at once', async () => {
    let under = 0
    let most = 0
    const { vfs } = await start(async (call) => {
      if (!call.startsWith('write')) return
      most = Math.max(most, ++under)
      await new Promise((resolve) => setTimeout(resolve, 3))
      under--
    })
    const file = await make('/a')
    for (let at = 0; at < 20; at++) await file.writeAt((at * 7) % 40, bytes('x'))
    await vfs.late.flush()
    expect(most).toBe(1)
  })

  it('are synced before an fsync answers, and none waits in a file opened to be synced', async () => {
    const { calls } = await start()
    const file = await make('/a')
    await dribble(file, 'abc')
    await file.sync()
    expect(calls.slice(-2)).toEqual(['write a 1:bc', 'sync a'])
    calls.length = 0
    await dribble(await make('/b', WRITE, Fdflags.SYNC), 'ab')
    expect(calls).toEqual(['write b 0:a', 'sync b', 'write b 1:b', 'sync b'])
  })

  it('are seen by the size, by another open file and by a look at the path once the kernel let them go', async () => {
    const { vfs } = await start()
    const file = await make('/a')
    await dribble(file, 'abcd')
    expect((await file.stat()).size).toBe(4n)
    await dribble(file, 'ef')
    expect(text(await (await open('/a', 0, READ)).read(noCall, 100))).toBe('abcdef')
    await dribble(file, 'gh')
    expect(vfs.late.holdsBack('path_filestat_get', [], () => undefined)).toBe(true)
    await vfs.late.flush()
    expect((await vfs.stat('/', '/a', true, undefined)).size).toBe(8n)
  })

  it('tell a refusal at the next call that can, once', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const full = Object.assign(new Error('no room'), { name: 'OrivonError', code: 'quota' })
    const { vfs } = await start((call) => { if (call.startsWith('write a 1')) throw full })
    const file = await make('/a')
    await dribble(file, 'abc')
    await vfs.late.flush()
    expect(said).toHaveBeenCalledOnce()
    await expect(file.write(noCall, bytes('d'))).rejects.toThrow('no room')
    await file.write(noCall, bytes('d'))
    await file.release()
  })

  it('tell a refusal to the close', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await start((call) => { if (call.startsWith('write a 1')) throw new Error('no room') })
    const file = await make('/a')
    await dribble(file, 'abc')
    await expect(file.release()).rejects.toThrow('no room')
  })
})

describe('what waits for the writes', () => {
  it('is every call that somebody else could notice, and no read, wait or clock', async () => {
    const late = new LateWrites()
    const kind = (fd: number): string => fd === 1 ? 'stream' : 'file'
    expect(late.holdsBack('proc_exit2', [], kind)).toBe(false)
    late.take({}, 0, new Uint8Array(1), async () => {}, () => {})
    const held = (name: string, ...args: unknown[]): boolean => late.holdsBack(name, args, kind)
    for (const [name, ...args] of [['proc_exit2'], ['path_open2'], ['path_rename'], ['fd_sync', 5], ['fd_write', 1], ['sock_send', 4], ['syscall', 206n], ['syscall', 211n], ['proc_signal']] as Array<[string, ...unknown[]]>) expect(held(name, ...args), name).toBe(true)
    for (const [name, ...args] of [['fd_write', 5], ['fd_read', 5], ['epoll_wait', 3], ['clock_time_get'], ['syscall', 80n]] as Array<[string, ...unknown[]]>) expect(held(name, ...args), name).toBe(false)
    await late.flush()
    expect(held('proc_exit2')).toBe(false)
  })
})

describe('a file a program reads and writes', () => {
  it('is read with its own writes in it, past its old end too', async () => {
    const { root } = await start()
    await writeFile(join(root, 'db'), '0123456789')
    const file = await open('/db', 0, READ | WRITE)
    for (let at = 0; at < 10; at++) expect(text(await file.readAt(at, 1))).toBe(String(at))
    await file.writeAt(3, bytes('abc'))
    await file.writeAt(14, bytes('z'))
    expect(text(await file.readAt(0, 100))).toBe('012abc6789\0\0\0\0z')
    await file.setSize(4)
    expect(text(await file.readAt(0, 100))).toBe('012a')
    await file.release()
    expect(await readFile(join(root, 'db'), 'utf8')).toBe('012a')
  })

  it.each([['the open file that reads', true], ['another one', false]])('has what is added at its end there, and not at its beginning: by %s', async (_, same) => {
    const { root } = await start()
    await writeFile(join(root, 'log'), 'begun:')
    const file = await open('/log', 0, READ | WRITE, same ? Fdflags.APPEND : 0)
    const adding = same ? file : await open('/log', 0, WRITE, Fdflags.APPEND)
    expect(text(await file.readAt(0, 6))).toBe('begun:')
    await adding.write(noCall, bytes('one,'))
    await adding.write(noCall, bytes('two'))
    expect(text(await file.readAt(0, 100))).toBe('begun:one,two')
    expect(await readFile(join(root, 'log'), 'utf8')).toBe('begun:one,two')
  })

  it('is asked of the store again once something came from outside', async () => {
    const { root } = await start()
    await writeFile(join(root, 'db'), 'old')
    const file = await open('/db', 0, READ | WRITE)
    expect(text(await file.readAt(0, 3))).toBe('old')
    await writeFile(join(root, 'db'), 'new')
    heardOutside()
    expect(text(await file.readAt(0, 3))).toBe('new')
  })

  it('holds what a plain array would, after a thousand random writes, cuts and reads', async () => {
    const { root } = await start()
    const file = await make('/db', READ | WRITE)
    let model = new Uint8Array(0)
    let state = 7
    const random = (most: number): number => { state = (state * 48271) % 2147483647; return state % most }
    for (let step = 0; step < 1000; step++) {
      const at = random(70_000)
      if (random(40) === 0) {
        const cut = new Uint8Array(at)
        cut.set(model.subarray(0, at))
        model = cut
        await file.setSize(at)
      } else if (random(3) > 0) {
        const data = Uint8Array.from({ length: 1 + random(random(5) === 0 ? 3000 : 12) }, () => random(256))
        if (at + data.length > model.length) { const longer = new Uint8Array(at + data.length); longer.set(model); model = longer }
        model.set(data, at)
        await file.writeAt(at, data)
      } else {
        const max = 1 + random(20_000)
        expect(Buffer.compare(await file.readAt(at, max), model.subarray(at, at + max)), `step ${String(step)}`).toBe(0)
      }
    }
    await file.release()
    expect(Buffer.compare(await readFile(join(root, 'db')), model)).toBe(0)
  })
})
