// A folder reached by its descriptor's path, `/proc/self/fd/N`, is the folder: what a call does there is done to it, and
// goes on being so once the number holds something else.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { filePathCalls } from '../kernel/calls/files-path.js'
import { linuxPaths } from '../kernel/calls/linux-paths.js'
import { linuxSpace } from '../kernel/calls/linux-space.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { host, testCall, testKernel, type TestCall } from './support/kernel-call.js'

const O = { DIRECTORY: 0x2000n, PATH: 0x10000n, TMPFILE: 0x20000n, WRONLY: 0x10000000n }
const AT_FDCWD = -100n

let disk: RealDiskFs
let call: TestCall
let work: number

beforeEach(async () => {
  disk = await createRealDiskFs()
  await mkdir(join(disk.root, 'work'))
  await mkdir(join(disk.root, 'old'))
  await writeFile(join(disk.root, 'work', 'a.txt'), 'a')
  const kernel = testKernel()
  Object.assign(kernel.options, { fs: disk.orivon.fs })
  call = testCall(kernel)
  Object.assign(call.process, { fds: call.fds, env: [], umask: 0o022 })
  work = call.fds.add(vfsFor(kernel).openDirectory('/work'))
})

afterEach(async () => { await disk.cleanup() })

/** A path in the program's memory, ended by a NUL as the C library passes it. */
function text (path: string): { at: number, length: number } {
  const bytes = new TextEncoder().encode(`${path}\0`)
  const at = call.place(bytes.length)
  call.memory.bytes(at, bytes.length).set(bytes)
  return { at, length: bytes.length - 1 }
}

const openat = async (path: string, flags: bigint): Promise<number> =>
  await host(linuxPaths[56])(call, AT_FDCWD, BigInt(text(path).at), flags) as number

const byPath = (): string => `/proc/self/fd/${work}`

describe('a folder by its descriptor\'s path', () => {
  it('is held by an O_PATH descriptor after the first number is closed and used again', async () => {
    const held = await openat(byPath(), O.PATH)
    await call.fds.close(work)
    expect(call.fds.add(vfsFor(call.kernel).openDirectory('/old'))).toBe(work)
    expect((call.fds.need(held).file as unknown as { base: () => string }).base()).toBe('/work')
  })

  it('answers statfs as the folder does', async () => {
    const magic = async (path: string): Promise<bigint> => {
      const buf = call.place(120)
      await host(linuxSpace[43])(call, BigInt(text(path).at), BigInt(buf))
      return call.memory.readU64(buf)
    }
    expect(await magic(byPath())).toBe(await magic('/work'))
  })

  it('has the times of a file in it set', async () => {
    const path = text(`${byPath()}/a.txt`)
    await host(filePathCalls.path_filestat_set_times)(call, work, 1, path.at, path.length, 0n, 5_000_000_000n, 4)
    expect((await vfsFor(call.kernel).stat('/', '/work/a.txt', true, undefined)).mtimNs).toBe(5_000_000_000n)
  })

  it('loses the file with no name made through it once that file is closed', async () => {
    const unnamed = await openat(byPath(), O.DIRECTORY | O.WRONLY | O.TMPFILE)
    await call.fds.close(unnamed)
    expect(await readdir(join(disk.root, 'work'))).toEqual(['a.txt'])
  })

  it('has names made, linked, renamed and removed in it', async () => {
    const from = text(`${byPath()}/a.txt`)
    const to = text(`${byPath()}/b.txt`)
    await host(filePathCalls.path_link)(call, work, 0, from.at, from.length, work, to.at, to.length)
    await host(filePathCalls.path_unlink_file)(call, work, from.at, from.length)
    const made = text(`${byPath()}/d`)
    await host(filePathCalls.path_create_directory)(call, work, made.at, made.length)
    const moved = text(`${byPath()}/d/c.txt`)
    await host(filePathCalls.path_rename)(call, work, to.at, to.length, work, moved.at, moved.length)
    expect(await readFile(join(disk.root, 'work', 'd', 'c.txt'), 'utf8')).toBe('a')
    await expect(stat(join(disk.root, 'work', 'a.txt'))).rejects.toThrow()
  })
})
