// The files step of the boot: it writes the files an app packed under the app path, where the app's own code reads
// them by path. `boot-contract.ts` gives the format a build packs them in.
//
// The boot runs it when the page's config lists packed files, after the runtime script and before main. The files
// are written through `fs.promises` of the Node layer, which the runtime carries and answers as it answers any
// built-in, and main is the first code that may read one of them.
//
// In the order it happens:
// 1. The record beside the app's folder is read: the stamp written last, and each file's path and hash. A record
//    with the config's stamp ends the step, with nothing fetched and nothing written.
// 2. The index is fetched and held to the config's stamp.
// 3. The record is replaced by one with no stamp, in which every file about to be written or removed has no hash.
//    A run that stops from here on finds that record at the next start: it runs again, and takes no file this run
//    may have left half done for written, whatever stamp it then installs.
// 4. Each part that holds a byte of a file to write is fetched, in order, and read as a stream; the files are cut
//    out of the bytes as they arrive. A file whose hash the record holds is not written again. At most
//    `WRITES_IN_FLIGHT` writes are in flight, and the stream is read no further while they are.
// 5. The files of the record that the index no longer lists are removed, and the folders that leaves empty.
// 6. The record is written with the stamp.
//
// While it writes, the held page shows one line with a count. A failure rejects with an error that names the file or
// the address it was about, which the boot shows over the page; the next start runs the step again.

import { parseFilesIndex, type BootConfig, type FilesIndex, type PackedFile } from './boot-contract.js'
import { drawNotice } from './error-overlay.js'
import { siteUrl } from './page-hold.js'
import { RUNTIME_GLOBAL, type BootStep } from './seams.js'

/**
 * How many files are being written at one time, at most. Each write is one call to the browser, which holds a site to
 * a number of calls a second and lets about eighty writes a second through: with this many in flight a large app is
 * written at that pace, and the calls of the page's other code are not kept waiting behind thousands of queued ones.
 */
export const WRITES_IN_FLIGHT = 8

/** The members of `fs.promises` the step calls. */
export interface InstallFs {
  readFile: (path: string, encoding: 'utf8') => Promise<string>
  writeFile: (path: string, data: Uint8Array | string) => Promise<void>
  mkdir: (path: string, options: { recursive: true }) => Promise<unknown>
  rm: (path: string, options: { force: true }) => Promise<void>
  /** Removes a folder that is empty, and rejects for one that is not. */
  rmdir: (path: string) => Promise<void>
}

/** What a fetch answers, as far as the step reads it. Where it has no `body` to read as a stream, the whole of it is read at once. */
export type FetchedFile = Pick<Response, 'ok' | 'status' | 'text' | 'arrayBuffer' | 'body'>

export interface InstallDeps {
  readonly fs: InstallFs
  /** Fetches a file of the site by its URL relative to the site root. */
  readonly fetch: (url: string) => Promise<FetchedFile>
  /** Called before the first file is written, and after each one. Not called by a run that writes none. */
  readonly progress?: (written: number, total: number) => void
}

/** What one run did, as paths under the app path. */
export interface Installed {
  readonly written: readonly string[]
  readonly removed: readonly string[]
}

/** What the step keeps of a run: the stamp once every file is written, `null` until then; and each file with its hash, `null` for one that may be half written or is about to go. */
interface InstallRecord {
  readonly schema: 1
  readonly stamp: string | null
  readonly files: ReadonlyArray<{ readonly path: string, readonly hash: string | null }>
}

/** Where the record is kept: beside the app's folder, never in it, so the app finds in its folder the files it packed and no other. */
export function installRecordPath (appPath: string): string {
  return `${appPath.replace(/\/+$/, '')}.files.json`
}

/** The line the held page shows while the files are written. */
export function unpackingLine (written: number, total: number): string {
  return `Unpacking this Web3site's files: ${String(written)} of ${String(total)}.`
}

