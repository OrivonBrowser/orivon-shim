// A file call that fails at the broker reads as Node's own error: `ENOENT: no such file or directory, open 'x'`, with
// `code`, `errno`, `syscall`, `path` and, for a call of two paths, `dest`. The broker writes a message of its own on
// purpose (the confined path must never reach a page), and the path the shim puts back is the app's own argument, as
// the app wrote it. Every expectation below was measured on Node 24.11 first, for the callback, promise and sync form
// of each call. Fields Node has none of stay: `orivonCode` keeps the broker's code.

import { getSystemErrorMap } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { SYNCHRONOUS } from '../../worker/sync-channel.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'
import { HOST_IS_LINUX, linuxErrno } from '../../tests/support/linux-errno.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** What the broker throws: its own message, which names no path, and the errno it caught as `platformCode`. */
function brokerError (code: string, platformCode?: string): Error {
  return Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })
}

const ASYNC_MEMBERS = ['readFile', 'writeFile', 'open', 'stat', 'readdir', 'mkdir', 'rm', 'rename'] as const
const SYNC_MEMBERS = ['readFile', 'writeFile', 'open', 'stat', 'readdir', 'mkdir', 'rm', 'rename'] as const

/** An orivon whose every file call, async, page-synchronous and Worker-synchronous, fails with `failure`; what each was asked. */
function installFailingOrivon (failure: () => Error): { asked: string[] } {
  const asked: string[] = []
  const fail = (member: string) => (...args: unknown[]): never => { asked.push(`${member} ${args.filter((arg) => typeof arg === 'string').join(' ')}`); throw failure() }
  const asyncFs: Record<string, unknown> = {}
  for (const member of ASYNC_MEMBERS) asyncFs[member] = async (...args: unknown[]) => fail(member)(...args)
  asyncFs.readFileSync = fail('readFileSync')
  const syncFs: Record<string, unknown> = {}
  for (const member of SYNC_MEMBERS) syncFs[member] = fail(member)
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: asyncFs, [SYNCHRONOUS]: { fs: syncFs } } as unknown as Orivon)
  return { asked }
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

type Fs = typeof import('../fs.js')

async function loadFs (): Promise<Fs> {
  return await import('../fs.js')
}

/** What a call failed with, by its callback, its promise or its throw. */
async function failureOf (run: (done: (error: unknown) => void) => unknown): Promise<unknown> {
  return await new Promise((resolve) => {
    try {
      const result = run(resolve)
      if (result instanceof Promise) result.then(() => { resolve(undefined) }, resolve)
    } catch (error) {
      resolve(error)
    }
  })
}

interface Call {
  readonly name: string
  readonly syscall: string
  readonly args: readonly unknown[]
  readonly callback: (fs: Fs, done: (error: unknown) => void) => void
  readonly promise: (fs: Fs) => Promise<unknown>
  readonly sync: (fs: Fs) => unknown
}

const callbackOf = (done: (error: unknown) => void) => (error: unknown) => { done(error) }
const P = 'missing.txt'
const Q = 'other.txt'

/** The eight calls, with the syscall Node names for a missing path (measured). */
const CALLS: readonly Call[] = [
  { name: 'readFile', syscall: 'open', args: [P], callback: (fs, done) => { fs.readFile(P, callbackOf(done)) }, promise: async (fs) => await fs.promises.readFile(P), sync: (fs) => fs.readFileSync(P) },
  { name: 'open', syscall: 'open', args: [P], callback: (fs, done) => { fs.open(P, callbackOf(done)) }, promise: async (fs) => await fs.promises.open(P), sync: (fs) => fs.openSync(P) },
  { name: 'stat', syscall: 'stat', args: [P], callback: (fs, done) => { fs.stat(P, callbackOf(done)) }, promise: async (fs) => await fs.promises.stat(P), sync: (fs) => fs.statSync(P) },
  { name: 'readdir', syscall: 'scandir', args: [P], callback: (fs, done) => { fs.readdir(P, callbackOf(done)) }, promise: async (fs) => await fs.promises.readdir(P), sync: (fs) => fs.readdirSync(P) },
  { name: 'unlink', syscall: 'unlink', args: [P], callback: (fs, done) => { fs.unlink(P, callbackOf(done)) }, promise: async (fs) => { await fs.promises.unlink(P) }, sync: (fs) => { fs.unlinkSync(P) } },
  { name: 'rename', syscall: 'rename', args: [P, Q], callback: (fs, done) => { fs.rename(P, Q, callbackOf(done)) }, promise: async (fs) => { await fs.promises.rename(P, Q) }, sync: (fs) => { fs.renameSync(P, Q) } },
  { name: 'mkdir', syscall: 'mkdir', args: [P], callback: (fs, done) => { fs.mkdir(P, callbackOf(done)) }, promise: async (fs) => { await fs.promises.mkdir(P) }, sync: (fs) => { fs.mkdirSync(P) } },
  { name: 'access', syscall: 'access', args: [P], callback: (fs, done) => { fs.access(P, callbackOf(done)) }, promise: async (fs) => { await fs.promises.access(P) }, sync: (fs) => { fs.accessSync(P) } }
]

/** Node's error for `call` on a missing path, field by field (measured). */
function nodeMissing (call: Call): Record<string, unknown> {
  const [path, dest] = call.args as [string, string | undefined]
  const where = dest === undefined ? `${call.syscall} '${path}'` : `${call.syscall} '${path}' -> '${dest}'`
  return { name: 'Error', message: `ENOENT: no such file or directory, ${where}`, code: 'ENOENT', errno: -2, syscall: call.syscall, path, dest, orivonCode: 'notFound' }
}

