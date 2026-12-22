// The table says which synchronous fs calls need a Worker of a site whose manifest sets `crossOriginIsolated`: the
// handle-based ones (`openSync`, `closeSync`, `readSync`, `writeSync`, `fstatSync`, `fchmodSync`, a non-`w`
// `writeFileSync` flag, `appendFileSync`), because only a Worker's synchronous channel can hold a file open across
// calls. Without a channel nothing can open a file, so no descriptor exists and the descriptor calls find none; with
// the page's channel, which has no `open`, `openSync` refuses by name. `readlinkSync` is a path call: it needs the
// channel to ask whether the path exists, and refuses by name without one.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const unsupported = { code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' }

/** A Worker with no shared memory: no synchronous channel at all, and a page `orivon` that holds no synchronous fs. */
function installNoChannel (): void {
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: {} } as unknown as Orivon)
}

/** The page's channel: the path-based members and no `open`. */
function installPageChannel (): void {
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    [SYNCHRONOUS]: { fs: { stat: () => ({ size: 1, isFile: true, isDirectory: false, mtimeMs: 0 }), readFile: () => new Uint8Array(1), writeFile: () => {} } }
  } as unknown as Orivon)
}

/** A Worker's channel, with an `open` that hands back a handle whose methods answer at once. */
function installWorkerChannel (): void {
  const fake = createFakeFileHandle(new Uint8Array([1, 2, 3, 4]))
  const wire = {
    read: ({ position, length }: { position: number, length: number }) => fake.bytes().slice(position, position + length),
    write: ({ data }: { position: number, data: Uint8Array }) => data.length,
    stat: () => ({ size: fake.bytes().length, isFile: true, isDirectory: false, mtimeMs: 0 }),
    truncate: () => {}, sync: () => {}, close: () => {}
  }
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    [SYNCHRONOUS]: { fs: { stat: () => ({ size: 4, isFile: true, isDirectory: false, mtimeMs: 0 }), open: () => wire } }
  } as unknown as Orivon)
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('without a synchronous channel', () => {
  it('openSync refuses by name, so there is no descriptor for the others to use', async () => {
    installNoChannel()
    const fs = await import('../fs.js')
    expect(() => fs.openSync('f', 'r')).toThrow(expect.objectContaining({ ...unsupported, api: 'fs.openSync' }))
  })

  it('readSync, writeSync, fstatSync, fchmodSync and closeSync find no descriptor to act on', async () => {
    installNoChannel()
    const fs = await import('../fs.js')
    const buffer = new Uint8Array(4)
    for (const run of [
      () => fs.readSync(4, buffer, 0, 4, 0),
      () => fs.writeSync(4, buffer, 0, 4, 0),
      () => fs.fstatSync(4),
      () => fs.fchmodSync(4, 0o644),
      () => fs.closeSync(4)
    ]) {
      expect(run).toThrow(expect.objectContaining({ code: 'EBADF' }))
    }
  })

  it('readlinkSync refuses by name, naming where the call does work', async () => {
    installNoChannel()
    const fs = await import('../fs.js')
    expect(() => fs.readlinkSync('f')).toThrow(expect.objectContaining({ ...unsupported, api: 'fs.readlinkSync' }))
    expect(() => fs.readlinkSync('f')).toThrow(/forked child or a worker_threads.Worker/)
  })
})

describe('on the page, whose channel has no `open`', () => {
  it('openSync gives a descriptor the shim keeps itself, and one nobody opened has nothing to act on', async () => {
    installPageChannel()
    const fs = await import('../fs.js')
    const opened = fs.openSync('f', 'r')
    expect(typeof opened).toBe('number')
    fs.closeSync(opened)
    expect(() => fs.readSync(4, new Uint8Array(1), 0, 1, 0)).toThrow(expect.objectContaining({ code: 'EBADF' }))
    expect(() => fs.fstatSync(4)).toThrow(expect.objectContaining({ code: 'EBADF' }))
  })

  it('readlinkSync answers as a disk with no links would: the path exists and is not a link', async () => {
    installPageChannel()
    const fs = await import('../fs.js')
    expect(() => fs.readlinkSync('f')).toThrow(expect.objectContaining({ code: 'EINVAL' }))
  })
})

describe('in a Worker of a cross-origin isolated site, whose channel has `open`', () => {
  it('openSync gives a descriptor and readSync, writeSync, fstatSync, fchmodSync and closeSync work on it', async () => {
    installWorkerChannel()
    const fs = await import('../fs.js')
    const fd = fs.openSync('f', 'r+')
    const buffer = new Uint8Array(2)
    expect(fs.readSync(fd, buffer, 0, 2, 0)).toBe(2)
    expect([...buffer]).toEqual([1, 2])
    expect(fs.writeSync(fd, new Uint8Array([9]), 0, 1, 0)).toBe(1)
    expect(fs.fstatSync(fd).size).toBe(4)
    expect(() => fs.fchmodSync(fd, 0o644)).not.toThrow()
    fs.closeSync(fd)
    expect(() => fs.fstatSync(fd)).toThrow(expect.objectContaining({ code: 'EBADF' }))
  })
})
