// What the file calls keep and give back: names that are taken once, hidden and special files that hold nothing up,
// state that a loop cannot grow, and listings that write no file.

import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushRecords } from '../../fs/records.js'
import { isShimFolder } from '../../fs/shim-folders.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { GuestMemory } from '../../wasi/memory.js'
import { linuxFamily } from '../kernel/calls/linux.js'
import { waitFor, type Waiter } from '../kernel/call.js'
import { Descriptors, onReleased } from '../kernel/descriptors.js'
import { E } from '../kernel/errno.js'
import { createAttributes } from '../kernel/jobs/attributes.js'
import { LIMITS } from '../kernel/limits.js'
import type { Call, Kernel, OpenFile, WaitOptions, Waitable } from '../kernel/types.js'
import { openUnnamed } from '../kernel/vfs/anonymous.js'
import { Fifos } from '../kernel/vfs/fifo.js'
import { isErrno } from '../kernel/vfs/errno.js'
import { openPath } from '../kernel/vfs/open.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { Filetypes } from '../kernel/vfs/filestat.js'
import { madeStatOf } from '../kernel/vfs/made/index.js'
import { machineOf } from '../kernel/vfs/made/machine.js'
import { findMade, madeNames } from '../kernel/vfs/made/tree.js'
import { zoneFile } from '../kernel/vfs/made/zoneinfo.js'
import { makeDirectory, removeDirectory, renamePath } from '../kernel/vfs/names.js'
import { LINUX_TYPES } from '../kernel/meta/statbuf.js'
import type { Place } from '../kernel/vfs/places.js'

const MKNODAT = 33
const SYNCFS = 267
const S_IFIFO = 0o10000
const AT_FDCWD = -2n

const syscall = linuxFamily()['syscall'] as unknown as (call: Call, number: number, ...args: bigint[]) => Promise<number>
let disk: RealDiskFs | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  // What was set of a file is written a moment later: now, so that nothing is written into a folder that is going.
  await flushRecords()
  await disk?.cleanup()
  disk = undefined
})

/** A kernel over the site's files of a folder on this computer, and a call of a program of it. */
async function family (fds = new Descriptors()): Promise<{ root: string, call: Call, kernel: Kernel, vfs: ReturnType<typeof vfsFor> }> {
  disk = await createRealDiskFs()
  const raw = new WebAssembly.Memory({ initial: 4 })
  const memory = new GuestMemory()
  memory.bind(raw)
  const thread: Waiter = { ended: false, channel: { hasFlag: () => false }, waits: new Set() }
  const process = { pid: 1, cwd: '/', env: [], attributes: createAttributes('/program', undefined, false), program: { info: { imports: [], exports: [] } }, fds }
  const kernel = { options: { fs: disk.orivon.fs }, processes: new Map([[1, process]]) } as unknown as Kernel
  const wait = async <T>(sources: Iterable<Waitable>, check: () => T | undefined, options?: WaitOptions): Promise<T | undefined> => await waitFor(thread, sources, check, options)
  return { root: disk.root, kernel, vfs: vfsFor(kernel), call: { kernel, process, thread, memory, fds, wait } as unknown as Call }
}

