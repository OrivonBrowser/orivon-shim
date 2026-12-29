// What a watcher of a folder is told of names the file system makes, moves and removes: hard links and named pipes.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { Inotify } from '../kernel/events/inotify.js'
import { IN } from '../kernel/events/masks.js'
import { makeFifo, makeHardLink, renamePath, unlinkFile } from '../kernel/vfs/names.js'
import { eventPath } from '../kernel/vfs/places.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined

afterEach(async () => {
  await disk?.cleanup()
  disk = undefined
})

/** A site with a folder `d`, and what a watch of that folder hears as `mask name`. */
async function watched (): Promise<{ vfs: Vfs, heard: string[], disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  await mkdir(join(made.root, 'd'))
  const vfs = new Vfs(made.orivon.fs)
  const heard: string[] = []
  const instance = { watches: new Map(), nextWd: () => 1, drop: () => {}, queue: (_wd: number, mask: number, _cookie: number, name: string) => { heard.push(`${mask.toString(16)} ${name}`) } }
  const found = await vfs.resolve('/', 'd', false, undefined)
  vfs.events.watch(instance as unknown as Inotify, eventPath(found.place) as string, true, IN.CREATE | IN.DELETE | IN.MOVED_FROM | IN.MOVED_TO | IN.ATTRIB)
  return { vfs, heard, disk: made }
}

const told = (mask: number, name: string): string => `${mask.toString(16)} ${name}`

describe('what a watched folder hears', () => {
  it('hears of a hard link made on the site\'s files', async () => {
    const { vfs, heard, disk } = await watched()
    await writeFile(join(disk.root, 'd', 'a'), 'x')
    await makeHardLink(vfs, undefined, '/', 'd/a', false, '/', 'd/b')
    // The new link count is the file's own news: Linux tells a folder watch of the new name alone.
    expect(heard).toEqual([told(IN.CREATE, 'b')])
  })

  it('hears of a named pipe made, renamed, renamed over a file and removed', async () => {
    const { vfs, heard, disk } = await watched()
    await makeFifo(vfs, await vfs.resolve('/', 'd/p', false, undefined))
    await renamePath(vfs, undefined, '/', 'd/p', '/', 'd/q')
    await writeFile(join(disk.root, 'd', 'f'), 'x')
    await renamePath(vfs, undefined, '/', 'd/q', '/', 'd/f')
    await unlinkFile(vfs, undefined, '/', 'd/f')
    expect(heard).toEqual([
      told(IN.CREATE, 'p'),
      told(IN.MOVED_FROM, 'p'), told(IN.MOVED_TO, 'q'),
      told(IN.MOVED_FROM, 'q'), told(IN.MOVED_TO, 'f'),
      told(IN.DELETE, 'f')
    ])
  })

  it('leaves a named pipe renamed to its own name where it was', async () => {
    const { vfs, heard } = await watched()
    await makeFifo(vfs, await vfs.resolve('/', 'd/p', false, undefined))
    await renamePath(vfs, undefined, '/', 'd/p', '/', 'd/p')
    expect(heard).toEqual([told(IN.CREATE, 'p')])
    expect(vfs.fifos.at((await vfs.resolve('/', 'd/p', false, undefined)).place)?.nlink).toBe(1)
  })
})
