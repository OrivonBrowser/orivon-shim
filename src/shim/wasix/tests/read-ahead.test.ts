// What is read ahead is answered from memory only while nothing can have changed it: the file's own rules, and real
// programs that read after another writer, their own or the page.

import { writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileHandle, FileStat } from '../../../contracts/handles.js'
import { RegularFile } from '../kernel/vfs/file.js'
import { answered, Freshness, MAX_AGE_MS } from '../kernel/vfs/fresh.js'
import { Nodes } from '../kernel/vfs/nodes.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { gate, type Gate } from './support/two-kernels.js'
import type { Call } from '../kernel/types.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'
import esbuild from 'esbuild'

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/** A file of `size` letters, and how often the store was asked. */
function counted (size: number): { file: RegularFile, fresh: Freshness, node: ReturnType<Nodes['of']>, reads: number[], stats: () => number } {
  const content = new TextEncoder().encode(Array.from({ length: size }, (_, at) => String.fromCharCode(97 + at % 26)).join(''))
  const reads: number[] = []
  let stats = 0
  const handle = {
    read: async ({ position, length }: { position: number, length: number }) => { reads.push(length); return content.slice(position, position + length) },
    stat: async (): Promise<FileStat> => { stats++; return { size, isFile: true, isDirectory: false, mtimeMs: 1 } },
    close: async () => {}
  } as unknown as FileHandle
  const fresh = new Freshness()
  const node = new Nodes().of('data')
  return { file: new RegularFile(handle, node, 0, 2n, fresh), fresh, node, reads, stats: () => stats }
}

afterEach(() => { vi.useRealTimers() })

describe('a regular file read a little at a time', () => {
  // What is read ahead goes stale with age, so the clock stands still unless a case moves it: a busy computer must not.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }) })

  it('asks the store once, and knows where the file ends', async () => {
    const { file, reads } = counted(10)
    const got: string[] = []
    for (let part = await file.read(undefined, 3); part.length > 0; part = await file.read(undefined, 3)) got.push(text(part))
    expect(got).toEqual(['abc', 'def', 'ghi', 'j'])
    expect(await file.read(undefined, 3)).toHaveLength(0)
    expect(reads).toEqual([1 << 16])
  })

  it('asks for exactly what is wanted where the read does not go on from the last one', async () => {
    const { file, reads } = counted(200_000)
    await file.readAt(100_000, 16)
    await file.readAt(5_000, 16)
    expect(reads).toEqual([16, 16])
  })

  it('reads ahead again where a read skips a little way forward, as a program going from line to line does', async () => {
    const { file, reads } = counted(200_000)
    await file.readAt(100_000, 1024)
    for (let at = 100_007; at < 104_000; at += 7) await file.readAt(at, 1024)
    expect(reads).toHaveLength(2)
  })

  it.each([
    ['the kernel wrote the file', (it: ReturnType<typeof counted>) => { it.node.changes++ }],
    ['something from outside arrived', (it: ReturnType<typeof counted>) => { it.fresh.heard() }],
    ['a moment passed', () => { vi.advanceTimersByTime(MAX_AGE_MS) }]
  ])('asks again once %s', async (_why, change) => {
    const held = counted(10)
    await held.file.read(undefined, 2)
    await held.file.read(undefined, 2)
    expect(held.reads).toHaveLength(1)
    change(held)
    expect(text(await held.file.read(undefined, 2))).toBe('ef')
    expect(held.reads).toHaveLength(2)
  })

  it('keeps a stat only as long as the bytes', async () => {
    const { file, fresh, stats } = counted(10)
    await file.stat()
    await file.stat()
    expect(stats()).toBe(1)
    fresh.heard()
    await file.stat()
    expect(stats()).toBe(2)
  })
})

describe('a read or a stat that is on its way', () => {
  const stat = { size: 4, isFile: true, isDirectory: false, mtimeMs: 1 }
  /** A file whose store hears news while it answers, as one thread's message does beside another's read. */
  function busy (): { file: RegularFile, asked: () => number } {
    let asked = 0
    const fresh = new Freshness()
    const handle = {
      read: async () => { asked++; fresh.heard(); return new TextEncoder().encode('abcd') },
      stat: async () => { asked++; fresh.heard(); return stat }
    } as unknown as FileHandle
    return { file: new RegularFile(handle, new Nodes().of('data'), 0, 2n, fresh), asked: () => asked }
  }

  it('keeps nothing of an answer that news overtook', async () => {
    const { file, asked } = busy()
    await file.readAt(0, 2)
    await file.readAt(0, 2)
    await file.stat()
    await file.stat()
    expect(asked()).toBe(4)
  })

  it('lets what opening saw grow old, so that a program watching a file by the clock sees it change', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    let stats = 0
    const handle = { stat: async () => { stats++; return stat } } as unknown as FileHandle
    const fresh = new Freshness()
    const file = new RegularFile(handle, new Nodes().of('data'), 0, 2n, fresh, { stat, stamp: fresh.stamp(0) })
    await file.stat()
    expect(stats).toBe(0)
    vi.advanceTimersByTime(MAX_AGE_MS)
    await file.stat()
    expect(stats).toBe(1)
  })
})

