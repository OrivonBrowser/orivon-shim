// What a program asks of the files a site ships, answered in the turn it is asked in (Vfs.glance, openShipped): the same as the
// whole way answers, and nothing where that has to be gone.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Call, OpenFile } from '../kernel/types.js'
import type { Positioned } from '../kernel/vfs/positioned.js'
import type { Vfs } from '../kernel/vfs/vfs.js'
import { site, type Site } from './support/two-kernels.js'

const SHIPPED = { 'm/a/index.js': 'module a', 'm/a/empty': '', 'm/a/lib/x.js': 'x', 'm/b.js': 'module b', 'm/run.sh': '#!/bin/sh\n' }
const call = { process: { env: ['PATH=/m/bin:/usr/bin'], cwd: '/' } } as unknown as Call
const READ = 2n

let here: Site
let asked: string[]
beforeEach(async () => { here = await site(); asked = [] })
afterEach(async () => { await here.end() })

const start = async (): Promise<Vfs> => await here.family((each) => { asked.push(each) }, undefined, SHIPPED)
const whole = async (vfs: Vfs, path: string, follow = false): Promise<unknown> => await vfs.stat('/', path, follow, undefined).catch((error: { errno?: number }) => error.errno === 44 ? null : error)
const openNow = (vfs: Vfs, path: string, oflags = 0, rights = READ): OpenFile | undefined => here.of(vfs).openShipped(vfs, call, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })

const PATHS = ['/m', '/m/a', '/m/a/index.js', '/m/a/empty', '/m/a/lib', '/m/a/lib/x.js', '/m/a.js', '/m/a.json', '/m/none/deeper/still', '/m/b.js', '/m/b.js/x', '/m/run.sh', '/m/own.js', '/m/own', '/m/own/y.js',
  '/m/link', '/m/a/', '/m//a', '/m/./a', '/m/a/../b.js', '/m/bin/tool', '/d/t1', '/d/none', '/none', '/', '/orivon/app/m/b.js', '/orivon/app/m/c.js', '/usr/lib/none', '/dev/null', '/tmp', '/tmp/x']

