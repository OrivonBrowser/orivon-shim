// Extended attributes changed by two threads at once: each change is of the whole set, so they are made one at a time.

import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import { linuxXattr } from '../kernel/calls/linux-xattr.js'
import type { Kernel } from '../kernel/types.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { openPath } from '../kernel/vfs/open.js'
import { host, testCall, testKernel, type TestCall } from './support/kernel-call.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

function text (call: TestCall, value: string): bigint {
  const bytes = new TextEncoder().encode(`${value}\0`)
  const at = call.place(bytes.length)
  call.memory.bytes(at, bytes.length).set(bytes)
  return BigInt(at)
}

describe('two attributes set on one file at once', () => {
  it('are both kept', async () => {
    disk = await createRealDiskFs()
    const kernel = { ...testKernel(), options: { fs: disk.orivon.fs } } as unknown as Kernel
    const call = testCall(kernel)
    const file = await openPath(vfsFor(kernel), call, { base: '/', path: '/dev/shm/f', follow: true, oflags: Oflags.CREAT, rights: 64n, fdflags: 0 })
    await file.release()
    const path = text(call, '/dev/shm/f')
    const set = async (name: string): Promise<unknown> => await host(linuxXattr[5])(call, path, text(call, name), text(call, 'v'), 1n, 0n)
    expect(await Promise.all([set('user.a'), set('user.b')])).toEqual([0, 0])
    const list = call.place(64)
    const length = await host(linuxXattr[11])(call, path, BigInt(list), 64n) as number
    expect(new TextDecoder().decode(call.memory.bytes(list, length).slice())).toBe('user.a\0user.b\0')
  })
})