/** What an error says, read off its `message`: an error of another realm is no instance of this realm's `Error`. */
const reasonOf = (error: unknown): string => {
  const message = (error as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string' ? message : String(error)
}

/** The record at `path`, or `undefined` where there is none or it is not one this file wrote. */
async function readRecord (fs: InstallFs, path: string): Promise<InstallRecord | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(path, 'utf8')) as Partial<InstallRecord> | null
    if (typeof value !== 'object' || value === null || value.schema !== 1 || !Array.isArray(value.files)) return undefined
    if (typeof value.stamp !== 'string' && value.stamp !== null) return undefined
    const sound = value.files.every((file: unknown) => {
      const { path: listed, hash } = (file ?? {}) as { path?: unknown, hash?: unknown }
      return typeof listed === 'string' && (typeof hash === 'string' || hash === null)
    })
    return sound ? value as InstallRecord : undefined
  } catch {
    return undefined
  }
}

/** One file of the site, or an error that names it and says why it did not come. */
async function fetched (deps: InstallDeps, url: string, what: string): Promise<FetchedFile> {
  let response: FetchedFile
  try {
    response = await deps.fetch(url)
  } catch (error) {
    throw new Error(`${what} at ${url} could not be fetched: ${reasonOf(error)}`, { cause: error })
  }
  if (!response.ok) throw new Error(`${what} at ${url} could not be fetched: the Web3site answered ${String(response.status)}.`)
  return response
}

/** Hands `each` the bytes of `response` as they arrive, one chunk at a time, and waits for it before it reads on. */
async function readChunks (response: FetchedFile, each: (chunk: Uint8Array) => Promise<void>): Promise<void> {
  const reader = response.body?.getReader()
  if (reader === undefined) {
    await each(new Uint8Array(await response.arrayBuffer()))
    return
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      if (value !== undefined) await each(value)
    }
  } finally {
    // Read to its end this does nothing; left early, it stops the download.
    void reader.cancel().catch(() => {})
  }
}

/** Work kept to `limit` at a time. */
interface Flight {
  /** Starts `work` once fewer than `limit` are running, and resolves as it starts. Once one has failed it starts no more and throws that failure. */
  start: (work: () => Promise<void>) => Promise<void>
  /** Resolves once nothing is running, whatever became of it. */
  idle: () => Promise<void>
  /** Throws the first failure, if there was one. */
  check: () => void
}

function createFlight (limit: number): Flight {
  const flying = new Set<Promise<void>>()
  let failed: { readonly error: unknown } | undefined
  const check = (): void => { if (failed !== undefined) throw failed.error }
  return {
    start: async (work) => {
      while (flying.size >= limit) await Promise.race(flying)
      check()
      const flight: Promise<void> = work().catch((error: unknown) => { failed ??= { error } }).finally(() => { flying.delete(flight) })
      flying.add(flight)
    },
    idle: async () => { await Promise.all(flying) },
    check
  }
}

/** The folders above `path`, a path under the app path: `a/b/c.txt` gives `a` and `a/b`. */
function foldersOf (path: string): string[] {
  return path.split('/').slice(0, -1).map((_segment, depth, segments) => segments.slice(0, depth + 1).join('/'))
}

interface Target {
  readonly deps: InstallDeps
  /** With no slash at its end. */
  readonly appPath: string
  /** Makes the folder of the file at an absolute path, once for a folder however many files ask. */
  readonly folderOf: (file: string) => Promise<unknown>
}

