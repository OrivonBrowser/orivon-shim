// The Linux file calls that take two steps on the site's files, with something going wrong or somebody writing between
// the steps: neither the file moved nor bytes another wrote are lost.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { encodeRecord, LINK_DIR } from '../../fs/link-store.js'
import { recordNameFor } from '../../fs/store-keys.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { createAttributes } from '../kernel/jobs/attributes.js'
import { GuestMemory } from '../../wasi/memory.js'
import { fileDescriptorCalls } from '../kernel/calls/files-fd.js'
import { linuxFamily } from '../kernel/calls/linux.js'
import type { Call } from '../kernel/types.js'
import { RegularFile } from '../kernel/vfs/file.js'
import { Freshness } from '../kernel/vfs/fresh.js'
import { Nodes } from '../kernel/vfs/nodes.js'

const RENAMEAT2 = 276
const FALLOCATE = 47
const AT_FDCWD = -2n
const NOREPLACE = 1n

const syscall = linuxFamily()['syscall'] as unknown as (call: Call, number: number, ...args: bigint[]) => Promise<number>
let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

/** A call of a program whose memory holds `texts`, each at the pointer answered for it. */
function callOf (fs: unknown, texts: readonly string[], file?: unknown): { call: Call, at: bigint[] } {
  const raw = new WebAssembly.Memory({ initial: 1 })
  const memory = new GuestMemory()
  memory.bind(raw)
  const at = texts.map((text, index) => {
    const pointer = 16 + index * 256
    new Uint8Array(raw.buffer).set(new TextEncoder().encode(`${text}\0`), pointer)
    return BigInt(pointer)
  })
  const call = { kernel: { options: { fs }, processes: new Map() }, process: { cwd: '/', env: [], attributes: createAttributes('/program', undefined, false) }, memory, fds: { need: () => ({ file }), get: () => file === undefined ? undefined : { file } } }
  return { call: call as unknown as Call, at }
}

describe('renameat2 with RENAME_NOREPLACE', () => {
  it('answers for the move that was made when what follows it is refused', async () => {
    const { root, orivon } = disk = await createRealDiskFs()
    writeFileSync(join(root, 'a'), 'the only copy')
    // The times and modes kept of files are read once a file has moved.
    mkdirSync(join(root, LINK_DIR))
    writeFileSync(join(root, LINK_DIR, recordNameFor('kept')), encodeRecord('kept', { mode: 0o700 }))
    const fs = new Proxy(orivon.fs as object, {
      get: (target, name) => name === 'readFile' ? async () => { throw Object.assign(new Error('unreadable'), { code: 'internal' }) } : Reflect.get(target, name) as unknown
    })
    const { call, at: [from, to] } = callOf(fs, ['a', 'b'])
    expect(await syscall(call, RENAMEAT2, AT_FDCWD, from as bigint, AT_FDCWD, to as bigint, NOREPLACE, 0n)).toBe(0)
    expect(readFileSync(join(root, 'b'), 'utf8')).toBe('the only copy')
  })

  it('leaves no claimed name behind where the file did not move', async () => {
    const { root, orivon } = disk = await createRealDiskFs()
    writeFileSync(join(root, 'a'), 'still here')
    const fs = new Proxy(orivon.fs as object, {
      get: (target, name) => name === 'rename' ? async () => { throw Object.assign(new Error('refused'), { code: 'internal' }) } : Reflect.get(target, name) as unknown
    })
    const { call, at: [from, to] } = callOf(fs, ['a', 'b'])
    expect(await syscall(call, RENAMEAT2, AT_FDCWD, from as bigint, AT_FDCWD, to as bigint, NOREPLACE, 0n)).toBeLessThan(0)
    expect(readFileSync(join(root, 'a'), 'utf8')).toBe('still here')
    expect(() => readFileSync(join(root, 'b'))).toThrow('ENOENT')
  })
})

