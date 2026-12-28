// Picked handles over a real folder, so what a pick holds and writes is judged against what Node reads of the same files.

import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync, promises } from 'node:fs'
import { join, sep } from 'node:path'
import type { DirectoryHandle, FileHandle } from '../../../contracts/handles.js'

export const stat = (at: string) => {
  const stats = statSync(at)
  return { size: stats.size, isFile: stats.isFile(), isDirectory: stats.isDirectory(), mtimeMs: stats.mtimeMs }
}

/** Every path under `root`, sorted, with `/` between its names on every system, as the shim writes them. */
export const tree = (root: string): string[] =>
  (readdirSync(root, { recursive: true }) as string[]).map((name) => name.replaceAll(sep, '/')).sort()

export function fileHandle (at: string): FileHandle {
  return {
    id: at,
    closed: new Promise<void>(() => {}),
    close: async () => {},
    stat: async () => stat(at),
    read: async ({ position, length }: { position: number, length: number }) => {
      const file = openSync(at, 'r')
      try {
        const buffer = new Uint8Array(length)
        return buffer.subarray(0, readSync(file, buffer, 0, length, position))
      } finally { closeSync(file) }
    },
    write: async ({ position, data }: { position: number, data: Uint8Array }) => {
      const before = readFileSync(at)
      const out = new Uint8Array(Math.max(before.length, position + data.length))
      out.set(before)
      out.set(data, position)
      writeFileSync(at, out)
      return data.length
    },
    truncate: async (length: number) => { await promises.truncate(at, length) },
    sync: async () => {}
  } as unknown as FileHandle
}

export function directoryHandle (root: string): DirectoryHandle {
  const of = (path = ''): string => join(root, path)
  return {
    id: root,
    closed: new Promise<void>(() => {}),
    close: async () => {},
    readdir: async (path?: string) => readdirSync(of(path)),
    stat: async (path?: string) => stat(of(path)),
    readFile: async (path: string) => new Uint8Array(await promises.readFile(of(path))),
    writeFile: async (path: string, data: Uint8Array) => { await promises.writeFile(of(path), data) },
    mkdir: async (path: string, opts?: { recursive?: boolean }) => { await promises.mkdir(of(path), opts) },
    rm: async (path: string, opts?: { recursive?: boolean }) => { await promises.rm(of(path), opts) },
    rmdir: async (path: string) => { await promises.rmdir(of(path)) },
    rename: async (from: string, to: string) => { await promises.rename(of(from), of(to)) },
    open: async (path: string, flags: string) => {
      const handle = await promises.open(of(path), flags)
      await handle.close()
      return fileHandle(of(path))
    }
  } as unknown as DirectoryHandle
}
