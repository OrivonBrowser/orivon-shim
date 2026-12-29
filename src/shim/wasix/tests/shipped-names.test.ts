// What a thread says by itself of the names a site ships (shipped-names.ts) is what the kernel says of them, byte by byte, and it says nothing of what it cannot know.

import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import type { Guest, ImportFunction } from '../guest/types.js'
import { shippedOver } from '../guest/local/shipped.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import { writeStat, writeStatx } from '../kernel/meta/statbuf.js'
import type { Vfs } from '../kernel/vfs/vfs.js'
import { programFoldersAnywhere } from '../kernel/programs/served.js'
import { gate, site, type Site } from './support/two-kernels.js'

const ROOT = '/orivon/app/'
const FILES: Readonly<Record<string, string>> = {
  'm/a/index.js': 'module a', 'm/a/empty': '', 'm/a/lib/x.js': 'x', 'm/a/lib/run.sh': '#!/bin/sh\n', 'm/b.js': 'module b', 'm/@s/p/package.json': '{}', 'm/b/Case.js': 'case', 'm/b/with space.js': 'space', 'm/é/x.js': 'x', 'm/con.js': 'a name Windows has',
  // An archive in shared memory is read by threads from 32 KiB on.
  'm/large': 'l'.repeat(40_000)
}
const NOT_THERE = ['m/a/none', 'm/a/lib/none/deeper', 'm/a/none.js', 'm/@s/none', 'm/@s/p/node_modules/x']
const ASKED = 'the kernel was asked'
const call = { process: { env: ['PATH=/orivon/app/m/bin:/usr/bin'], cwd: '/' } } as unknown as Call

type Syscall = (number: number, ...args: bigint[]) => bigint

/** A thread with the names, as the host gives them to it, and its own memory. */
function thread (vfs: Vfs, programFolders: readonly string[] = ['/orivon/app/m/bin']): { readonly syscall: (number: number, path: string, ...rest: number[]) => bigint | string, readonly open: (path: string) => number | string, readonly bytes: (length: number) => Uint8Array } {
  const raw = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true })
  const memory = new GuestMemory()
  memory.bind(raw)
  const shared = vfs.sharedFiles()
  const guest = {
    run: { shipped: shared?.names?.shape, files: shared?.files, programFolders }, memory, channel: { lent: false }, attend: () => {},
    call: () => { throw new Error('the table has every call') }
  } as unknown as Guest
  const table = new Map<string, ImportFunction | object>([['syscall', () => ASKED], ['path_open2', () => ASKED]] as never)
  shippedOver(guest, table)
  const put = (path: string): number => {
    const bytes = new TextEncoder().encode(path)
    memory.bytes(1024, 4096).fill(0)
    memory.bytes(1024, bytes.length).set(bytes)
    return bytes.length
  }
  return {
    syscall: (number, path, ...rest) => {
      put(path)
      const at = [48, 79, 291, 439].includes(number) ? [-2n, 1024n] : [1024n]
      return (table.get('syscall') as Syscall)(number, ...at, ...rest.map(BigInt), ...Array<bigint>(6 - at.length - rest.length).fill(0n))
    },
    open: (path) => (table.get('path_open2') as (...args: Array<number | bigint>) => number)(0, 1, 1024, put(path), 0, 2n, 0n, 0, 0, 8),
    bytes: (length) => memory.bytes(8192, length).slice()
  }
}

