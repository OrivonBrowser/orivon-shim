// Several kernels over one real disk, each a realm of its own as each Worker's is, with what a test does to a call of the
// store before it is made.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../../tests/support/real-disk-fs.js'
import type { Vfs } from '../../kernel/vfs/vfs.js'

async function realm () {
  vi.resetModules()
  const [names, open, vfs, create, record, seen, places, records] = await Promise.all([
    import('../../kernel/vfs/names.js'), import('../../kernel/vfs/open.js'), import('../../kernel/vfs/vfs.js'), import('../../kernel/meta/create.js'),
    import('../../kernel/meta/record.js'), import('../../kernel/vfs/seen.js'), import('../../kernel/vfs/places.js'), import('../../../fs/records.js')
  ])
  const { servedFilesFs } = await import('../../../worker/served-files-fs.js')
  const { answered } = await import('../../kernel/vfs/fresh.js')
  const [{ arrived }, { refresh }, { useLinkFs }] = await Promise.all([import('../../../fs/outside.js'), import('../../../fs/links.js'), import('../../../fs/link-store.js')])
  return {
    ...names, ...open, ...vfs, ...create, servedFilesFs, answered, arrived, refresh, useLinkFs,
    heardOutside: seen.heardOutside, changeRecord: record.changeRecord, flushRecords: records.flushRecords, recordedPaths: records.recordedPaths, namesTurn: seen.namesTurn, mountInMemory: places.mountInMemory
  }
}
export type Kernel = Awaited<ReturnType<typeof realm>>

/** What a test does to a call of the store before it is made, or once it has answered: wait, or refuse. */
export type Before = (call: string) => Promise<void> | void

export interface Site {
  readonly disk: RealDiskFs
  /** A kernel of its own. With `shipped`, the files the site serves the program, by their paths; `shared`: in shared memory, as an archive's. */
  readonly family: (before?: Before, after?: Before, shipped?: Readonly<Record<string, string>>, shared?: boolean) => Promise<Vfs>
  readonly of: (vfs: Vfs) => Kernel
  readonly end: () => Promise<void>
}

/** A site whose folder `d` holds `t1` and `t2`. */
export async function site (): Promise<Site> {
  const disk = await createRealDiskFs()
  await mkdir(join(disk.root, 'd'))
  await writeFile(join(disk.root, 'd/t1'), 'first file')
  await writeFile(join(disk.root, 'd/t2'), 'second file')
  const realms = new Map<Vfs, Kernel>()
  const store = (before: Before, after: Before): Orivon['fs'] => new Proxy(disk.orivon.fs, {
    get: (object, name) => {
      const member = Reflect.get(object, name) as unknown
      if (typeof member !== 'function') return member
      return async (...args: unknown[]) => {
        const call = `${String(name)} ${args.filter((each) => typeof each === 'string').join(' ')}`
        await before(call)
        const answer = await (member as (...a: unknown[]) => unknown).apply(object, args)
        await after(call)
        return answer
      }
    }
  })
  return {
    disk,
    family: async (before = () => {}, after = () => {}, shipped, shared = false) => {
      const mine = await realm()
      const fs = store(before, after)
      const archive = shared ? new Uint8Array(new SharedArrayBuffer(1 << 17)) : undefined
      let end = 0
      const files = Object.entries(shipped ?? {}).map(([path, text]) => {
        const bytes = new TextEncoder().encode(text)
        archive?.set(bytes, end)
        return { path, bytes: archive?.subarray(end, end += bytes.length) ?? bytes }
      })
      const over = shipped === undefined ? fs : mine.servedFilesFs(fs, files, '.')
      const vfs = new mine.Vfs(over)
      // The store of links is read by whoever asks about the first path; here the threads ask first.
      if (shared) { mine.useLinkFs(over); await mine.refresh() }
      realms.set(vfs, mine)
      return vfs
    },
    of: (vfs) => realms.get(vfs) as Kernel,
    end: async () => {
      for (const vfs of realms.keys()) vfs.release()
      await disk.cleanup()
    }
  }
}

export interface Gate { readonly wait: Promise<void>, readonly reached: Promise<void>, readonly open: () => void, readonly reach: () => void }

export function gate (): Gate {
  let open!: () => void
  let reach!: () => void
  return { wait: new Promise<void>((resolve) => { open = resolve }), reached: new Promise<void>((resolve) => { reach = resolve }), open: () => { open() }, reach: () => { reach() } }
}