/** Fetches the parts that hold a byte of a file in `toWrite` and writes each such file under the app path: 4 in the order above. */
async function writeFiles ({ deps, appPath, folderOf }: Target, index: FilesIndex, toWrite: readonly PackedFile[]): Promise<void> {
  const flight = createFlight(WRITES_IN_FLIGHT)
  let written = 0
  deps.progress?.(0, toWrite.length)
  const write = async (file: PackedFile, bytes: Uint8Array): Promise<void> => {
    await flight.start(async () => {
      const target = `${appPath}/${file.path}`
      try {
        await folderOf(target)
        await deps.fs.writeFile(target, bytes)
      } catch (error) {
        throw new Error(`The file '${file.path}' of this app could not be written to ${target}: ${reasonOf(error)}`, { cause: error })
      }
      written += 1
      deps.progress?.(written, toWrite.length)
    })
  }

  /** Where each file's first byte lies among the bytes of all the parts, read in order. */
  const starts = new Map<PackedFile, number>()
  let end = 0
  for (const file of index.files) {
    starts.set(file, end)
    end += file.size
  }
  /** The files to write that have bytes, in the order their bytes arrive; `next` is the first not yet cut out. */
  const wanted = toWrite.filter((file) => file.size > 0)
  let next = 0
  /** The file being filled, where the bytes read so far end inside it. */
  let open: { readonly file: PackedFile, readonly bytes: Uint8Array, filled: number } | undefined

  /** The files `chunk` completes; `from` is where its first byte lies among all the bytes. */
  const cut = (chunk: Uint8Array, from: number): Array<[PackedFile, Uint8Array]> => {
    const complete: Array<[PackedFile, Uint8Array]> = []
    for (let at = 0; at < chunk.length;) {
      if (open === undefined) {
        const file = wanted[next]
        if (file === undefined) break
        const skipped = (starts.get(file) ?? 0) - (from + at)
        if (skipped >= chunk.length - at) break
        at += skipped
        // A copy of exactly the file's size: a view into the chunk would send the whole chunk with every write.
        open = { file, bytes: new Uint8Array(file.size), filled: 0 }
      }
      const count = Math.min(open.file.size - open.filled, chunk.length - at)
      open.bytes.set(chunk.subarray(at, at + count), open.filled)
      open.filled += count
      at += count
      if (open.filled === open.file.size) {
        complete.push([open.file, open.bytes])
        open = undefined
        next += 1
      }
    }
    return complete
  }

  try {
    for (const file of toWrite) {
      if (file.size === 0) await write(file, new Uint8Array(0))
    }
    let begins = 0
    for (const part of index.parts) {
      const ends = begins + part.size
      const file = wanted[next]
      // A part is fetched when the file being filled runs on into it, or the next file to write begins in it.
      if (open !== undefined || (file !== undefined && (starts.get(file) ?? 0) < ends)) {
        const what = "A part of the app's packed files"
        const response = await fetched(deps, part.url, what)
        let read = 0
        try {
          await readChunks(response, async (chunk) => {
            const from = begins + read
            read += chunk.length
            if (read > part.size) throw new Error(`${what} at ${part.url} holds more than the ${String(part.size)} bytes its index gives it.`)
            for (const [complete, bytes] of cut(chunk, from)) await write(complete, bytes)
          })
        } catch (error) {
          // A write that failed is told as it is; anything else is the part's own failure to arrive.
          flight.check()
          if (reasonOf(error).startsWith(what)) throw error
          throw new Error(`${what} at ${part.url} stopped arriving after ${String(read)} of ${String(part.size)} bytes: ${reasonOf(error)}`, { cause: error })
        }
        if (read < part.size) throw new Error(`${what} at ${part.url} ended after ${String(read)} of the ${String(part.size)} bytes its index gives it.`)
      }
      begins = ends
    }
  } finally {
    await flight.idle()
  }
  flight.check()
}

/** Removes the files at `stale`, then each folder that held one and holds no file of `index`, deepest first, where it is left empty: 5 in the order above. */
async function removeStale ({ deps, appPath }: Target, index: FilesIndex, stale: readonly string[]): Promise<void> {
  const flight = createFlight(WRITES_IN_FLIGHT)
  try {
    for (const path of stale) {
      await flight.start(async () => {
        const target = `${appPath}/${path}`
        try {
          await deps.fs.rm(target, { force: true })
        } catch (error) {
          throw new Error(`The file '${path}', which this version of the app no longer has, could not be removed from ${target}: ${reasonOf(error)}`, { cause: error })
        }
      })
    }
  } finally {
    await flight.idle()
  }
  flight.check()

  const kept = new Set(index.files.flatMap((file) => foldersOf(file.path)))
  const left = new Set(stale.flatMap(foldersOf).filter((folder) => !kept.has(folder)))
  for (const folder of [...left].sort((a, b) => b.split('/').length - a.split('/').length)) {
    // A folder that still holds something, a file the app itself wrote there, is not empty and stays.
    await deps.fs.rmdir(`${appPath}/${folder}`).catch(() => {})
  }
}