describe('a look that needs no call', () => {
  for (const app of ['has none of the folders', 'has some of them, with files and a link of its own']) {
    it(`answers as the whole way does, where the app ${app}`, async () => {
      if (app !== 'has none of the folders') {
        await mkdir(join(here.disk.root, 'm/own'), { recursive: true })
        await writeFile(join(here.disk.root, 'm/own.js'), 'the app\'s')
        await writeFile(join(here.disk.root, 'm/own/y.js'), 'the app\'s too')
        const before = await here.family()
        await here.of(before).makeSymlink(before, undefined as unknown as Call, 'own', '/', 'm/link')
      }
      const vfs = await start()
      const known: string[] = []
      for (const round of [1, 2]) {
        for (const path of PATHS) {
          const calls = asked.length
          const found = vfs.glance('/', path, call)
          expect(asked.length, `${path} made a call`).toBe(calls)
          const right = await whole(vfs, path)
          if (found !== undefined) expect(found, `${path}, round ${String(round)}`).toEqual(right)
          if (round === 2 && found !== undefined) known.push(path)
        }
      }
      expect(known).toEqual(expect.arrayContaining(['/m/a', '/m/a/index.js', '/m/a/lib/x.js', '/m/a.js', '/m/a.json', '/m/none/deeper/still', '/m/run.sh', '/orivon/app/m/c.js']))
      for (const path of ['/m/a/empty', ...(app.startsWith('has none') ? [] : ['/m/link']), '/m/bin/tool', '/m/a/', '/m/a/../b.js']) expect(known, path).not.toContain(path)
    })
  }

  it('leaves a name that is too long to be refused, whether the app has the folder or not', async () => {
    await mkdir(join(here.disk.root, 'm'))
    const vfs = await start()
    for (const folder of ['/m', '/m/a']) {
      for (const long of ['n'.repeat(256), '\u00e9'.repeat(128)]) {
        expect(await whole(vfs, `${folder}/${long}`), folder).toMatchObject({ platformCode: 'ENAMETOOLONG' })
        expect(vfs.glance('/', `${folder}/${long}`, call)).toBeUndefined()
      }
      expect(await whole(vfs, `${folder}/${'n'.repeat(255)}`)).toBeNull()
      expect(vfs.glance('/', `${folder}/${'n'.repeat(255)}`, call)).toBeNull()
    }
  })

  it('hears of what another realm makes in a folder whose name the disk has another way', async () => {
    const vfs = await here.family(() => {}, undefined, { 'm/aux/x.js': 'x' })
    const other = await here.family()
    const { makeDirectory, openPath } = here.of(other)
    // Heard of within its first seconds whether or not it watches.
    expect(await whole(vfs, '/m/aux/new.js')).toBeNull()
    await makeDirectory(other, undefined, '/', '/m')
    await makeDirectory(other, undefined, '/', '/m/aux')
    // The notices of the folders are over by now, and what is looked up between them and the next is kept.
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(await whole(vfs, '/m/aux/new.js')).toBeNull()
    await (await openPath(other, undefined, { base: '/', path: '/m/aux/new.js', follow: true, oflags: 1, rights: 66n, fdflags: 0 })).release?.()
    await vi.waitFor(async () => { expect(await whole(vfs, '/m/aux/new.js')).not.toBeNull() }, { timeout: 250, interval: 10 })
  })

  it('answers from the folder a relative path starts in', async () => {
    const vfs = await start()
    await whole(vfs, '/m/a/lib/none')
    expect(vfs.glance('/m/a', 'index.js', call)).toEqual(await whole(vfs, '/m/a/index.js'))
    expect(vfs.glance('/orivon/app/m', 'c.js', call)).toBeNull()
  })

  it('knows of a file the family makes, takes away or changes the mode of', async () => {
    await mkdir(join(here.disk.root, 'm'))
    const vfs = await start()
    await whole(vfs, '/m/new.js')
    expect(vfs.glance('/', '/m/new.js', call)).toBeNull()
    const { openPath, unlinkFile } = here.of(vfs)
    const file = await openPath(vfs, undefined, { base: '/', path: '/m/new.js', follow: true, oflags: 1, rights: 66n, fdflags: 0 }) as Positioned
    expect(vfs.glance('/', '/m/new.js', call)).not.toBeNull()
    await file.write(undefined, new Uint8Array(3))
    await file.release()
    expect(await whole(vfs, '/m/new.js')).toMatchObject({ size: 3n })
    expect(vfs.glance('/', '/m/new.js', call) ?? { size: 3n }).toMatchObject({ size: 3n })
    await unlinkFile(vfs, undefined as unknown as Call, '/', '/m/new.js')
    await whole(vfs, '/m/new.js')
    expect(vfs.glance('/', '/m/new.js', call)).toBeNull()
  })
})

describe('a shipped file opened in the same turn', () => {
  it('is read, told of and closed as one that was waited for', async () => {
    const vfs = await start()
    await whole(vfs, '/m/a/none')
    const file = openNow(vfs, '/m/a/index.js') as Positioned
    const text = (bytes: Uint8Array | undefined): string | undefined => bytes === undefined ? undefined : new TextDecoder().decode(bytes)
    expect(text(file.readNow(6))).toBe('module')
    expect(await file.seek(0n, 1)).toBe(6)
    expect(text(await file.read(undefined, 100))).toBe(' a')
    expect(text(file.readNow(100))).toBe('')
    expect(text(await file.readAt(1, 3))).toBe('odu')
    expect(await file.stat()).toEqual(await whole(vfs, '/m/a/index.js'))
    // One read is on its way: the next waits its turn.
    await file.seek(0n, 0)
    const first = file.read(undefined, 3)
    expect(file.readNow(3)).toBeUndefined()
    expect(text(await first)).toBe('mod')
    expect(file.release()).toBeUndefined()
    expect(vfs.nodes.find('m/a/index.js')).toBeUndefined()
  })

  it('is left to the whole way where more is asked', async () => {
    const vfs = await start()
    await whole(vfs, '/m/a/none')
    expect(openNow(vfs, '/m/a/index.js', 1)).toBeUndefined()
    expect(openNow(vfs, '/m/a/index.js', 2)).toBeUndefined()
    expect(openNow(vfs, '/m/a/index.js', 0, 64n)).toBeUndefined()
    expect(openNow(vfs, '/m/a')).toBeUndefined()
    expect(openNow(vfs, '/m/a/none')).toBeUndefined()
  })
})
