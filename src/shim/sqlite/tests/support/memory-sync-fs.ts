// A synchronous `orivon.fs` twin over memory, installed where a Worker's
// would be (`Symbol.for('orivon.synchronous')`), so the whole file layer under
// a database -- confinement, handles, errors -- runs as it would in a Worker.
// It records every call, and a test can make a call throw to model a crash.

import type { Orivon } from '../../../../contracts/capability-api.js'
import type { SyncFileHandleWire, SyncOrivonFs } from '../../../fs/sync-orivon.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')

interface MemoryFile { bytes: Uint8Array, length: number, mtimeMs?: number }

function orivonError (code: 'notFound' | 'exists', platformCode: string): Error {
  return Object.assign(new Error(`${platformCode} failure`), { name: 'OrivonError', code, platformCode })
}

export interface MemorySyncFs {
  readonly files: Map<string, MemoryFile>
  /** The calls themselves, for a test that plays another holder of the files. */
  readonly orivonFs: { stat (path: string): unknown, mkdir (path: string): void, writeFile (path: string, data: Uint8Array): void, rm (path: string, opts?: { recursive?: boolean }): void }
  /** One entry per call: `open:<path>:<flags>`, `read`, `write`, `truncate`, `sync`, `stat`, `close`, `rm:<path>`. */
  readonly calls: string[]
  /** Bytes handed to `write`, in total. */
  bytesWritten: number
  /** Called before every call is served; throw from it to model a crash at that call. */
  hook: (call: string) => void
  /** How many bytes of a `write` are taken, as a disk that is filling up takes only part: all of them unless a test says. */
  takes: (length: number) => number
  install (): void
  uninstall (): void
  contents (path: string): Uint8Array | undefined
  /** A copy of the files as they are now: what a crash would leave. */
  snapshot (): Map<string, MemoryFile>
  restore (snapshot: Map<string, MemoryFile>): void
}