/**
 * Brings the files under `config.appPath` to what the index at `config.files.index` lists, and answers what it wrote
 * and removed. With the config's stamp already on record it does nothing; with no packed files in the config it does
 * nothing either.
 */
export async function installPackedFiles (config: Pick<BootConfig, 'files' | 'appPath'>, deps: InstallDeps): Promise<Installed> {
  const packed = config.files
  if (packed === null) return { written: [], removed: [] }
  const { fs } = deps
  const appPath = config.appPath.replace(/\/+$/, '')
  const recordPath = installRecordPath(appPath)
  const record = await readRecord(fs, recordPath)
  if (record?.stamp === packed.stamp) return { written: [], removed: [] }

  const index = parseFilesIndex(await (await fetched(deps, packed.index, "The index of the app's packed files")).text())
  if (index.stamp !== packed.stamp) {
    throw new Error(`The index of the app's packed files at ${packed.index} carries the stamp '${index.stamp}', and this page was built with the stamp '${packed.stamp}': the two come from different builds of the app. Reloading the page fetches both again.`)
  }

  const known = new Map(record?.files.map(({ path, hash }) => [path, hash]))
  const listed = new Set(index.files.map((file) => file.path))
  const toWrite = index.files.filter((file) => known.get(file.path) !== file.hash)
  const stale = (record?.files ?? []).map((file) => file.path).filter((path) => !listed.has(path))

  const folders = new Map<string, Promise<unknown>>()
  const folder = async (path: string): Promise<unknown> => {
    let made = folders.get(path)
    if (made === undefined) {
      made = fs.mkdir(path, { recursive: true })
      folders.set(path, made)
    }
    return await made
  }
  const keep = async (kept: InstallRecord): Promise<void> => {
    try {
      // A first run has no folder yet for the record to lie beside.
      if (record === undefined) await folder(appPath)
      await fs.writeFile(recordPath, JSON.stringify(kept))
    } catch (error) {
      throw new Error(`The record of the app's unpacked files could not be written to ${recordPath}: ${reasonOf(error)}`, { cause: error })
    }
  }

  if (toWrite.length > 0 || stale.length > 0) {
    const target: Target = { deps, appPath, folderOf: async (file) => await folder(file.slice(0, file.lastIndexOf('/'))) }
    const unsure = new Set(toWrite.map((file) => file.path))
    await keep({
      schema: 1,
      stamp: null,
      files: [...index.files.map(({ path, hash }) => ({ path, hash: unsure.has(path) ? null : hash })), ...stale.map((path) => ({ path, hash: null }))]
    })
    if (toWrite.length > 0) await writeFiles(target, index, toWrite)
    if (stale.length > 0) await removeStale(target, index, stale)
  }
  await keep({ schema: 1, stamp: index.stamp, files: index.files.map(({ path, hash }) => ({ path, hash })) })
  return { written: toWrite.map((file) => file.path), removed: stale }
}

const NOTICE = '[data-orivon-electron-overlay="notice"]'

/**
 * The boot's step. It takes `fs` from the runtime the boot has loaded and `fetch` from the realm, shows the count on
 * the held page while files are written, and takes the line away once they are.
 */
export const installFiles: BootStep = async (env) => {
  const { config, global } = env
  if (config.files === null) return
  const runtime = global[RUNTIME_GLOBAL]?.runtime
  if (runtime === undefined || runtime === null) {
    throw new Error("The app's packed files are written through the fs module the runtime carries, and this page has no runtime yet: the files step runs after the runtime script.")
  }
  const fetch = global.fetch
  if (typeof fetch !== 'function') throw new Error("The app's packed files are fetched with the page's fetch, and this realm has none.")
  const { document } = global
  let shown = false
  await installPackedFiles(config, {
    fs: (runtime.require('fs') as { promises: InstallFs }).promises,
    fetch: async (url) => await (fetch as (url: string) => Promise<FetchedFile>).call(global, siteUrl(global, url)),
    progress: (written, total) => {
      if (document === undefined || !env.page.held) return
      drawNotice(document, unpackingLine(written, total))
      shown = true
    }
  })
  if (shown) document?.querySelector(NOTICE)?.remove()
}
