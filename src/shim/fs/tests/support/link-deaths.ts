// Makes one change to a site's links in a realm that dies before its nth call of orivon.fs, for every n until the change is
// done, and says what a realm that starts then finds. A dead realm's calls are never made and never answered.

import type { Orivon } from '../../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../../tests/support/real-disk-fs.js'
import type { LinkFs } from './link-stress-loops.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
export type Family = 'without a channel' | 'worker' | 'page'

/** Each change: what is there before, what is done. All in a folder: a name in the root is listed from an index that is written after it. */
export const CHANGES: Readonly<Record<string, { readonly before: (fs: LinkFs) => Promise<void>, readonly change: (fs: LinkFs) => Promise<void> }>> = {
  'the first link of a file': { before: async () => {}, change: async ({ promises: p }) => { await p.link('f/a', 'f/b') } },
  'a third name': { before: async ({ promises: p }) => { await p.link('f/a', 'f/b') }, change: async ({ promises: p }) => { await p.link('f/b', 'f/d/c') } },
  'a second name of a symbolic link': { before: async ({ promises: p }) => { await p.symlink('a', 'f/s') }, change: async ({ promises: p }) => { await p.link('f/s', 'f/t') } },
  'a symbolic link': { before: async () => {}, change: async ({ promises: p }) => { await p.symlink('a', 'f/s') } },
  'the removal of one name of two': { before: async ({ promises: p }) => { await p.link('f/a', 'f/b') }, change: async ({ promises: p }) => { await p.unlink('f/a') } },
  'the removal of one name of three': {
    before: async ({ promises: p }) => { await p.link('f/a', 'f/b'); await p.link('f/a', 'f/c') },
    change: async ({ promises: p }) => { await p.unlink('f/b') }
  },
  'the removal of a symbolic link': { before: async ({ promises: p }) => { await p.symlink('a', 'f/s') }, change: async ({ promises: p }) => { await p.unlink('f/s') } },
  'the rename of a name': { before: async ({ promises: p }) => { await p.link('f/a', 'f/b') }, change: async ({ promises: p }) => { await p.rename('f/b', 'f/d/b') } },
  'the rename of a file over a name': { before: async ({ promises: p }) => { await p.link('f/a', 'f/b') }, change: async ({ promises: p }) => { await p.rename('f/z', 'f/b') } },
  'the rename of a name over a name of another file': {
    before: async ({ promises: p }) => { await p.link('f/a', 'f/b'); await p.link('f/z', 'f/y') },
    change: async ({ promises: p }) => { await p.rename('f/a', 'f/y') }
  },
  'the rename of a folder with names in it': {
    before: async ({ promises: p }) => { await p.link('f/a', 'f/d/b'); await p.link('f/d/in', 'f/out'); await p.symlink('in', 'f/d/s') },
    change: async ({ promises: p }) => { await p.rename('f/d', 'f/e') }
  },
  'rm -r of a folder with names in it': {
    before: async ({ promises: p }) => { await p.link('f/a', 'f/d/b'); await p.link('f/d/in', 'f/d/in2'); await p.link('f/d/in', 'f/out'); await p.symlink('in', 'f/d/s') },
    change: async ({ promises: p }) => { await p.rm('f/d', { recursive: true }) }
  },
  'rm -r of a folder with every name of a file in it': {
    before: async ({ promises: p }) => { await p.link('f/d/in', 'f/d/in2') },
    change: async ({ promises: p }) => { await p.rm('f/d', { recursive: true }) }
  }
}

/** Every path of the site with what a program sees of it: its text and link count, or its target. */
export async function seen (fs: LinkFs, folder = '.'): Promise<Record<string, string>> {
  const all: Record<string, string> = {}
  for (const entry of await fs.promises.readdir(folder, { withFileTypes: true }) as unknown as Array<{ name: string, isDirectory: () => boolean, isSymbolicLink: () => boolean }>) {
    const path = folder === '.' ? entry.name : `${folder}/${entry.name}`
    if (entry.isDirectory()) Object.assign(all, { [`${path}/`]: '' }, await seen(fs, path))
    else if (entry.isSymbolicLink()) all[path] = `-> ${String(await fs.promises.readlink(path))} (${String((await fs.promises.lstat(path)).nlink)})`
    else all[path] = await fs.promises.readFile(path, 'utf8').then(async (text) => `${String(text)} (${String((await fs.promises.stat(path)).nlink)})`, String)
  }
  return all
}

