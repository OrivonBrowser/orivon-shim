// A Worker's synchronous twin straight over a real folder: every call is answered in the thread that makes it, so
// this thread goes on while another spins.

import { closeSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { removeSync } from '../../../tests/support/remove-sync.js'
import { SYNCHRONOUS } from '../../../worker/sync-channel.js'

export function installDiskSyncFs (root: string): void {
  const at = (path: string): string => join(root, path)
  const call = <T>(run: () => T): T => {
    try {
      return run()
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException
      throw Object.assign(new Error(message), { name: 'OrivonError', code: code === 'ENOENT' ? 'notFound' : code === 'EEXIST' ? 'exists' : 'invalid', platformCode: code })
    }
  }
  const shape = (s: { size: number, mtimeMs: number, isFile (): boolean, isDirectory (): boolean }): object => ({ size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs })
  const fs = {
    stat: (path: string) => call(() => shape(statSync(at(path)))),
    readFile: (path: string) => call(() => new Uint8Array(readFileSync(at(path)))),
    writeFile: (path: string, data: Uint8Array) => call(() => { writeFileSync(at(path), data) }),
    mkdir: (path: string, opts?: { recursive?: boolean }) => call(() => { mkdirSync(at(path), opts) }),
    readdir: (path: string) => call(() => readdirSync(at(path))),
    rm: (path: string, opts?: { recursive?: boolean }) => call(() => { removeSync(at(path), opts?.recursive) }),
    rename: (from: string, to: string) => call(() => { renameSync(at(from), at(to)) }),
    open: (path: string, flags: string) => call(() => {
      const fd = openSync(at(path), flags)
      return {
        read: ({ position, length }: { position: number, length: number }) => call(() => { const b = new Uint8Array(length); return b.subarray(0, readSync(fd, b, 0, length, position)) }),
        write: ({ position, data }: { position: number, data: Uint8Array }) => call(() => writeSync(fd, data, 0, data.length, position)),
        stat: () => call(() => shape(fstatSync(fd))),
        truncate: (length: number) => call(() => { ftruncateSync(fd, length) }),
        sync: () => call(() => { fsyncSync(fd) }),
        close: () => call(() => { closeSync(fd) })
      }
    })
  }
  const holder = globalThis as unknown as { orivon?: Record<string | symbol, unknown> }
  holder.orivon = { ...holder.orivon, [SYNCHRONOUS]: { fs } }
}
