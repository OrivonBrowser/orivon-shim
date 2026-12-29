// The names of a folder the site ships, told to a thread and answered by it (names-known.ts): the same as the kernel says and as Linux does, whatever the
// program changes meanwhile.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Call } from '../kernel/types.js'
import type { FullFilestat } from '../kernel/vfs/filestat.js'
import type { Vfs } from '../kernel/vfs/vfs.js'
import { KnownNames, type NameKnown, namesMessage, NamesTurn, STAT_BYTES } from '../names-known.js'
import { site, type Site } from './support/two-kernels.js'

const stat = (byte: number): Uint8Array => new Uint8Array(STAT_BYTES).fill(byte)

describe('what a thread was told', () => {
  const told = (names: readonly NameKnown[], turn = new NamesTurn()): KnownNames => {
    const known = new KnownNames(turn)
    known.told(namesMessage(turn.now, '/m/a', names, 1 << 16) as Uint8Array)
    return known
  }

  it('says what is there, what is not, and what only the kernel knows', () => {
    const known = told([{ name: 'x.js', stat: stat(1) }, { name: 'own.js' }, { name: 'lib', stat: stat(2) }])
    expect(known.look('/m/a/x.js')).toEqual(stat(1))
    expect(known.look('/m/a/lib')).toEqual(stat(2))
    expect(known.look('/m/a/none.js')).toBeNull()
    // A name that another system takes for the one there, one the kernel has yet to look at, and another folder's.
    for (const path of ['/m/a/X.js', '/m/a/own.js', '/m/a/lib/x.js', '/m/x.js', '/m/a/../x', '/m/a/.', '/m/a/', '/m/a//x.js', 'm/a/x.js', '/m/a/é']) expect(known.look(path), path).toBeUndefined()
  })

  it('is good until the count moves', () => {
    const turn = new NamesTurn()
    const known = told([], turn)
    expect(known.look('/m/a/none')).toBeNull()
    turn.over()
    expect(known.look('/m/a/none')).toBeUndefined()
  })

  it('is no longer good than the kernel\'s own look, whose age is counted', () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    try {
      const turn = new NamesTurn()
      const known = new KnownNames(turn)
      known.told(namesMessage(turn.now, '/m/a', [], 1 << 16, 399.5) as Uint8Array)
      vi.advanceTimersByTime(99)
      expect(known.look('/m/a/none')).toBeNull()
      vi.advanceTimersByTime(1)
      expect(known.look('/m/a/none')).toBeUndefined()
    } finally { vi.useRealTimers() }
  })

  it('leaves a name that Linux does not take to the kernel', () => {
    const known = told([])
    expect(known.look(`/m/a/${'n'.repeat(255)}`)).toBeNull()
    expect(known.look(`/m/a/${'n'.repeat(256)}`)).toBeUndefined()
  })

  it('takes a megabyte at the most, however many folders there are', () => {
    const known = told([])
    const names = Array.from({ length: 400 }, (_, at) => ({ name: `x${String(at)}.js`, stat: stat(1) }))
    const message = (folder: number): Uint8Array => namesMessage(0, `/m/${String(folder)}`, names, 1 << 16) as Uint8Array
    const most = Math.ceil((1 << 20) / message(10).length)
    for (let folder = 10; folder < 10 + most; folder++) known.told(message(folder))
    expect(known.look('/m/a/none')).toBeUndefined()
    expect(known.look(`/m/${String(9 + most)}/x1.js`)).toEqual(stat(1))
  })

  it('is not told where it takes too many bytes, or a name may be another on some disk', () => {
    expect(namesMessage(1, '/m', [{ name: 'x', stat: stat(1) }], 100)).toBeUndefined()
    for (const name of ['a b', 'c:', 'aux\uF078', 'a\\b', 'é']) expect(namesMessage(1, '/m', [{ name }], 1 << 16), name).toBeUndefined()
  })
})