describe('a file with no name', () => {
  it('does not keep its folder from being removed', async () => {
    const { root, call, vfs } = await family()
    await makeDirectory(vfs, undefined, '/', 'work')
    const file = await openUnnamed(vfs, call, '/work', 0x42n, 0, false)
    await file.write(call, new TextEncoder().encode('scratch'))
    expect(readdirSync(join(root, 'work'))).toHaveLength(1)
    await removeDirectory(vfs, undefined, '/', 'work')
    expect(existsSync(join(root, 'work'))).toBe(false)
  })

  it('left by a tab that died keeps its folder only while it may be in use', async () => {
    const { root, vfs } = await family()
    await makeDirectory(vfs, undefined, '/', 'work')
    const left = join(root, 'work', '.#orivon-tmp-gone')
    writeFileSync(left, 'x')
    await expect(removeDirectory(vfs, undefined, '/', 'work')).rejects.toMatchObject({ errno: E.NOTEMPTY })
    utimesSync(left, new Date(), new Date(Date.now() - 2 * 86_400_000))
    await removeDirectory(vfs, undefined, '/', 'work')
    expect(existsSync(join(root, 'work'))).toBe(false)
  })

  it('left at the root, which the browser does not list, is removed by the next family that makes one there', async () => {
    const { root, call, kernel, vfs } = await family()
    await openUnnamed(vfs, call, '/', 0x42n, 0, false)
    const hidden = (): string[] => readdirSync(root).filter((name) => name.startsWith('.#orivon-tmp-'))
    const [left] = hidden() as [string]
    utimesSync(join(root, left), new Date(), new Date(Date.now() - 2 * 86_400_000))
    const next = { ...kernel } as Kernel
    await openUnnamed(vfsFor(next), { ...call, kernel: next }, '/', 0x42n, 0, false)
    expect(hidden()).toHaveLength(1)
    expect(hidden()).not.toContain(left)
  })

  it('leaves a folder that holds anything else', async () => {
    const { root, call, vfs } = await family()
    await makeDirectory(vfs, undefined, '/', 'work')
    await openUnnamed(vfs, call, '/work', 0x42n, 0, false)
    writeFileSync(join(root, 'work', 'kept'), 'x')
    await expect(removeDirectory(vfs, undefined, '/', 'work')).rejects.toMatchObject({ errno: E.NOTEMPTY })
    expect(readdirSync(join(root, 'work'))).toHaveLength(2)
  })
})

describe('named pipes', () => {
  async function mkfifo (call: Call, name: string): Promise<number> {
    call.memory.bytes(64, 64).set(new TextEncoder().encode(`${name}\0`.padEnd(64, '\0')))
    return await syscall(call, MKNODAT, AT_FDCWD, 64n, BigInt(S_IFIFO | 0o644), 0n, LINUX_TYPES)
  }

  it('are made once by two that ask at once', async () => {
    const { call, vfs } = await family()
    const asked = await Promise.allSettled([mkfifo(call, 'p'), mkfifo(call, 'p')])
    const answers = asked.map((one) => one.status === 'fulfilled' ? one.value : -1)
    expect(answers.filter((answer) => answer === 0)).toHaveLength(1)
    expect(vfs.fifos.namesIn({ kind: 'files', key: '.' })).toEqual(['p'])
  })

  it('are limited in number', () => {
    const fifos = new Fifos()
    const place = (n: number): Place => ({ kind: 'files', key: `p${n}` })
    for (let n = 0; n < LIMITS.fifos; n++) fifos.make(place(n))
    expect(() => { fifos.make(place(LIMITS.fifos)) }).toThrow(expect.objectContaining({ errno: E.NOSPC }))
  })

  it('stay where a rename onto one fails', async () => {
    const { root, call, vfs } = await family()
    await mkfifo(call, 'pipe')
    mkdirSync(join(root, 'folder'))
    const pipe = (): boolean => vfs.fifos.at({ kind: 'files', key: 'pipe' }) !== undefined
    await expect(renamePath(vfs, undefined, '/', 'missing', '/', 'pipe')).rejects.toSatisfy((error: unknown) => isErrno(error, 'ENOENT'))
    expect(pipe()).toBe(true)
    await expect(renamePath(vfs, undefined, '/', 'folder', '/', 'pipe')).rejects.toMatchObject({ errno: E.NOTDIR })
    expect(pipe()).toBe(true)
    writeFileSync(join(root, 'file'), 'x')
    await renamePath(vfs, undefined, '/', 'file', '/', 'pipe')
    expect(pipe()).toBe(false)
    expect(readFileSync(join(root, 'pipe'), 'utf8')).toBe('x')
  })

  it('keep the folder that holds one from being replaced by a folder', async () => {
    const { root, call, vfs } = await family()
    mkdirSync(join(root, 'from'))
    mkdirSync(join(root, 'to'))
    await mkfifo(call, 'to/pipe')
    await expect(renamePath(vfs, undefined, '/', 'from', '/', 'to')).rejects.toMatchObject({ errno: E.NOTEMPTY })
    expect(vfs.fifos.at({ kind: 'files', key: 'to/pipe' })).toBeDefined()
  })
})

