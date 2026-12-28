// Where `tar -x` may write, as GNU tar decides it: never through a link that leads out of the folder it unpacks in,
// a link at an entry's own name is replaced, and a link that could lead out is made after everything else.

import { relative, resolve } from 'path/posix'

/** What unpacking needs of the engine's files. */
export interface ExtractFiles {
  mkdir: (path: string, options: { recursive: boolean }) => Promise<void>
  writeFile: (path: string, content: Uint8Array) => Promise<void>
  symlink: (target: string, path: string) => Promise<void>
  lstat: (path: string) => Promise<{ isDirectory: boolean, isSymbolicLink: boolean }>
  realpath: (path: string) => Promise<string>
  rm: (path: string) => Promise<void>
  link: (existing: string, path: string) => Promise<void>
  readFileBuffer: (path: string) => Promise<Uint8Array>
}

export interface ExtractEntry {
  readonly header: { readonly type?: string, readonly linkname?: string | undefined }
  readonly data?: Uint8Array | undefined
}

class LeadsOut extends Error {
  constructor (readonly path: string) { super('Cannot open: a link above it leads out of the folder') }
}

export interface Extraction {
  add: (name: string, entry: ExtractEntry) => Promise<void>
  /** A second name of a file unpacked before it, as GNU tar stores one; a copy where the folder holds no hard link. */
  link: (name: string, linked: string) => Promise<void>
  finish: () => Promise<void>
}

export function extraction (files: ExtractFiles, base: string): Extraction {
  /** The links held back, by the path each is made at. */
  const later = new Map<string, { readonly name: string, readonly target: string }>()

  const found = async (path: string): Promise<{ isDirectory: boolean, isSymbolicLink: boolean } | undefined> => await files.lstat(path).catch((error: unknown) => {
    if ((error as { code?: unknown }).code === 'ENOENT') return undefined
    throw error
  })

  async function checkAbove (name: string, path: string): Promise<void> {
    let at = base
    for (const part of relative(base, path).split('/').slice(0, -1)) {
      at = resolve(at, part)
      const stats = await found(at)
      if (stats === undefined) return
      if (!stats.isSymbolicLink) continue
      const [real, root] = [await files.realpath(at), await files.realpath(base)]
      if (real !== root && !real.startsWith(`${root.replace(/\/$/, '')}/`)) throw new LeadsOut(name)
    }
  }

  /** Makes room at `path`: a link there is removed, and with `anyFile` so is a file. */
  async function clear (path: string, anyFile = false): Promise<void> {
    // The folder itself may be named through a link.
    if (path === base) return
    const stats = await found(path)
    if (stats !== undefined && (stats.isSymbolicLink || (anyFile && !stats.isDirectory))) await files.rm(path)
  }

  async function makeLink (target: string, path: string): Promise<void> {
    await files.mkdir(resolve(path, '..'), { recursive: true })
    await clear(path, true)
    await files.symlink(target, path)
  }

  return {
    async add (name, { header, data }) {
      const path = resolve(base, name)
      await checkAbove(name, path)
      later.delete(path)
      if (header.type === 'symlink') {
        const target = header.linkname ?? ''
        if (!target.startsWith('/') && !target.split('/').includes('..')) { await makeLink(target, path); return }
        await clear(path, true)
        later.set(path, { name, target })
        return
      }
      // As GNU tar, a file takes the name over: written through, it would change the file's other names too.
      await clear(path, header.type !== 'directory')
      if (header.type === 'directory') { await files.mkdir(path, { recursive: true }); return }
      await files.mkdir(resolve(path, '..'), { recursive: true })
      await files.writeFile(path, data ?? new Uint8Array(0))
    },
    async link (name, linked) {
      const [path, from] = [resolve(base, name), resolve(base, linked)]
      await checkAbove(name, path)
      await checkAbove(name, from)
      const stats = await files.lstat(from)
      if (from === path) return
      later.delete(path)
      await files.mkdir(resolve(path, '..'), { recursive: true })
      await clear(path, true)
      await files.link(from, path).catch(async (error: unknown) => {
        // A copy of a link would read through it, wherever it leads.
        if (stats.isSymbolicLink) throw error
        await files.writeFile(path, await files.readFileBuffer(from))
      })
    },
    async finish () {
      for (const [path, { name, target }] of later) {
        await checkAbove(name, path)
        await makeLink(target, path)
      }
    }
  }
}
