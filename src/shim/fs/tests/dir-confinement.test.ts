// A recursive `opendir` stays inside the app's files and never follows a link. Each folder met is listed through `readdir`, so
// confinement, links and the folders above the root behave as they do for `readdir`, and a link is a symlink `Dirent`: it is
// listed and never opened, whether it points inside the folder, outside the app's files or above its root. Held beside Node's
// own walk, which lists the same entries for the same tree, and for the root of the app, which the walk refuses as `readdir` does.

import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, posix, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nodeScratch } from './support/beside-node.js'
import { loadShim, unloadShim, type Fs } from './support/shim-on-disk.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'

afterEach(unloadShim)

/** Every entry the review's tree gives, by its path under `top` and its kind, sorted. */
const EXPECTED = ['folder-link:link', 'out-link:link', 'real:dir', 'real/inner:dir', 'real/inner/f.txt:file', 'up-link:link']

interface Walkable {
  read: () => Promise<any>
  readSync: () => any
  close: () => Promise<void>
  closeSync: () => void
}

type Walked = readonly string[]

function kindOf (entry: { isSymbolicLink: () => boolean, isDirectory: () => boolean }): string {
  return entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'dir' : 'file'
}

/** A path with `/` for the host's separator: Node on Windows answers its own, the shim always `/`. */
const slashed = (path: string): string => path.split(sep).join('/')

/** An entry as its path under `top` and its kind. */
const nameOf = (top: string, entry: { name: string, parentPath: string }): readonly [string, string] => [posix.relative(slashed(top), posix.join(slashed(entry.parentPath), entry.name)), kindOf(entry as never)]

/** The entries by path, as `path:kind`. */
const sorted = (found: Array<readonly [string, string]>): Walked => found.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, kind]) => `${path}:${kind}`)

/** The entries of a walk by `read()`, sorted. */
async function walkAsync (top: string, dir: Walkable): Promise<Walked> {
  const found: Array<readonly [string, string]> = []
  for (let entry = await dir.read(); entry !== null; entry = await dir.read()) found.push(nameOf(top, entry))
  await dir.close()
  return sorted(found)
}

/** The entries of a walk by `readSync()`, sorted. */
function walkSync (top: string, dir: Walkable): Walked {
  const found: Array<readonly [string, string]> = []
  for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) found.push(nameOf(top, entry))
  dir.closeSync()
  return sorted(found)
}

/** The tree on Node's disk, with real links. */
function growNode (root: string): void {
  mkdirSync(join(root, 'top/real/inner'), { recursive: true })
  writeFileSync(join(root, 'top/real/inner/f.txt'), '')
  symlinkSync('real', join(root, 'top/folder-link'))
  symlinkSync('/etc', join(root, 'top/out-link'))
  symlinkSync('../../..', join(root, 'top/up-link'))
}

/** The same tree as the shim keeps it. */
async function growShim (fs: Fs): Promise<void> {
  await fs.promises.mkdir('top/real/inner', { recursive: true })
  await fs.promises.writeFile('top/real/inner/f.txt', '')
  await fs.promises.symlink('real', 'top/folder-link')
  await fs.promises.symlink('/etc', 'top/out-link')
  await fs.promises.symlink('../../..', 'top/up-link')
}

describe('a recursive opendir over links', () => {
  it('lists the links it meets as links and never opens them, as Node\'s walk does, for every bufferSize', async () => {
    const scratch = nodeScratch()
    try {
      growNode(scratch.dir)
      const { opendir } = await import('node:fs/promises')
      const loaded = await loadShim()
      await growShim(loaded.fs)
      for (const bufferSize of [1, 2, 32]) {
        const options = { recursive: true, bufferSize }
        const node = await walkAsync(join(scratch.dir, 'top'), await opendir(join(scratch.dir, 'top'), options))
        const shim = await walkAsync('top', await loaded.fs.promises.opendir('top', options))
        expect(node, `node ${bufferSize}`).toEqual(EXPECTED)
        expect(shim, `shim ${bufferSize}`).toEqual(EXPECTED)
      }
    } finally {
      scratch.cleanup()
    }
  })

  it('does the same for opendirSync, and for the callback form', async () => {
    const scratch = nodeScratch()
    try {
      growNode(scratch.dir)
      const { opendirSync } = await import('node:fs')
      const loaded = await loadShim('page')
      await growShim(loaded.fs)
      const options = { recursive: true, bufferSize: 1 }
      expect(walkSync(join(scratch.dir, 'top'), opendirSync(join(scratch.dir, 'top'), options) as never)).toEqual(EXPECTED)
      expect(walkSync('top', loaded.fs.opendirSync('top', options) as never)).toEqual(EXPECTED)
      const viaCallback = await new Promise<Walkable>((resolve, reject) => {
        loaded.fs.opendir('top', options, (error, dir) => { if (error !== null) reject(error); else resolve(dir as never) })
      })
      expect(await walkAsync('top', viaCallback)).toEqual(EXPECTED)
    } finally {
      scratch.cleanup()
    }
  })

  it('stops at the app\'s root, which it refuses as readdir does: EACCES naming opendir, from the folder above it and from the root itself', async () => {
    const loaded = await loadShim('page')
    await growShim(loaded.fs)
    const failure = { code: 'EACCES', syscall: 'opendir' }
    // `/orivon` lists as `readdir` lists it, the one entry toward the root, and the walk fails where it meets that entry.
    const above = await loaded.fs.promises.opendir('/orivon', { recursive: true })
    await expect(above.read()).rejects.toMatchObject(failure)
    expect(await above.read()).toBeNull()
    await above.close()
    const aboveSync = loaded.fs.opendirSync('/orivon', { recursive: true })
    expect(() => aboveSync.readSync()).toThrow(expect.objectContaining(failure))
    expect(aboveSync.readSync()).toBeNull()
    aboveSync.closeSync()
    await expect(loaded.fs.promises.opendir(VIRTUAL_ROOT, { recursive: true })).rejects.toMatchObject(failure)
    expect(() => loaded.fs.opendirSync(VIRTUAL_ROOT, { recursive: true })).toThrow(expect.objectContaining(failure))
    await expect(loaded.fs.promises.opendir('.', { recursive: true })).rejects.toMatchObject(failure)
  })

  it('does not list what a link points at: the folder above the root is not reached through up-link, nor /etc through out-link', async () => {
    const loaded = await loadShim('page')
    await growShim(loaded.fs)
    const walked = await walkAsync('top', await loaded.fs.promises.opendir('top', { recursive: true }))
    expect(walked.filter((name) => name.startsWith('up-link/') || name.startsWith('out-link/') || name.startsWith('folder-link/'))).toEqual([])
    expect(walked.filter((name) => name.startsWith('real/'))).toEqual(['real/inner:dir', 'real/inner/f.txt:file'])
  })
})
