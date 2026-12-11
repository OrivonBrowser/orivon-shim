// An app's packed files as a build writes them, for the tests of the index's parser and of the files step: the
// index and its parts, a site that serves them in chunks of a chosen size, and a file system in memory that says
// what was asked of it and how many writes were in flight at once.

import { createHash } from 'node:crypto'
import { FILES_PART_BYTES, type FilesIndex } from '../../boot-contract.js'
import type { FetchedFile, InstallFs } from '../../install-files.js'

export function bytesOf (content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? new TextEncoder().encode(content) : content
}

export interface Packed {
  readonly index: FilesIndex
  /** Where the index is served, relative to the site root. */
  readonly indexUrl: string
  /** The files this set adds to a site: the index, and each part under its URL. */
  readonly site: ReadonlyMap<string, Uint8Array>
}

/**
 * Packs `files` in the order given, as the format states it: their bytes one after another, cut every `partBytes`,
 * each file placed where its first byte lies.
 */
export function packFiles (files: Readonly<Record<string, string | Uint8Array>>, stamp: string, partBytes = FILES_PART_BYTES): Packed {
  const entries = Object.entries(files).map(([path, content]) => ({ path, bytes: bytesOf(content) }))
  const all = new Uint8Array(entries.reduce((sum, { bytes }) => sum + bytes.length, 0))
  let position = 0
  for (const { bytes } of entries) {
    all.set(bytes, position)
    position += bytes.length
  }
  const cut: Uint8Array[] = []
  for (let from = 0; from < all.length; from += partBytes) cut.push(all.slice(from, from + partBytes))

  const site = new Map<string, Uint8Array>()
  const parts = cut.map((bytes, at) => {
    const url = `orivon-electron/files-${String(at)}.${stamp}.bin`
    site.set(url, bytes)
    return { url, size: bytes.length }
  })
  position = 0
  const listed = entries.map(({ path, bytes }) => {
    const part = Math.min(Math.floor(position / partBytes), Math.max(parts.length - 1, 0))
    const file = { path, size: bytes.length, hash: createHash('sha256').update(bytes).digest('hex'), part, offset: position - part * partBytes }
    position += bytes.length
    return file
  })
  const index: FilesIndex = { schema: 1, stamp, parts, files: listed }
  const indexUrl = `orivon-electron/files.${stamp}.json`
  site.set(indexUrl, bytesOf(JSON.stringify(index)))
  return { index, indexUrl, site }
}

export interface FakeSite {
  /** `fetch` of a URL relative to the site root: the file in chunks, or a 404. */
  readonly fetch: (url: string) => Promise<FetchedFile>
  /** Every URL asked for, in order. */
  readonly requested: string[]
  readonly files: Map<string, Uint8Array>
  /** Adds the files of a packed set. */
  serve: (packed: Packed) => void
}

/** A site that answers each file as a stream of chunks of `chunk` bytes, or whole through `arrayBuffer()` where `chunk` is 0. */
export function fakeSite (chunk = 5): FakeSite {
  const files = new Map<string, Uint8Array>()
  const requested: string[] = []
  return {
    files,
    requested,
    serve: (packed) => { for (const [url, bytes] of packed.site) files.set(url, bytes) },
    fetch: async (url) => {
      requested.push(url)
      const bytes = files.get(url)
      if (bytes === undefined) return new Response('', { status: 404 })
      if (chunk === 0) return { ok: true, status: 200, body: null, text: async () => new TextDecoder().decode(bytes), arrayBuffer: async () => bytes.slice().buffer }
      let from = 0
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => {
          if (from >= bytes.length) { controller.close(); return }
          controller.enqueue(bytes.slice(from, from + chunk))
          from += chunk
        }
      })
      return new Response(body, { status: 200 })
    }
  }
}

export interface MemoryFs {
  /** What the files step is given: the members of `fs.promises` it calls. */
  readonly promises: InstallFs
  /** Every file, by its absolute path. */
  readonly files: Map<string, Uint8Array>
  /** What was asked, in order: `mkdir <path>`, `write <path>`, `rm <path>`, `rmdir <path>`. */
  readonly calls: string[]
  /** The most writes that were in flight at one time. */
  readonly peak: () => number
  /** The text of a file, or `undefined` where there is none. */
  text: (path: string) => string | undefined
  /** From now on a write of `path` fails with `error`; `undefined` heals it. */
  breakWrite: (path: string, error: Error | undefined) => void
}

const coded = (code: string, text: string): Error => Object.assign(new Error(`${code}: ${text}`), { code })

/** `fs.promises`, as far as the files step uses it, over a table. A file needs its folder made first, and a folder is removed only empty. */
export function memoryFs (): MemoryFs {
  const files = new Map<string, Uint8Array>()
  const folders = new Set<string>(['/'])
  const calls: string[] = []
  const broken = new Map<string, Error>()
  let inFlight = 0
  let peak = 0
  const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'
  const turn = async (): Promise<void> => { await new Promise<void>((resolve) => { setImmediate(resolve) }) }

  const promises: InstallFs = {
    readFile: async (path) => {
      await turn()
      const bytes = files.get(path)
      if (bytes === undefined) throw coded('ENOENT', `no such file or directory, open '${path}'`)
      return new TextDecoder().decode(bytes)
    },
    writeFile: async (path, data) => {
      calls.push(`write ${path}`)
      inFlight += 1
      peak = Math.max(peak, inFlight)
      try {
        await turn()
        const failure = broken.get(path)
        if (failure !== undefined) throw failure
        if (!folders.has(parentOf(path))) throw coded('ENOENT', `no such file or directory, open '${path}'`)
        files.set(path, bytesOf(data).slice())
      } finally {
        inFlight -= 1
      }
    },
    mkdir: async (path) => {
      calls.push(`mkdir ${path}`)
      await turn()
      for (let folder = path; folder !== '/' && folder !== ''; folder = parentOf(folder)) folders.add(folder)
    },
    rm: async (path) => {
      calls.push(`rm ${path}`)
      await turn()
      files.delete(path)
    },
    rmdir: async (path) => {
      calls.push(`rmdir ${path}`)
      await turn()
      const inside = [...files.keys(), ...folders].some((other) => other.startsWith(`${path}/`))
      if (inside) throw coded('ENOTEMPTY', `directory not empty, rmdir '${path}'`)
      if (!folders.delete(path)) throw coded('ENOENT', `no such file or directory, rmdir '${path}'`)
    }
  }
  return {
    promises,
    files,
    calls,
    peak: () => peak,
    text: (path) => {
      const bytes = files.get(path)
      return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
    },
    breakWrite: (path, error) => {
      if (error === undefined) broken.delete(path)
      else broken.set(path, error)
    }
  }
}