describe('a file that got no descriptor', () => {
  it('runs what was to happen when it closed', async () => {
    const fds = new Descriptors()
    fds.limit = 0
    const order: string[] = []
    const file = { release: () => { order.push('released') } } as unknown as OpenFile
    onReleased(file, () => { order.push('closed') })
    expect(() => fds.add(file)).toThrow()
    expect(order).toEqual(['closed', 'released'])
  })

  it('leaves no hidden file behind', async () => {
    const fds = new Descriptors()
    fds.limit = 0
    const { root, call, vfs } = await family(fds)
    const file = await openUnnamed(vfs, call, '/', 0x42n, 0, false)
    expect(() => fds.add(file)).toThrow()
    await vi.waitFor(() => { expect(readdirSync(root).filter((name) => !isShimFolder(name))).toEqual([]) })
  })
})

describe('syncfs', () => {
  it('answers 0 while /dev/null is open', async () => {
    const { call, vfs } = await family()
    const { openPath } = await import('../kernel/vfs/open.js')
    call.fds.add(await openPath(vfs, call, { base: '/', path: '/dev/null', follow: true, oflags: 0, rights: 0x42n, fdflags: 0 }))
    const file = call.fds.add(await openPath(vfs, call, { base: '/', path: 'data', follow: true, oflags: 1, rights: 0x42n, fdflags: 0 }))
    expect(await syscall(call, SYNCFS, BigInt(file))).toBe(0)
  })
})

describe('the machine id', () => {
  it('is kept in a file that is not one of the site', () => {
    expect(isShimFolder('.orivon-shim-machine-id')).toBe(true)
  })
})

describe('the time zones', () => {
  it('open the folders the host makes behind a site that ships part of them', async () => {
    const { root, call, vfs } = await family()
    mkdirSync(join(root, 'usr/share/zoneinfo'), { recursive: true })
    const open = await openPath(vfs, call, { base: '/', path: '/usr/share/zoneinfo/America', follow: true, oflags: Oflags.DIRECTORY, rights: 0n, fdflags: 0 })
    expect(open.kind).toBe('directory')
  })

  it('have the computer\'s own under /etc/localtime, a link that names it and reads as its file', async () => {
    const { call } = await family()
    const { timeZone } = machineOf(call.kernel)
    const node = await findMade(call, '/etc/localtime')
    if (node?.kind !== 'link') throw new Error(`/etc/localtime is ${String(node?.kind)}`)
    expect(node.target(call)).toBe(`/usr/share/zoneinfo/${timeZone}`)
    const behind = node.through?.(call)
    if (behind?.kind !== 'file') throw new Error('it leads to no file')
    expect(await behind.read(call)).toEqual(zoneFile(timeZone))
    expect((await madeStatOf(call, '/etc/localtime', true))?.filetype).toBe(Filetypes.REGULAR_FILE)
    expect((await madeStatOf(call, '/etc/localtime', false))?.filetype).toBe(Filetypes.SYMBOLIC_LINK)
  })

  it('are listed and looked up without writing their files', async () => {
    const { kernel } = await family()
    const asker = { kernel, process: kernel.processes.get(1)! }
    const written = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
    const formatted = vi.spyOn(Intl.DateTimeFormat.prototype as { readonly format: unknown }, 'format', 'get')
    const names = await madeNames(asker, '/usr/share/zoneinfo/America')
    for (const name of names) expect(await findMade(asker, `/usr/share/zoneinfo/America/${name}`)).toBeDefined()
    expect(names).toContain('Chicago')
    expect(written).not.toHaveBeenCalled()
    expect(formatted).not.toHaveBeenCalled()
    const node = await findMade(asker, '/usr/share/zoneinfo/Europe/London')
    expect(node?.kind).toBe('file')
    const data = node?.kind === 'file' ? await node.read(asker) : ''
    expect((data as Uint8Array).subarray(0, 4)).toEqual(new TextEncoder().encode('TZif'))
  })
})