describe('two files read in turn', () => {
  it('move about their own size, not a read ahead for each step', async () => {
    const fresh = new Freshness()
    let moved = 0
    const open = (): RegularFile => {
      const content = new Uint8Array(1 << 19)
      const handle = {
        read: async ({ position, length }: { position: number, length: number }) => {
          const part = content.slice(position, position + length)
          moved += part.length
          return part
        }
      } as unknown as FileHandle
      return new RegularFile(handle, new Nodes().of('data'), 0, 2n, fresh)
    }
    const [a, b] = [open(), open()]
    while ((await a.read(undefined, 1024)).length > 0) await b.read(undefined, 1024)
    expect(moved).toBeLessThan((1 << 20) + (1 << 18))
  })

  it('reads ahead again once a file is left in peace', async () => {
    const one = counted(200_000)
    await one.file.read(undefined, 10)
    one.fresh.heard()
    await one.file.read(undefined, 10)
    await one.file.read(undefined, 10)
    await one.file.read(undefined, 10)
    expect(one.reads).toEqual([1 << 16, 10, 1 << 16])
  })
})

describe('what counts as news', () => {
  const call = (kind: string): Call => ({ fds: { get: () => ({ file: { kind } }) } }) as unknown as Call
  const heardBy = (name: string, kind: string, errno = 0): boolean => {
    const fresh = new Freshness()
    const stamp = fresh.stamp(0)
    answered(fresh, call(kind), name, [3], errno)
    return !fresh.holds(stamp, 0)
  }

  it('is what a program reads from a pipe or the page, or asks of a path, and not a file of its own', () => {
    expect(heardBy('fd_read', 'file')).toBe(false)
    expect(heardBy('fd_write', 'pipe')).toBe(false)
    expect(heardBy('fd_read', 'pipe')).toBe(true)
    expect(heardBy('poll_oneoff', 'file')).toBe(true)
    expect(heardBy('path_filestat_get', 'file')).toBe(true)
    expect(heardBy('path_open2', 'file')).toBe(false)
    expect(heardBy('path_open2', 'file', 44)).toBe(true)
  })
})

describe('a program on the host', () => {
  const folders: string[] = []
  afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })
  const folderWith = (content: string): string => {
    const folder = mkdtempSync(join(tmpdir(), 'orivon-wasix-read-ahead-'))
    folders.push(folder)
    writeFileSync(join(folder, 'data'), content)
    return folder
  }

  it('sees what the page wrote before it said so', async () => {
    const dir = folderWith('old!old!')
    const stdin = new InputQueue()
    let out = ''
    const result = await runProgram(fixture('read-ahead'), {
      guestSource: await buildGuest(esbuild),
      args: ['read-ahead.wasm', 'told'],
      dir,
      stdin,
      stdout: (data) => {
        out += text(data)
        if (out === 'first 4 old!\n') {
          writeFileSync(join(dir, 'data'), 'old!new!')
          stdin.push(new TextEncoder().encode('go\n'))
          stdin.end()
        }
      }
    })
    expect(result.code).toBe(0)
    expect(out).toBe('first 4 old!\nthen 4 new!\n')
  })

  it('sees what its other descriptors wrote, appended and cut', async () => {
    const dir = folderWith('')
    const result = await runProgram(fixture('read-ahead'), { guestSource: await buildGuest(esbuild), args: ['read-ahead.wasm', 'own'], dir })
    expect(result.stdout).toBe(['a 2 ab', 'a 2 XY', 'a 4 efgh', 'end 0 ', 'tail 2 ij', 'size 8 10', 'cut 1 a', ''].join('\n'))
  })
})

describe('a file that is opened while another writes it and lets it go', () => {
  it('is read, and measured, as it was left', async () => {
    const disk = await createRealDiskFs()
    let held: Gate | undefined
    let looked: Promise<unknown> | undefined
    const open = async (path: string, flags: string): Promise<FileHandle> => {
      const handle = await disk.orivon.fs.open(path, flags as never)
      const mine = held
      held = undefined
      if (mine === undefined) return handle
      return {
        ...handle,
        read: async (asked) => { const bytes = handle.read(asked); looked = bytes; return await bytes },
        stat: async () => { const stat = await handle.stat(); mine.reach(); await mine.wait; return stat }
      }
    }
    const vfs = new Vfs(new Proxy(disk.orivon.fs, { get: (fs, name) => name === 'open' ? open : Reflect.get(fs, name) as unknown }))
    const opened = async (rights: bigint): Promise<RegularFile> => await openPath(vfs, undefined, { base: '/', path: 'file', follow: true, oflags: 0, rights, fdflags: 0 }) as RegularFile
    try {
      writeFileSync(join(disk.root, 'file'), 'as it was')
      const writer = await opened(2n | 64n)
      const slow = held = gate()
      const reading = opened(2n)
      await slow.reached
      await looked
      await writer.writeAt(0, new TextEncoder().encode('as the writer left it'))
      await writer.release()
      slow.open()
      const reader = await reading
      expect(await reader.size()).toBe(21)
      expect(text(await reader.readAt(0, 64))).toBe('as the writer left it')
      await reader.release()
    } finally {
      vfs.release()
      await disk.cleanup()
    }
  })
})