export interface Death {
  /** The call it died at, or `undefined` for the run that came to its end. */
  readonly at: string | undefined
  readonly found: Readonly<Record<string, string>>
  /** The files of the store: the hidden ones that hold bytes, and the names of its lock. */
  readonly hidden: number
  readonly lock: readonly string[]
}

export interface Deaths { readonly before: Readonly<Record<string, string>>, readonly after: Readonly<Record<string, string>>, readonly deaths: readonly Death[] }

export function orivonOf (disk: RealDiskFs, family: Family): Orivon {
  const { open: _open, ...page } = disk.syncFs
  return { ...disk.orivon, ...(family === 'without a channel' ? {} : { [SYNCHRONOUS]: { fs: family === 'worker' ? disk.syncFs : page } }) } as unknown as Orivon
}

/** `disk`'s orivon, whose `count`th call and every one after it is not made. A synchronous one throws, as nothing can hold the thread for ever. */
export function dying (disk: RealDiskFs, family: Family, count: number, died: (at: string) => void): Orivon {
  let calls = 0
  let dead = false
  const wrap = (fs: object, blocking: boolean): object => Object.fromEntries(Object.entries(fs).map(([name, member]) => [name, typeof member !== 'function'
    ? member
    : (...args: unknown[]) => {
        calls += 1
        if (!dead && calls === count) { dead = true; died(`${name} ${String(args[0])}`) }
        if (!dead) return (member as (...a: unknown[]) => unknown)(...args)
        if (blocking) throw new Error('dead')
        return new Promise(() => {})
      }]))
  const whole = orivonOf(disk, family) as unknown as { fs: object, [SYNCHRONOUS]?: { fs: object } }
  const twin = whole[SYNCHRONOUS]
  return { ...whole, fs: wrap(whole.fs, false), ...(twin === undefined ? {} : { [SYNCHRONOUS]: { fs: wrap(twin.fs, true) } }) } as unknown as Orivon
}

export async function deathsOf (name: string, family: Family, realm: () => Promise<LinkFs>): Promise<Deaths> {
  const { before, change } = CHANGES[name] as (typeof CHANGES)[string]
  const globals = globalThis as { orivon?: unknown }
  let first: Record<string, string> | undefined
  const deaths: Death[] = []
  for (let count = 1; ; count += 1) {
    const disk = await createRealDiskFs()
    try {
      globals.orivon = orivonOf(disk, family)
      const setUp = await realm()
      await setUp.promises.mkdir('f/d', { recursive: true })
      for (const path of ['f/a', 'f/z', 'f/d/in', 'w']) await setUp.promises.writeFile(path, `bytes of ${path}`)
      // The site has a hard link already, so its realms ask before they trust their tables.
      await setUp.promises.link('w', 'w2')
      await before(setUp)
      first ??= await seen(setUp)

      const doomed = await realm()
      await doomed.promises.stat('w')
      let at: string | undefined
      const death = new Promise<void>((resolve) => { globals.orivon = dying(disk, family, count, (call) => { at = call; resolve() }) })
      await Promise.race([change(doomed).catch(() => {}), death.then(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })])

      globals.orivon = orivonOf(disk, family)
      const next = await realm()
      // Any change takes the token over from the dead holder and puts right what it left.
      await next.promises.symlink('nowhere', 'next')
      await next.promises.unlink('next')
      const found = await seen(await realm())
      const store = await disk.orivon.fs.readdir('.orivon-shim-links')
      deaths.push({ at, found, hidden: store.filter((file) => file.startsWith('h')).length, lock: await disk.orivon.fs.readdir('.orivon-shim-links/lock') })
      if (at === undefined) return { before: first, after: found, deaths }
    } finally {
      await disk.cleanup()
    }
  }
}

/** The files with names of their own that `found` tells of: their texts, each once however many names it has. */
export const hiddenIn = (found: Readonly<Record<string, string>>): number => new Set(Object.values(found).filter((what) => /^bytes.*\(([2-9])\)$/.test(what))).size