describe('the names of a folder', () => {
  const SHIPPED = { 'm/a/index.js': 'module a', 'm/a/empty': '', 'm/a/lib/x.js': 'x', 'm/b.js': 'module b' }
  const call = { process: { env: ['PATH=/m/bin:/usr/bin'], cwd: '/' } } as unknown as Call
  let here: Site
  beforeEach(async () => { here = await site() })
  afterEach(async () => { await here.end() })
  const whole = async (vfs: Vfs, path: string): Promise<FullFilestat | null> => await vfs.stat('/', path, false, undefined).catch((error: { errno?: number }) => { if (error.errno === 44) return null; throw error })

  for (const app of ['has nothing', 'has a file, a folder']) {
    it(`are all of them, with what the whole way says of each, where the app ${app} of its own there`, async () => {
      if (app !== 'has nothing') {
        await mkdir(join(here.disk.root, 'm/own'), { recursive: true })
        await writeFile(join(here.disk.root, 'm/own.js'), 'the app\'s')
      }
      const vfs = await here.family(() => {}, undefined, SHIPPED)
      for (const folder of ['/m', '/m/a', '/m/a/lib']) {
        // The app's own there is known once one of its names was asked for.
        await whole(vfs, `${folder}/none`)
        const names = vfs.namesIn(folder, call, 100)?.names
        expect(names?.map(({ name }) => name).sort(), folder).toEqual((await vfs.list(folder, call)).map(({ name }) => name).filter((name) => name !== '.' && name !== '..').sort())
        for (const { name, stat: found } of names ?? []) if (found !== undefined) expect(found, `${folder}/${name}`).toEqual(await whole(vfs, `${folder}/${name}`))
        expect(vfs.namesIn(folder, call, 0)?.names.every(({ stat: found }) => found === undefined)).toBe(true)
      }
      const found = vfs.namesIn('/m', call, 100)?.names.find(({ name }) => name === 'own.js')
      expect(found).toEqual(app === 'has nothing' ? undefined : { name: 'own.js', stat: undefined })
    })
  }

  it('come with the time since the store was asked', async () => {
    const vfs = await here.family(() => {}, undefined, SHIPPED)
    await whole(vfs, '/m/none')
    expect(vfs.namesIn('/m/a', call, 100)?.age).toBeLessThan(50)
    await new Promise((resolve) => { setTimeout(resolve, 120) })
    // The folder further in is asked about now, and what is above it was before.
    await whole(vfs, '/m/a/none')
    expect(vfs.namesIn('/m/a', call, 100)?.age).toBeGreaterThanOrEqual(119)
  })

  it('are not told of a folder that a file system in memory is mounted in', async () => {
    const vfs = await here.family(() => {}, undefined, SHIPPED)
    await whole(vfs, '/m/a/none')
    expect(vfs.namesIn('/m/a', call, 100)).toBeDefined()
    here.of(vfs).mountInMemory('/m/a/mounted')
    expect(vfs.namesIn('/m/a', call, 100)).toBeUndefined()
    expect(vfs.namesIn('/m', call, 100)).toBeDefined()
  })

  it('are old once another realm set the mode of one of them', async () => {
    const vfs = await here.family(() => {}, undefined, SHIPPED)
    await whole(vfs, '/m/a/none')
    const { namesTurn } = here.of(vfs)
    expect(vfs.namesIn('/m/a', call, 100)?.names.find(({ name }) => name === 'index.js')?.stat?.mode).toBe(0o644)
    const other = here.of(await here.family())
    // Each realm writes what it keeps for itself in the site's folder as it begins, which moves the count too.
    let told = -1
    while (told !== namesTurn.now) { told = namesTurn.now; await new Promise((resolve) => { setTimeout(resolve, 150) }) }
    await other.changeRecord('m/a/index.js', { isFile: true, isDirectory: false, size: 8, mtimeMs: 0 }, (record) => ({ ...record, mode: 0o600 }))
    await other.flushRecords()
    // The kernel has to say what that one is from then on, and of the others it is told what it was.
    await vi.waitFor(async () => {
      // What was seen of a folder is kept for half a second, which a busy computer may have used up by now.
      await whole(vfs, '/m/a/none')
      expect(vfs.namesIn('/m/a', call, 100)?.names.find(({ name }) => name === 'index.js')).toEqual({ name: 'index.js', stat: undefined })
    }, 5000)
    expect(vfs.namesIn('/m/a', call, 100)?.names.find(({ name }) => name === 'empty')).toBeDefined()
    expect(namesTurn.now).not.toBe(told)
    // A folder nobody may look into says nothing of its names, nor does one below it.
    await other.changeRecord('m/a', { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 }, (record) => ({ ...record, mode: 0o600 }))
    await other.flushRecords()
    await vi.waitFor(() => { expect(vfs.namesIn('/m/a', call, 100)).toBeUndefined() }, 5000)
    expect(vfs.namesIn('/m/a/lib', call, 100)).toBeUndefined()
    await other.changeRecord('m/a', { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 }, (record) => ({ ...record, mode: 0o755 }))
    await other.flushRecords()
    await vi.waitFor(async () => { await whole(vfs, '/m/a/lib/none'); expect(vfs.namesIn('/m/a/lib', call, 100)).toBeDefined() }, 5000)
  })

  it('are not told of a folder that programs are looked for in, that the site does not ship, or that is not seen yet', async () => {
    const vfs = await here.family(() => {}, undefined, { ...SHIPPED, 'm/bin/tool': 'x' })
    expect(vfs.namesIn('/m', call, 100)).toBeUndefined()
    await whole(vfs, '/m/none')
    expect(vfs.namesIn('/m', call, 100)).toBeDefined()
    for (const folder of ['/m/bin', '/d', '/', '/m/none', '/m/b.js', '/usr/lib', '/tmp']) expect(vfs.namesIn(folder, call, 100), folder).toBeUndefined()
  })
})

describe('a thread is told names', () => {
  afterEach(() => { vi.doUnmock('../kernel/vfs/index.js') })
  it('at the second look in one turn, where it can use them', async () => {
    vi.resetModules()
    vi.doMock('../kernel/vfs/index.js', () => ({ vfsFor: () => ({ namesIn: () => ({ names: [], age: 0 }) }) }))
    const { tellNames } = await import('../kernel/meta/tell-names.js')
    const told = (reads: unknown, borrowed?: unknown): number => {
      const carry = vi.fn()
      const call = { thread: { channel: { carry }, borrowed }, process: { fds: { reads } }, kernel: {} } as unknown as Call
      for (const name of ['x', 'y', 'z']) tellNames(call, `/m/${name}`)
      return carry.mock.calls.length
    }
    expect(told({})).toBe(1)
    // A child, whose threads have no count to know by, and one on its parent's thread.
    expect(told(undefined)).toBe(0)
    expect(told({}, {})).toBe(0)
  })
})