export function createMemorySyncFs (): MemorySyncFs {
  const files = new Map<string, MemoryFile>()
  /** Each folder made, with when an entry of it last changed. */
  const directories = new Map<string, number>()
  const parentOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0))
  const changed = (path: string): void => { const parent = parentOf(path); if (directories.has(parent)) directories.set(parent, Date.now()) }
  /** The broker names a file by its canonical path, so two spellings of one path are one file here too. */
  const canonical = (path: string): string => path.split('/').reduce<string[]>((kept, part) => {
    if (part === '..') kept.pop()
    else if (part !== '' && part !== '.') kept.push(part)
    return kept
  }, []).join('/')
  const calls: string[] = []
  const self = { hook: (_call: string) => {}, takes: (length: number) => length, bytesWritten: 0 }
  const record = (call: string): void => { calls.push(call); self.hook(call) }

  const handleFor = (file: MemoryFile): SyncFileHandleWire => ({
    read: ({ position, length }) => {
      record('read')
      return file.bytes.slice(Math.min(position, file.length), Math.min(position + length, file.length))
    },
    write: ({ position, data }) => {
      record('write')
      const taken = self.takes(data.length)
      self.bytesWritten += taken
      const end = position + taken
      if (end > file.bytes.length) {
        const grown = new Uint8Array(Math.max(end, file.bytes.length * 2))
        grown.set(file.bytes.subarray(0, file.length))
        file.bytes = grown
      }
      if (position > file.length) file.bytes.fill(0, file.length, position)
      file.bytes.set(data.subarray(0, taken), position)
      file.length = Math.max(file.length, end)
      file.mtimeMs = Date.now()
      return taken
    },
    stat: () => { record('stat'); return { size: file.length, isFile: true, isDirectory: false, mtimeMs: 0 } },
    truncate: (length) => {
      record('truncate')
      if (length > file.bytes.length) {
        const grown = new Uint8Array(length)
        grown.set(file.bytes.subarray(0, file.length))
        file.bytes = grown
      } else file.bytes.fill(0, length, file.length)
      file.length = length
    },
    sync: () => { record('sync') },
    close: () => { record('close') }
  })

  const fs = {
    /** The shim lists the folder of its symbolic links' entry files at the first path call (fs/links.ts): there is none here, and the listing is not a call the database made, so it is not recorded. */
    readdir: (given: string) => {
      const path = canonical(given)
      if (!directories.has(path)) throw orivonError('notFound', 'ENOENT')
      record(`readdir:${path}`)
      return [...new Set([...directories.keys(), ...files.keys()].filter((key) => parentOf(key) === path).map((key) => key.slice(path.length + 1)))]
    },
    stat: (given: string) => {
      record(`stat:${given}`)
      const path = canonical(given)
      const file = files.get(path)
      if (file === undefined && (directories.has(path) || [...files.keys()].some((key) => key.startsWith(`${path}/`)))) return { size: 0, isFile: false, isDirectory: true, mtimeMs: directories.get(path) ?? 0 }
      if (file === undefined) throw orivonError('notFound', 'ENOENT')
      return { size: file.length, isFile: true, isDirectory: false, mtimeMs: file.mtimeMs ?? 0 }
    },
    mkdir: (given: string, opts?: { recursive?: boolean }) => {
      record(`mkdir:${given}`)
      const path = canonical(given)
      if ((directories.has(path) || files.has(path)) && opts?.recursive !== true) throw orivonError('exists', 'EEXIST')
      const parent = parentOf(path)
      if (opts?.recursive !== true && parent !== '' && !directories.has(parent) && ![...files.keys()].some((key) => key.startsWith(`${parent}/`))) throw orivonError('notFound', 'ENOENT')
      directories.set(path, Date.now())
      changed(path)
    },
    writeFile: (given: string, data: Uint8Array) => {
      record(`writeFile:${given}`)
      const path = canonical(given)
      // The folders above it are made too, as the browser does.
      for (let parent = parentOf(path); parent !== '' && !directories.has(parent); parent = parentOf(parent)) directories.set(parent, Date.now())
      if (!files.has(path)) changed(path)
      files.set(path, { bytes: data.slice(), length: data.length, mtimeMs: Date.now() })
    },
    rename: (from: string, to: string) => {
      record(`rename:${from}:${to}`)
      const source = canonical(from)
      const target = canonical(to)
      const file = files.get(source)
      if (file !== undefined) {
        files.delete(source)
        files.set(target, file)
        return
      }
      if (!directories.has(source)) throw orivonError('notFound', 'ENOENT')
      if ([...directories.keys(), ...files.keys()].some((key) => key.startsWith(`${target}/`))) throw orivonError('exists', 'ENOTEMPTY')
      for (const map of [directories, files] as Array<Map<string, unknown>>) {
        for (const [key, value] of [...map]) {
          if (key !== source && !key.startsWith(`${source}/`)) continue
          map.delete(key)
          map.set(target + key.slice(source.length), value)
        }
      }
    },
    rm: (given: string, opts?: { recursive?: boolean }) => {
      record(`rm:${given}`)
      const path = canonical(given)
      if (opts?.recursive === true && directories.has(path)) {
        for (const map of [directories, files]) for (const key of [...map.keys()]) if (key === path || key.startsWith(`${path}/`)) map.delete(key)
      } else if (!files.delete(path)) throw orivonError('notFound', 'ENOENT')
      changed(path)
    },
    open: (given: string, flags: string) => {
      record(`open:${given}:${flags}`)
      const path = canonical(given)
      let file = files.get(path)
      if (flags === 'wx+') {
        if (file !== undefined) throw orivonError('exists', 'EEXIST')
        file = { bytes: new Uint8Array(0), length: 0 }
        files.set(path, file)
      } else if (file === undefined) throw orivonError('notFound', 'ENOENT')
      return handleFor(file)
    }
  } as unknown as SyncOrivonFs

  const clone = (source: Map<string, MemoryFile>): Map<string, MemoryFile> =>
    new Map([...source].map(([path, file]) => [path, { bytes: file.bytes.slice(), length: file.length }]))

  return {
    files,
    calls,
    orivonFs: fs,
    get bytesWritten () { return self.bytesWritten },
    set bytesWritten (value) { self.bytesWritten = value },
    get hook () { return self.hook },
    set hook (value) { self.hook = value },
    get takes () { return self.takes },
    set takes (value) { self.takes = value },
    install () { (globalThis as { orivon?: unknown }).orivon = { [SYNCHRONOUS]: { fs } } as unknown as Orivon },
    uninstall () { delete (globalThis as { orivon?: unknown }).orivon },
    contents: (path) => { const file = files.get(path); return file === undefined ? undefined : file.bytes.slice(0, file.length) },
    // What a crash leaves, once the dead thread's lock has been cleared (lock-threads.test.ts): no lock folder.
    snapshot: () => clone(new Map([...files].filter(([path]) => !path.includes('.lock/')))),
    restore (snapshot) { files.clear(); for (const [path, file] of clone(snapshot)) files.set(path, file) }
  }
}
