// The first bytes of a file and what it is, asked for as it is opened: what a thread of the program writes before the open has answered is read by it.

import { afterEach, expect, it } from 'vitest'
import type { FileHandle } from '../../../contracts/handles.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { Call } from '../kernel/types.js'
import { makeHardLink } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined
afterEach(async () => { await disk?.cleanup(); disk = undefined })

const noCall = undefined as unknown as Call
const [CREAT, READ, WRITE] = [1, 2n | 4n, 64n]
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

it.each([false, true])('a file opened while another thread writes it is read as that one left it (a site with hard links: %s)', async (linked) => {
  disk = await createRealDiskFs()
  const { orivon } = disk
  let during: (() => Promise<void>) | undefined
  const vfs = new Vfs(new Proxy(orivon.fs, {
    get: (fs, name) => name !== 'open'
      ? Reflect.get(fs, name) as unknown
      : async (path: string, flags: string): Promise<FileHandle> => {
        const handle = await fs.open(path, flags)
        if (path !== 'f' || flags !== 'r') return handle
        return new Proxy(handle, {
          get: (real, member) => member !== 'stat'
            ? typeof Reflect.get(real, member) === 'function' ? (Reflect.get(real, member) as (...args: unknown[]) => unknown).bind(real) : Reflect.get(real, member)
            : async () => {
              const stat = await real.stat()
              const run = during
              during = undefined
              await run?.()
              return stat
            }
        })
      }
  }))
  const open = async (path: string, oflags: number, rights: bigint) => await openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })
  const other = await open('other', CREAT, WRITE)
  await other.release()
  if (linked) await makeHardLink(vfs, undefined, '/', 'other', false, '/', 'other2')
  const writer = await open('f', CREAT, READ | WRITE)
  await writer.write(noCall, new TextEncoder().encode(`before${'.'.repeat(2000)}`))
  await vfs.late.flush()
  during = async () => { await (writer as unknown as { writeAt: (offset: number, data: Uint8Array) => Promise<number> }).writeAt(0, new TextEncoder().encode(`after!${'.'.repeat(3000)}`)) }
  const reader = await open('f', 0, READ)
  expect(during).toBeUndefined()
  expect([text(await reader.read(noCall, 6)), Number((await reader.stat(noCall)).size)]).toEqual(['after!', 3006])
  await reader.release()
  await writer.release()
  vfs.release()
})
