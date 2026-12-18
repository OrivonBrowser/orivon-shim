// What an app's callback of a callback-style `fs` call throws when the file's answer arrives: Node's uncaught
// exception (`process.on('uncaughtException')`), called once, and never an unhandled rejection of the promise the
// answer came on (../../uncaught.ts). Node 24 calls the callback of an `fs` request from its event loop, so a throw
// there reaches `uncaughtException` with the callback run once; an `fs` call that fails calls the same callback with
// the error, and a throw there is the same.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { FileStat } from '../../../contracts/handles.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Callback = (error: Error | null, ...rest: readonly unknown[]) => void

const FILE: FileStat = { size: 1, isFile: true, isDirectory: false, mtimeMs: 0 }
const DIRECTORY: FileStat = { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }

function notFound (): Error {
  return Object.assign(new Error('no such file'), { code: 'notFound' })
}

/** An app folder holding the files `x`, `a` and the directory `d`; any other path is missing. */
function installFakeOrivon (): void {
  const files = new Map<string, Uint8Array>([['x', new Uint8Array([1])], ['a', new Uint8Array([1])]])
  const directories = new Set(['d'])
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    fs: {
      readFile: async (path: string) => files.get(path) ?? await Promise.reject(notFound()),
      writeFile: async (path: string, data: Uint8Array) => { files.set(path, data) },
      mkdir: async (path: string) => { directories.add(path) },
      readdir: async () => [],
      stat: async (path: string) => files.has(path) ? FILE : directories.has(path) ? DIRECTORY : await Promise.reject(notFound()),
      rm: async (path: string) => { files.delete(path); directories.delete(path) },
      rename: async (from: string, to: string) => { files.set(to, files.get(from) ?? new Uint8Array(0)); files.delete(from) },
      open: async (path: string) => createFakeFileHandle(files.get(path) ?? new Uint8Array(0)).handle
    }
  } as unknown as Orivon)
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** Runs `call` with a callback that throws, and holds it to Node's: called once, and its throw is the uncaught exception. */
async function throwingCallback (call: (callback: Callback) => void): Promise<void> {
  let calls = 0
  const capture = await capturing(() => { call(() => { calls++; throw new Error('callback threw') }) })
  expect(calls).toBe(1)
  expectUncaught(capture, ['callback threw'])
}

const answered: Array<[string, (fs: Fs, callback: Callback) => void]> = [
  ['readFile', (fs, callback) => { fs.readFile('x', callback) }],
  ['writeFile', (fs, callback) => { fs.writeFile('x', 'data', callback) }],
  ['appendFile', (fs, callback) => { fs.appendFile('x', 'data', callback) }],
  ['mkdir', (fs, callback) => { fs.mkdir('made', callback) }],
  ['readdir', (fs, callback) => { fs.readdir('d', callback) }],
  ['stat', (fs, callback) => { fs.stat('x', callback) }],
  ['lstat', (fs, callback) => { fs.lstat('x', callback) }],
  ['rm', (fs, callback) => { fs.rm('x', callback) }],
  ['rename', (fs, callback) => { fs.rename('a', 'b', callback) }],
  ['unlink', (fs, callback) => { fs.unlink('x', callback) }],
  ['rmdir', (fs, callback) => { fs.rmdir('d', callback) }],
  ['realpath', (fs, callback) => { fs.realpath('x', callback) }],
  ['realpath.native', (fs, callback) => { fs.realpath.native('x', callback) }],
  ['access', (fs, callback) => { fs.access('x', callback) }],
  ['copyFile', (fs, callback) => { fs.copyFile('a', 'b', callback) }],
  ['cp', (fs, callback) => { fs.cp('a', 'b', callback) }],
  ['mkdtemp', (fs, callback) => { fs.mkdtemp('d/tmp-', callback) }],
  ['chmod', (fs, callback) => { fs.chmod('x', 0o644, callback) }],
  ['lchmod', (fs, callback) => { fs.lchmod('x', 0o644, callback) }],
  ['open', (fs, callback) => { fs.open('x', 'r', callback) }]
]

describe('the callback of an fs call that succeeded, when it throws', () => {
  for (const [name, call] of answered) {
    it(`${name} is the process's uncaught exception, called once`, async () => {
      installFakeOrivon()
      const fs = await import('../fs.js')
      await throwingCallback((callback) => { call(fs, callback) })
    })
  }
})

const failing: Array<[string, (fs: Fs, callback: Callback) => void]> = [
  ['readFile', (fs, callback) => { fs.readFile('missing', callback) }],
  ['stat', (fs, callback) => { fs.stat('missing', callback) }],
  ['access', (fs, callback) => { fs.access('missing', callback) }],
  ['copyFile', (fs, callback) => { fs.copyFile('missing', 'b', callback) }],
  ['readlink', (fs, callback) => { fs.readlink('x', callback) }],
  ['open', (fs, callback) => { fs.open('missing', 'r', callback) }]
]

describe('the callback of an fs call that failed, when it throws', () => {
  for (const [name, call] of failing) {
    it(`${name} is the process's uncaught exception, called once`, async () => {
      installFakeOrivon()
      const fs = await import('../fs.js')
      await throwingCallback((callback) => { call(fs, callback) })
    })
  }
})

describe('the callback of a call on an open file, when it throws', () => {
  const onFile: Array<[string, (fs: Fs, fd: number, callback: Callback) => void]> = [
    ['read', (fs, fd, callback) => { fs.read(fd, new Uint8Array(1), 0, 1, 0, callback) }],
    ['write', (fs, fd, callback) => { fs.write(fd, new Uint8Array([2]), 0, 1, 0, callback) }],
    ['fstat', (fs, fd, callback) => { fs.fstat(fd, callback) }],
    ['ftruncate', (fs, fd, callback) => { fs.ftruncate(fd, 0, callback) }],
    ['fsync', (fs, fd, callback) => { fs.fsync(fd, callback) }],
    ['close', (fs, fd, callback) => { fs.close(fd, callback) }]
  ]
  for (const [name, call] of onFile) {
    it(`${name} is the process's uncaught exception, called once`, async () => {
      installFakeOrivon()
      const fs = await import('../fs.js')
      const fd = await new Promise<number>((resolve, reject) => { fs.open('x', 'r+', (error, opened) => { if (error === null) resolve(opened as number); else reject(error) }) })
      await throwingCallback((callback) => { call(fs, fd, callback) })
    })
  }
})