describe('fallocate', () => {
  /** A file of `bytes`, whose every stat is followed at once by `after`: another's write between the size and what is done with it. */
  function fileOf (bytes: Uint8Array, after: (write: (position: number, data: Uint8Array) => void) => void): { file: RegularFile, bytes: () => Uint8Array } {
    let held = bytes
    const write = (position: number, data: Uint8Array): void => {
      const next = new Uint8Array(Math.max(held.length, position + data.length))
      next.set(held)
      next.set(data, position)
      held = next
    }
    const handle = {
      read: async ({ position, length }: { position: number, length: number }) => held.slice(position, position + length),
      write: async ({ position, data }: { position: number, data: Uint8Array }) => { write(position, data); return data.length },
      stat: async () => {
        const stat = { size: held.length, isFile: true, isDirectory: false, mtimeMs: 0 }
        after(write)
        return stat
      },
      truncate: async (length: number) => { const next = new Uint8Array(length); next.set(held.subarray(0, length)); held = next },
      sync: async () => {},
      close: async () => {}
    }
    return { file: new RegularFile(handle, new Nodes().of('f'), 0, 0xffn, new Freshness()), bytes: () => held }
  }

  it('fd_allocate, which posix_fallocate may be, cuts nothing another wrote either', async () => {
    const { file, bytes } = fileOf(Uint8Array.of(1, 2), (write) => { write(10, Uint8Array.of(9, 9)) })
    const { call } = callOf(undefined, [], file)
    const allocate = fileDescriptorCalls['fd_allocate'] as unknown as (call: Call, fd: number, offset: bigint, len: bigint) => Promise<number>
    Object.assign(file, { rightsBase: (1n << 64n) - 1n })
    expect(await allocate(call, 3, 0n, 6n)).toBe(0)
    expect([...bytes()]).toEqual([1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 9, 9])
  })

  it('never cuts what another wrote past its end after the size was read', async () => {
    const { file, bytes } = fileOf(Uint8Array.of(1, 2), (write) => { write(10, Uint8Array.of(9, 9)) })
    const { call } = callOf(undefined, [], file)
    expect(await syscall(call, FALLOCATE, 3n, 0n, 0n, 6n, 0n, 0n)).toBe(0)
    expect([...bytes()]).toEqual([1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 9, 9])
  })

  it('asks the store for the size, not what it answered a moment ago', async () => {
    const { file, bytes } = fileOf(Uint8Array.of(1, 2), () => {})
    await file.size()
    // Another program's write, which this kernel is not told of.
    const grown = file as unknown as { current: () => Promise<{ size: number }> }
    const real = grown.current.bind(file)
    let wrote = false
    grown.current = async () => {
      if (!wrote) { wrote = true; await file.writeAt(2, Uint8Array.of(3, 4, 5, 6)) }
      return await real()
    }
    const { call } = callOf(undefined, [], file)
    expect(await syscall(call, FALLOCATE, 3n, 0n, 0n, 4n, 0n, 0n)).toBe(0)
    expect([...bytes()]).toEqual([1, 2, 3, 4, 5, 6])
  })
})

describe('a read of a file that was mapped', () => {
  it('reads the file where the last mapping went while the size was asked for, never the pages it gave back', async () => {
    const node = new Nodes().of('f')
    let given = false
    // As the arena: pages given back read as zeros.
    node.mapped = {
      read: (_offset, max) => given ? new Uint8Array(max) : Uint8Array.of(1, 2, 3), wrote: () => {}, resized: () => {},
      end: 0, ordered: async (task) => await task()
    }
    const handle = {
      read: async () => Uint8Array.of(1, 2, 3),
      write: async () => 0,
      stat: async () => {
        node.mapped = undefined
        given = true
        return { size: 3, isFile: true, isDirectory: false, mtimeMs: 0 }
      },
      truncate: async () => {},
      sync: async () => {},
      close: async () => {}
    }
    expect([...await new RegularFile(handle, node, 0, 0xffn, new Freshness()).readAt(0, 3)]).toEqual([1, 2, 3])
  })
})