describe('what a thread says of the names a site ships', () => {
  let here: Site
  let vfs: Vfs
  let mine: ReturnType<typeof thread>
  const statx = (path: string): bigint | string => mine.syscall(291, `${ROOT}${path}`, 0, 0x7ff, 8192, 1)
  /** Once the kernel has said what the app has of its own there. */
  const told = async (...paths: string[]): Promise<void> => {
    await vi.waitFor(async () => {
      for (const path of paths) { await vfs.stat('/', ROOT + path, false, undefined).catch(() => {}); vfs.learn(ROOT + path) }
      for (const path of paths) if (statx(path) === ASKED) throw new Error(`${path} is not told`)
    }, 5000)
  }
  beforeEach(async () => {
    here = await site()
    vfs = await here.family(() => {}, undefined, FILES, true)
    mine = thread(vfs)
  })
  afterEach(async () => { await here.end() })

  it('is what the kernel says, of files, folders and names that are not there', async () => {
    const plain = ['m/a/index.js', 'm/a/lib/x.js', 'm/a/lib/run.sh', 'm/b.js', 'm/@s/p/package.json', 'm/b/Case.js', 'm/large', 'm', 'm/a', 'm/a/lib', 'm/@s/p']
    expect(statx('m/a/index.js')).toBe(ASKED)
    await told(...plain, ...NOT_THERE)
    const kernels = new GuestMemory()
    kernels.bind(new WebAssembly.Memory({ initial: 1 }))
    for (const path of plain) {
      const found = await vfs.stat('/', ROOT + path, true, call)
      writeStatx(kernels, 0, found, 1n)
      expect(statx(path), path).toBe(0n)
      expect(mine.bytes(256), path).toEqual(kernels.bytes(0, 256))
      writeStat(kernels, 0, found, 1n)
      expect(mine.syscall(79, ROOT + path, 8192, 1, 1), path).toBe(0n)
      expect(mine.bytes(144), path).toEqual(kernels.bytes(0, 144))
      expect(mine.syscall(439, ROOT + path, 4), path).toBe(0n)
      // A file is not the program's to write; its folder is, by a mode the kernel knows.
      expect(mine.syscall(439, ROOT + path, 2), path).toBe(found.uid === 0 ? -2n : ASKED)
    }
    expect(mine.syscall(48, `${ROOT}m/b.js`, 1)).toBe(-2n)
    expect(mine.syscall(48, `${ROOT}m/a/lib/run.sh`, 1)).toBe(0n)
    for (const path of NOT_THERE) {
      expect(statx(path), path).toBe(-44n)
      expect(mine.open(ROOT + path), path).toBe(44)
      await expect(vfs.stat('/', ROOT + path, true, call), path).rejects.toMatchObject({ errno: 44 })
    }
  })

  it('is a file whole, where there is room for it', async () => {
    await told('m/a/lib/x.js')
    expect(mine.syscall(10200, `${ROOT}m/large`, 0, 0)).toBe(40_000n)
    expect(mine.syscall(10200, `${ROOT}m/large`, 8192, 40_000)).toBe(40_000n)
    expect(new TextDecoder().decode(mine.bytes(40_000))).toBe(FILES['m/large'])
    mine.syscall(10200, `${ROOT}m/a/lib/x.js`, 8192, 10)
    expect(new TextDecoder().decode(mine.bytes(3))).toBe('xll')
    expect(mine.syscall(10200, `${ROOT}m/a`, 0, 0)).toBeLessThan(0n)
    expect(mine.syscall(10200, `${ROOT}m/a/none`, 0, 0)).toBeLessThan(0n)
  })

  it('is nothing where it cannot know', async () => {
    await told('m/a/index.js', 'm/a/none')
    for (const path of ['m/a/INDEX.js', 'm/A/index.js', 'm/a/empty', 'm/a/index.js/x', 'm/b/with space.js', 'm/con.js', 'm/a/../b.js', 'm/./b.js', 'm//b.js', 'm/a/', 'm/é/x.js', 'm/none', 'm/bin/tool', 'other', '', 'm/a/n one', `m/a/${'n'.repeat(256)}`, `m/${'n/'.repeat(700)}n`]) expect(statx(path), path).toBe(ASKED)
    expect(mine.syscall(291, '/m/a/index.js', 0, 0x7ff, 8192, 1)).toBe(ASKED)
    expect(mine.syscall(291, 'm/a/index.js', 0, 0x7ff, 8192, 1)).toBe(ASKED)
    // Another form of the answer, and a flag that Linux refuses.
    expect(mine.syscall(291, `${ROOT}m/a/index.js`, 0, 0x7ff, 8192, 0)).toBe(ASKED)
    expect(mine.syscall(291, `${ROOT}m/a/index.js`, 0x40000, 0x7ff, 8192, 1)).toBe(ASKED)
    // Out of the memory.
    expect(mine.syscall(291, `${ROOT}m/a/index.js`, 0, 0x7ff, 2 * 65536 - 100, 1)).toBe(ASKED)
  })

  it('is nothing of a folder where the app makes something, or once something came from outside', async () => {
    await mkdir(join(here.disk.root, 'm/a'), { recursive: true })
    await told('m/a/none', 'm/@s/none')
    const change = here.of(vfs)
    const asker = { ...call, process: { ...call.process, umask: 0o22 } } as unknown as Call
    const make = async (path: string): Promise<void> => { await change.makeDirectory(vfs, asker, '/', ROOT + path, 0o755) }
    await make('m/a/own.js')
    expect(statx('m/a/own.js')).toBe(ASKED)
    expect(statx('m/a/index.js')).toBe(0n)
    await told('m/a/none')
    expect(statx('m/a/own.js')).toBe(ASKED)
    expect(statx('m/a')).toBe(ASKED)
    await change.removeDirectory(vfs, asker, '/', `${ROOT}m/a/own.js`)
    await told('m/a/none')
    // It may come again: the kernel goes on being asked about that name.
    expect(statx('m/a/own.js')).toBe(ASKED)
    change.arrived()
    for (const path of ['m/a/none', 'm/@s/none', 'm/@s/p']) expect(statx(path), path).toBe(ASKED)
    expect(statx('m/a/index.js')).toBe(0n)
    // A file elsewhere makes nothing old.
    await told('m/a/none')
    await make('d/t3')
    expect(statx('m/a/none')).toBe(-44n)
  })

  it('is not what the store said before the news came', async () => {
    // The answer to the look is on its way as somebody else makes the file and says so.
    const [asked, answered] = [gate(), gate()]
    let holds = false
    vfs = await here.family(() => {}, async (name) => { if (!holds || name !== 'readdir m/a') return; asked.reach(); await answered.wait }, FILES, true)
    mine = thread(vfs)
    await mkdir(join(here.disk.root, 'm/a'), { recursive: true })
    const date = new Date('2020-01-01')
    await utimes(join(here.disk.root, 'm/a'), date, date)
    await told('m/a/none')
    here.of(vfs).arrived()
    holds = true
    const looked = vfs.stat('/', `${ROOT}m/a/none`, true, call).catch(() => {})
    await asked.reached
    // On a disk whose dates are too coarse to tell: the folder looks as it did.
    await writeFile(join(here.disk.root, 'm/a/none'), 'there now')
    await utimes(join(here.disk.root, 'm/a'), date, date)
    here.of(vfs).arrived()
    holds = false
    answered.open()
    await looked
    vfs.learn(`${ROOT}m/a/none`)
    expect(statx('m/a/none')).toBe(ASKED)
    await expect(vfs.stat('/', `${ROOT}m/a/none`, true, call)).resolves.toMatchObject({ size: 9n })
  })

  it('is nothing of what may be there since another program gave a lock back, where there is another', async () => {
    const take = (): void => { here.of(vfs).answered(vfs.fresh, call, 'path_open2', [3, 0, 0, 0, Oflags.CREAT | Oflags.EXCL, 64n], 0) }
    // A second kernel says that it is there as it begins.
    const other = await here.family(() => {}, undefined, FILES, true)
    await new Promise((resolve) => { setTimeout(resolve, 100) })
    await told('m/a/none')
    await mkdir(join(here.disk.root, 'm/a'), { recursive: true })
    await writeFile(join(here.disk.root, 'm/a/none'), 'made under the lock')
    take()
    expect(statx('m/a/none')).toBe(ASKED)
    await expect(vfs.stat('/', `${ROOT}m/a/none`, true, call)).resolves.toMatchObject({ size: 19n })
    other.release()
  })

  it('is nothing of a name that came with a folder made further in, whatever the kernel still knows', async () => {
    await told('m/a/none')
    // As a wait for the program's own events leaves it.
    here.of(vfs).heardOutside()
    expect(statx('m/a/none')).toBe(-44n)
    await vfs.fs.mkdir('m/a/own/far/in', { recursive: true })
    expect(statx('m/a/own')).toBe(ASKED)
    expect(statx('m/a/own/far')).toBe(ASKED)
  })

  it('is what is not there only in folders no program may be served from, which a PATH that goes with the working folder makes any', async () => {
    const process = { env: ['PATH=/usr/bin:node_modules/.bin'], cwd: '/orivon/app/m' } as unknown as Call['process']
    mine = thread(vfs, programFoldersAnywhere(process))
    await vi.waitFor(async () => { await vfs.stat('/', `${ROOT}m/a/none`, true, call).catch(() => {}); vfs.learn(`${ROOT}m/a/none`); expect(statx('m/a/index.js')).toBe(0n) }, 5000)
    expect(statx('m/a/none')).toBe(ASKED)
    expect(programFoldersAnywhere({ ...process, env: ['PATH=/m/bin:/usr/bin'] })).toContain('/m/bin')
  })

  it('is old after half a second, since a person\'s own change is told by nobody', async () => {
    await told('m/a/none', 'm/a/new.js')
    const file = join(here.disk.root, 'm/a/new.js')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'made by hand')
    await vi.waitFor(() => { expect(statx('m/a/new.js')).toBe(ASKED) }, 2000)
    await vi.waitFor(async () => { await vfs.stat('/', `${ROOT}m/a/new.js`, true, call) }, 2000)
    await told('m/a/none')
    expect(statx('m/a/new.js')).toBe(ASKED)
    await rm(file)
  })

  it('knows of a mode that was set before the program began', async () => {
    const about = { isFile: true, isDirectory: false, size: 1, mtimeMs: 0 }
    await here.of(vfs).changeRecord('m/b.js', about, (record) => ({ ...record, mode: 0o600 }))
    await here.of(vfs).flushRecords()
    vfs = await here.family(() => {}, undefined, FILES, true)
    mine = thread(vfs)
    await here.of(vfs).refresh()
    await told('m/a/index.js')
    expect(statx('m/b.js')).toBe(ASKED)
  })

  // The last one: the realms of a file tell each other of the modes they set, those of a test before too.
  it('is nothing of what has a mode of its own, and of nothing in a folder that nobody may enter', async () => {
    await told('m/a/lib/x.js', 'm/a/none')
    const { changeRecord } = here.of(vfs)
    const about = { isFile: true, isDirectory: false, size: 1, mtimeMs: 0 }
    await changeRecord('m/a/lib/x.js', about, (record) => ({ ...record, mode: 0o600 }))
    expect(statx('m/a/lib/x.js')).toBe(ASKED)
    expect(statx('m/a/index.js')).toBe(0n)
    await changeRecord('m/a', { ...about, isFile: false, isDirectory: true }, (record) => ({ ...record, mode: 0o755 }))
    expect(statx('m/a/index.js')).toBe(0n)
    await changeRecord('m/a', { ...about, isFile: false, isDirectory: true }, (record) => ({ ...record, mode: 0o600 }))
    expect(statx('m/a/index.js')).toBe(ASKED)
  })
})
