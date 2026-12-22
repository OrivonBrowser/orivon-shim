// What is read ahead is answered from memory only while nothing can have changed it: the file's own rules, and real
// programs that read after another writer, their own or the page.

import { writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileHandle, FileStat } from '../../../contracts/handles.js'
import { RegularFile } from '../kernel/vfs/file.js'
import { answered, Freshness, freshnessOf, MAX_AGE_MS } from '../kernel/vfs/fresh.js'
import { Nodes } from '../kernel/vfs/nodes.js'
import type { Call, Kernel } from '../kernel/types.js'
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

  it.each([
    ['the kernel wrote the file', (it: ReturnType<typeof counted>) => { it.node.changes++ }],
    ['something from outside arrived', (it: ReturnType<typeof counted>) => { it.fresh.heard() }],
    ['a moment passed', () => { vi.advanceTimersByTime(MAX_AGE_MS) }]
  ])('asks again once %s', async (_why, change) => {
    vi.useFakeTimers({ toFake: ['performance'] })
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

describe('what counts as news', () => {
  const kernel = {} as Kernel
  const call = (kind: string): Call => ({ kernel, process: { fds: { get: () => ({ file: { kind } }) } } }) as unknown as Call
  const heardBy = (name: string, kind: string, errno = 0): boolean => {
    const fresh = freshnessOf(kernel)
    const stamp = fresh.stamp(0)
    answered(call(kind), name, [3], errno)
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
    const folder = mkdtempSync(join(tmpdir(), 'orivon-wasix-perf-'))
    folders.push(folder)
    writeFileSync(join(folder, 'data'), content)
    return folder
  }

  it('sees what the page wrote before it said so', async () => {
    const dir = folderWith('old!old!')
    const stdin = new InputQueue()
    let out = ''
    const result = await runProgram(fixture('perf'), {
      guestSource: await buildGuest(esbuild),
      args: ['perf.wasm', 'told'],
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
    const result = await runProgram(fixture('perf'), { guestSource: await buildGuest(esbuild), args: ['perf.wasm', 'own'], dir })
    expect(result.stdout).toBe(['a 2 ab', 'a 2 XY', 'a 4 efgh', 'end 0 ', 'tail 2 ij', 'size 8 10', 'cut 1 a', ''].join('\n'))
  })
})
