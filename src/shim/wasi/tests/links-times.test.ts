// Links and file times, which orivon.fs has none of: the shim keeps them, so what a WASI program makes a Node program of
// the same site sees, and the other way round. Each case loads the host and fs/ afresh, since both hold that state.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostHarness } from './support/host-harness.js'

const ROOT_FD = 3
const FOLLOW = 1
const CREAT = 1
const PATH = 0
const PATH2 = 128
const OUT = 512
const BUF = 1024
const IOV = 768
const STAT = 600
const READ = 1n << 1n
const WRITE = 1n << 6n

let h: HostHarness
let Errno: typeof import('../errno.js').Errno
let shimFs: typeof import('../../fs/fs.js')

beforeEach(async () => {
  vi.resetModules()
  const harness = await import('./support/host-harness.js')
  h = await harness.createHostHarness()
  vi.stubGlobal('orivon', h.disk.orivon)
  Errno = (await import('../errno.js')).Errno
  shimFs = await import('../../fs/fs.js')
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await h.cleanup()
})

const at = (path: string, ptr = PATH): [number, number] => [ptr, h.put(ptr, path)]

async function open (path: string, dirflags = FOLLOW, oflags = 0): Promise<{ errno: number, fd: number }> {
  const errno = await h.call('path_open', ROOT_FD, dirflags, ...at(path), oflags, READ | WRITE, 0n, 0, OUT)
  return { errno, fd: h.u32(OUT) }
}

async function create (path: string, text: string): Promise<number> {
  const { errno, fd } = await open(path, FOLLOW, CREAT)
  expect(errno).toBe(Errno.SUCCESS)
  h.iovec(IOV, BUF, h.put(BUF, text))
  expect(await h.call('fd_write', fd, IOV, 1, OUT)).toBe(Errno.SUCCESS)
  return fd
}

const symlink = async (target: string, path: string): Promise<number> =>
  await h.call('path_symlink', ...at(target, PATH2), ROOT_FD, ...at(path))

async function stat (path: string, flags = FOLLOW): Promise<{ errno: number, type: number, nlink: bigint, size: bigint, atim: bigint, mtim: bigint }> {
  const errno = await h.call('path_filestat_get', ROOT_FD, flags, ...at(path), STAT)
  const type = new DataView(h.memory.buffer).getUint8(STAT + 16)
  return { errno, type, nlink: h.u64(STAT + 24), size: h.u64(STAT + 32), atim: h.u64(STAT + 40), mtim: h.u64(STAT + 48) }
}

describe('symbolic links', () => {
  it('a link made by the program is followed, read, listed as a link, and seen by fs.readlink', async () => {
    await create('target', 'hello')
    expect(await symlink('target', 'link')).toBe(Errno.SUCCESS)
    expect((await stat('link')).size).toBe(5n)
    const own = await stat('link', 0)
    expect([own.type, own.size]).toEqual([7, 6n])
    expect(await h.call('path_readlink', ROOT_FD, ...at('link'), BUF, 64, OUT)).toBe(Errno.SUCCESS)
    expect(h.text(BUF, h.u32(OUT))).toBe('target')
    expect(await shimFs.promises.readlink('link')).toBe('target')
    expect(await shimFs.promises.readFile('link', 'utf8')).toBe('hello')
    expect((await open('link', 0)).errno).toBe(Errno.LOOP)
  })

  it('cuts readlink to the buffer, and answers EINVAL for what is not a link', async () => {
    await create('target', 'x')
    await symlink('target', 'link')
    expect(await h.call('path_readlink', ROOT_FD, ...at('link'), BUF, 3, OUT)).toBe(Errno.SUCCESS)
    expect([h.u32(OUT), h.text(BUF, 3)]).toEqual([3, 'tar'])
    expect(await h.call('path_readlink', ROOT_FD, ...at('target'), BUF, 64, OUT)).toBe(Errno.INVAL)
  })

  it('follows a link a Node program made, a chain of them, and a link to a directory', async () => {
    await shimFs.promises.mkdir('dir')
    await shimFs.promises.writeFile('dir/file', 'abc')
    await shimFs.promises.symlink('dir', 'via')
    await shimFs.promises.symlink('via/file', 'again')
    expect((await stat('again')).size).toBe(3n)
    expect((await stat('via/file')).size).toBe(3n)
    expect((await open('again')).errno).toBe(Errno.SUCCESS)
  })

  it('takes an absolute target as the program names its directories, and refuses one outside them', async () => {
    await create('target', 'hello')
    await symlink('/target', 'abs')
    expect((await stat('abs')).size).toBe(5n)
    await symlink('../../outside', 'out')
    expect((await stat('out')).errno).toBe(Errno.NOTCAPABLE)
    await symlink('loop', 'loop')
    expect((await stat('loop')).errno).toBe(Errno.LOOP)
  })

  it('unlink removes the link and not its target, and rename moves it', async () => {
    await create('target', 'hello')
    await symlink('target', 'link')
    expect(await h.call('path_rename', ROOT_FD, ...at('link'), ROOT_FD, ...at('moved', PATH2))).toBe(Errno.SUCCESS)
    expect(await shimFs.promises.readlink('moved')).toBe('target')
    expect(await h.call('path_unlink_file', ROOT_FD, ...at('moved'))).toBe(Errno.SUCCESS)
    expect((await stat('moved', 0)).errno).toBe(Errno.NOENT)
    expect((await stat('target')).size).toBe(5n)
  })

  it('refuses a name that exists, a missing folder and an empty target', async () => {
    await create('here', 'x')
    expect(await symlink('a', 'here')).toBe(Errno.EXIST)
    expect(await symlink('a', 'no/such')).toBe(Errno.NOENT)
    expect(await symlink('', 'empty')).toBe(Errno.NOENT)
    expect(await symlink('a', 'slash/')).toBe(Errno.NOENT)
  })

})