function fieldsOf (error: unknown): Record<string, unknown> {
  const failure = error as Record<string, unknown>
  return { name: failure.name, message: failure.message, code: failure.code, errno: failure.errno, syscall: failure.syscall, path: failure.path, dest: failure.dest, orivonCode: failure.orivonCode }
}

describe('a missing path, as Node reports it', () => {
  for (const call of CALLS) {
    for (const form of ['callback', 'promise', 'sync'] as const) {
      it(`${call.name}, ${form} form`, async () => {
        installFailingOrivon(() => brokerError('notFound', 'ENOENT'))
        const fs = await loadFs()
        const error = await failureOf((done) => form === 'callback' ? call.callback(fs, done) : form === 'promise' ? call.promise(fs) : call.sync(fs))
        expect(error).toBeInstanceOf(Error)
        expect(fieldsOf(error)).toEqual(nodeMissing(call))
      })
    }
  }
})

describe('the path in the error is the app\'s own argument', () => {
  it('an absolute path under the app\'s root, a ./ path, a Buffer and a file URL, as Node quotes each', async () => {
    const { asked } = installFailingOrivon(() => brokerError('notFound', 'ENOENT'))
    const fs = await loadFs()
    const cases: Array<[unknown, string]> = [
      ['/orivon/app/data/missing.txt', '/orivon/app/data/missing.txt'],
      ['./missing.txt', './missing.txt'],
      [new TextEncoder().encode('missing.txt'), 'missing.txt'],
      [new URL('file:///orivon/app/data/missing.txt'), '/orivon/app/data/missing.txt']
    ]
    for (const [path, quoted] of cases) {
      const error = await failureOf(async () => await fs.promises.readFile(path as string))
      expect(fieldsOf(error)).toMatchObject({ message: `ENOENT: no such file or directory, open '${quoted}'`, path: quoted })
    }
    // The broker was asked for the confined path, which no error names.
    expect(asked).toContain('readFile data/missing.txt')
  })

  it('rmdir of a file named by a URL names the URL\'s path, not the confined one', async () => {
    const fs = await (async () => {
      ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
        fs: { stat: async () => ({ size: 1, isFile: true, isDirectory: false, mtimeMs: 0 }) }
      } as unknown as Orivon)
      return await loadFs()
    })()
    const error = await failureOf(async () => { await fs.promises.rmdir(new URL('file:///orivon/app/data/file.txt') as unknown as string) })
    expect(fieldsOf(error)).toMatchObject({ code: 'ENOTDIR', message: "ENOTDIR: not a directory, rmdir '/orivon/app/data/file.txt'", path: '/orivon/app/data/file.txt' })
  })
})

describe('every code the broker answers with an errno Node has a sentence for', () => {
  const cases: Array<[string, string, (fs: Fs) => Promise<unknown>, string, number]> = [
    ['exists', 'EEXIST', async (fs) => { await fs.promises.mkdir('dir') }, "EEXIST: file already exists, mkdir 'dir'", -17],
    ['internal', 'ENOTDIR', async (fs) => await fs.promises.readdir('file.txt'), "ENOTDIR: not a directory, scandir 'file.txt'", -20],
    ['internal', 'EISDIR', async (fs) => { await fs.promises.unlink('dir') }, "EISDIR: illegal operation on a directory, unlink 'dir'", -21],
    ['internal', 'ENOTEMPTY', async (fs) => { await fs.promises.rename('d2', 'd3') }, "ENOTEMPTY: directory not empty, rename 'd2' -> 'd3'", -39],
    ['limit', 'ENOSPC', async (fs) => { await fs.promises.writeFile('big.bin', 'x') }, "ENOSPC: no space left on device, open 'big.bin'", -28],
    ['limit', 'EMFILE', async (fs) => await fs.promises.open('a.txt'), "EMFILE: too many open files, open 'a.txt'", -24]
  ]
  for (const [code, platformCode, run, message, errno] of cases) {
    // A `limit` is asked again for about four seconds first, as a busy limiter is (limit-retry.ts).
    it(`${platformCode} (${code})`, { timeout: 20_000 }, async () => {
      installFailingOrivon(() => brokerError(code, platformCode))
      const fs = await loadFs()
      const error = await failureOf(async () => await run(fs))
      expect(error).toBeInstanceOf(Error)
      expect(fieldsOf(error)).toMatchObject({ name: 'Error', message, code: platformCode, errno, orivonCode: code })
    })
  }

  it('a code Node has no sentence for keeps the broker\'s words, with the call and the app\'s path beside them', async () => {
    installFailingOrivon(() => brokerError('denied'))
    const fs = await loadFs()
    const error = await failureOf(async () => await fs.promises.readFile('secret.txt'))
    expect(error).toBeInstanceOf(Error)
    expect(fieldsOf(error)).toMatchObject({ code: 'denied', orivonCode: 'denied', syscall: 'open', path: 'secret.txt' })
    expect((error as Error).message).toContain('the filesystem operation failed')
  })
})

describe('the sentences', () => {
  it('are Node\'s own, with its errno, for every code the shim words', async () => {
    const { NODE_FS_ERRORS } = await import('../errors.js')
    const nodeMap = getSystemErrorMap()
    for (const [code, { errno, description }] of Object.entries(NODE_FS_ERRORS)) {
      expect(linuxErrno(code), code).toBe(errno)
      // libuv's table is keyed by the host's numbers, which are Linux's only on Linux; its sentences are the same everywhere.
      const entry = HOST_IS_LINUX ? nodeMap.get(errno) : [...nodeMap.values()].find(([name]) => name === code)
      expect(entry, code).toEqual([code, description])
    }
  })
})
