// What a program writes goes to the site's store as those bytes alone: the call to the browser copies the whole buffer a view lies in.

import { afterEach, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { createAttributes } from '../kernel/jobs/attributes.js'
import type { Call } from '../kernel/types.js'
import { openPath } from '../kernel/vfs/open.js'
import type { Positioned } from '../kernel/vfs/positioned.js'
import { Vfs } from '../kernel/vfs/vfs.js'
import { testCall } from './support/kernel-call.js'

let disk: RealDiskFs | undefined
afterEach(async () => { await disk?.cleanup(); disk = undefined })

it('hands over the bytes written and no others', async () => {
  disk = await createRealDiskFs()
  const given: Uint8Array[] = []
  const { open } = disk.orivon.fs
  const fs = Object.assign(Object.create(disk.orivon.fs) as typeof disk.orivon.fs, {
    open: async (...args: Parameters<typeof open>) => {
      const handle = await open(...args)
      return { ...handle, write: async (options: { position: number, data: Uint8Array }) => { given.push(options.data); return await handle.write(options) } }
    }
  })
  const call = Object.assign(testCall(), { process: { pid: 1, cwd: '/', umask: 0o22, attributes: createAttributes('/program', undefined, false) } }) as unknown as Call
  const file = await openPath(new Vfs(fs), call, { base: '/', path: '/made', follow: true, oflags: 1, rights: 66n, fdflags: 0 }) as Positioned
  const archive = Uint8Array.from({ length: 1 << 20 }, (_, n) => n * 7 + (n >> 8))
  await file.write(call, archive.subarray(100, 60_100))
  await file.release()
  expect(given.filter(({ length }) => length > 0).map(({ byteLength, buffer }) => [byteLength, buffer.byteLength])).toEqual([[60_000, 60_000]])
  expect(Buffer.compare(await disk.orivon.fs.readFile('made'), archive.subarray(100, 60_100))).toBe(0)
})