describe('hard links', () => {
  const link = async (from: string, to: string): Promise<number> =>
    await h.call('path_link', ROOT_FD, 0, ...at(from), ROOT_FD, ...at(to, PATH2))
  const inode = async (path: string): Promise<bigint> => {
    await stat(path, 0)
    return h.u64(STAT + 8)
  }

  it('gives a file a second name: one inode, the count, the same bytes, and fs.stat says the same', async () => {
    const fd = await create('a', 'x')
    expect(await link('a', 'b')).toBe(Errno.SUCCESS)
    expect([(await stat('a')).nlink, (await stat('b')).nlink]).toEqual([2n, 2n])
    expect(await inode('b')).toBe(await inode('a'))
    // Opened before the link was made, and written after.
    h.iovec(IOV, BUF, h.put(BUF, 'yz'))
    expect(await h.call('fd_write', fd, IOV, 1, OUT)).toBe(Errno.SUCCESS)
    expect(await shimFs.promises.readFile('b', 'utf8')).toBe('xyz')
    const [first, second] = [await shimFs.promises.stat('a'), await shimFs.promises.stat('b')]
    expect([first.nlink, second.nlink, first.ino === second.ino]).toEqual([2, 2, true])
  })

  it('reads and writes through a name a Node program made', async () => {
    await shimFs.promises.writeFile('a', 'one')
    await shimFs.promises.link('a', 'b')
    const { errno, fd } = await open('b')
    expect(errno).toBe(Errno.SUCCESS)
    h.iovec(IOV, BUF, h.put(BUF, 'two'))
    expect(await h.call('fd_write', fd, IOV, 1, OUT)).toBe(Errno.SUCCESS)
    expect(await shimFs.promises.readFile('a', 'utf8')).toBe('two')
  })

  it('unlink leaves the other name its bytes, and a rename onto the other name changes nothing', async () => {
    await create('a', 'x')
    await link('a', 'b')
    expect(await h.call('path_rename', ROOT_FD, ...at('a'), ROOT_FD, ...at('b', PATH2))).toBe(Errno.SUCCESS)
    expect((await stat('a')).nlink).toBe(2n)
    expect(await h.call('path_unlink_file', ROOT_FD, ...at('a'))).toBe(Errno.SUCCESS)
    expect((await stat('a')).errno).toBe(Errno.NOENT)
    const left = await stat('b')
    expect([left.errno, left.nlink, left.size]).toEqual([Errno.SUCCESS, 1n, 1n])
  })

  it('refuses a name that exists, a missing file and a folder', async () => {
    await create('a', 'x')
    await shimFs.promises.mkdir('d')
    expect(await link('a', 'a')).toBe(Errno.EXIST)
    expect(await link('missing', 'b')).toBe(Errno.NOENT)
    expect(await link('d', 'b')).toBe(Errno.PERM)
  })
})

describe('file times', () => {
  const ATIM = 1
  const MTIM = 4

  it('keeps the nanoseconds a program sets, and fs.stat reads the same', async () => {
    const fd = await create('f', 'x')
    expect(await h.call('fd_filestat_set_times', fd, 5_000_000_001n, 6_000_000_001n, ATIM | MTIM)).toBe(Errno.SUCCESS)
    const found = await stat('f')
    expect([found.atim, found.mtim, found.nlink]).toEqual([5_000_000_001n, 6_000_000_001n, 1n])
    const node = await shimFs.promises.stat('f')
    expect([node.atimeMs, node.mtimeMs]).toEqual([5000, 6000])
  })

  it('reads the times a Node program set', async () => {
    await shimFs.promises.writeFile('f', 'x')
    await shimFs.promises.utimes('f', 10, 20)
    const found = await stat('f')
    expect([found.atim, found.mtim]).toEqual([10_000_000_000n, 20_000_000_000n])
  })

  it('sets them by path, on a directory and on a link itself, and keeps them across a rename', async () => {
    await shimFs.promises.mkdir('d')
    await create('t', 'x')
    await symlink('t', 'l')
    const set = async (path: string, flags: number): Promise<number> =>
      await h.call('path_filestat_set_times', ROOT_FD, flags, ...at(path), 7_000_000_000n, 8_000_000_000n, ATIM | MTIM)
    expect(await set('d', 0)).toBe(Errno.SUCCESS)
    expect((await stat('d')).mtim).toBe(8_000_000_000n)
    expect(await set('l', 0)).toBe(Errno.SUCCESS)
    expect((await stat('l', 0)).mtim).toBe(8_000_000_000n)
    expect((await stat('t')).mtim).not.toBe(8_000_000_000n)
    expect(await h.call('path_rename', ROOT_FD, ...at('d'), ROOT_FD, ...at('e', PATH2))).toBe(Errno.SUCCESS)
    expect((await stat('e')).mtim).toBe(8_000_000_000n)
  })

  it('a write makes the times the host\'s again', async () => {
    const fd = await create('f', 'x')
    await h.call('fd_filestat_set_times', fd, 0n, 6_000_000_000n, MTIM)
    h.iovec(IOV, BUF, h.put(BUF, 'more'))
    await h.call('fd_write', fd, IOV, 1, OUT)
    expect((await stat('f')).mtim).not.toBe(6_000_000_000n)
  })
})
