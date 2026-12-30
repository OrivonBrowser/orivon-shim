// A page for the synchronous helper's tests: the page's seven synchronous calls over a real folder with the browser's
// 2 MiB cap, and the helper's own file run in a second thread over that folder, so it goes on while this one spins.

import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { removeSync } from '../../../tests/support/remove-sync.js'
import type { FromWorker, ToWorker, WorkerLike } from '../../../worker/protocol.js'
import { SYNCHRONOUS } from '../../../worker/sync-channel.js'

export const CAP = 2 * 1024 * 1024
/** The walk the browser stops at, in this page: a tree of more entries than this is not removed in one call. */
export const WALK = 8

const HELPER = new URL('../../sync-agent-worker.js', import.meta.url)

/** The helper's `orivon.fs`, over `root`, and the `process` messages of a forked child, in a Node thread. */
const THREAD = `
const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs/promises')
const { join } = require('node:path')
const at = (path) => join(workerData.root, path)
const mapped = async (run) => {
  try { return await run() } catch (error) {
    if (error.code === 'ENOENT') throw Object.assign(new Error('missing'), { code: 'notFound', platformCode: 'ENOENT' })
    throw Object.assign(new Error(error.message), { code: 'invalid', platformCode: error.code })
  }
}
globalThis.orivon = { fs: {
  // As the browser's: the folders above are made.
  writeFile: (path, data) => mapped(async () => { await fs.mkdir(join(at(path), '..'), { recursive: true }); await fs.writeFile(at(path), data) }),
  mkdir: (path, opts) => mapped(() => fs.mkdir(at(path), opts)),
  readdir: (path) => mapped(() => fs.readdir(at(path))),
  rm: (path, opts) => mapped(() => fs.rm(at(path), opts)),
  open: (path, flags) => mapped(async () => {
    const handle = await fs.open(at(path), flags)
    return {
      read: async ({ position, length }) => { const b = new Uint8Array(length); const { bytesRead } = await handle.read(b, 0, length, position); return b.subarray(0, bytesRead) },
      write: async ({ position, data }) => {
        if (workerData.full !== undefined && path.endsWith(workerData.full)) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
        const dies = workerData.dies
        if (dies !== undefined && path.endsWith(dies)) {
          // The process is killed part way through a write: half of it is in, and nothing is answered.
          await handle.write(data, 0, data.length >> 1, position)
          process.exit(1)
        }
        return (await handle.write(data, 0, data.length, position)).bytesWritten
      },
      truncate: (length) => handle.truncate(length),
      sync: () => handle.sync(),
      stat: async () => { const s = await handle.stat(); return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs } },
      close: () => handle.close()
    }
  })
} }
const heard = []
process.on = (name, listener) => { if (name === 'message') parentPort.on('message', (m) => { if (m.post === undefined) listener(m) }); return process }
process.send = (message) => { parentPort.postMessage(message) }
// A write the page posts to the browser itself.
parentPort.on('message', (m) => { if (m.post !== undefined) globalThis.orivon.fs.writeFile(m.post, m.data).catch(() => {}) })
new Function(workerData.helper)()
`

export interface Page {
  /** What the page's `startSyncAgent` is given: the helper's thread, behind a child's message channel. */
  readonly create: (url: string) => WorkerLike
  /** The calls the synchronous twin met, by name. */
  readonly calls: string[]
  /** The calls of it that failed otherwise than for want of a file: name, path and errno. */
  readonly failures: string[]
  /** Asked before each synchronous call, by its name and path: an errno is answered, and nothing is done. */
  refuses: ((name: string, path: string) => string | undefined) | undefined
  /** Ends the helper's thread, as its process dying does, and tells the page as the child host would. */
  kill (): Promise<void>
  close (): Promise<void>
}

export function openPage (root: string, options: { readonly dies?: string, readonly full?: string, readonly refusesRoot?: boolean } = {}): Page {
  const thread = new Worker(THREAD, { eval: true, workerData: { root, helper: readFileSync(HELPER, 'utf8'), dies: options.dies, full: options.full } })
  let heard: WorkerLike | undefined
  const calls: string[] = []
  const failures: string[] = []
  const at = (path: string): string => join(root, path)
  const mapped = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException
      throw fail(code === 'ENOENT' ? 'notFound' : 'invalid', message, code)
    }
  }
  const fail = (code: string, message: string, platformCode?: string): Error => Object.assign(new Error(message), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })
  const call = <T>(name: string, path: string, run: () => T): T => {
    calls.push(name)
    const refused = page.refuses?.(name, path)
    if (refused !== undefined) throw refused === 'EPERM' ? fail('denied', 'the filesystem operation failed') : fail('internal', 'the filesystem operation failed', refused)
    try {
      return run()
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException
      if (code === 'ENOENT') throw fail('notFound', 'missing', 'ENOENT')
      failures.push(`${name} ${path} ${String(code)}`)
      if (code?.startsWith('E') === true) throw fail('invalid', message, code)
      throw error
    }
  }
  const entries = (path: string): number => statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + entries(join(path, name)), 1) : 1
  const readFile = (path: string): Uint8Array => call('readFile', path, () => {
    if (statSync(at(path)).size > CAP) throw fail('limit', 'the file exceeds the synchronous read size cap')
    return new Uint8Array(readFileSync(at(path)))
  })
  const twin = {
    stat: (path: string) => call('stat', path, () => {
      // A browser that does not answer a stat of the app's root folder itself.
      if (options.refusesRoot === true && resolve(root, path) === root) throw fail('denied', 'the path is outside this app\'s files directory')
      const s = statSync(at(path)); return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs }
    }),
    readFile,
    writeFile: (path: string, data: Uint8Array) => call('writeFile', path, () => {
      if (data.length > CAP) throw fail('limit', 'the data exceeds the synchronous write size cap')
      // As the browser's whole-file write does, the folders above the file are made.
      mkdirSync(dirname(at(path)), { recursive: true })
      writeFileSync(at(path), data)
    }),
    mkdir: (path: string, opts?: { recursive?: boolean }) => call('mkdir', path, () => { mkdirSync(at(path), opts) }),
    readdir: (path: string) => call('readdir', path, () => readdirSync(at(path))),
    rm: (path: string, opts?: { recursive?: boolean }) => call('rm', path, () => {
      if (opts?.recursive === true && entries(at(path)) > WALK) throw fail('limit', 'too large for a synchronous call')
      removeSync(at(path), opts?.recursive)
    }),
    rename: (from: string, to: string) => call('rename', from, () => { renameSync(at(from), at(to)) })
  }
  const holder = globalThis as unknown as Record<string, unknown>
  holder['orivon'] = {
    [SYNCHRONOUS]: { fs: twin },
    fs: {
      readFileSync: readFile,
      // The callback family's side, over the same folder and past every cap, as the page's asynchronous calls are.
      stat: async (path: string) => { const s = await mapped(async () => await stat(at(path))); return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs } },
      readdir: async (path: string) => await mapped(async () => await readdir(at(path))),
      open: async (path: string, flags: string) => {
        const handle = await mapped(async () => await open(at(path), flags))
        return {
          read: async ({ position, length }: { position: number, length: number }) => { const b = new Uint8Array(length); const { bytesRead } = await handle.read(b, 0, length, position); return b.subarray(0, bytesRead) },
          write: async ({ position, data }: { position: number, data: Uint8Array }) => (await handle.write(data, 0, data.length, position)).bytesWritten,
          stat: async () => { const s = await handle.stat(); return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs } },
          truncate: async (length: number) => { await handle.truncate(length) },
          sync: async () => { await handle.sync() },
          close: async () => { await handle.close() }
        }
      },
      writeFile: async (path: string, data: Uint8Array) => { thread.postMessage({ post: path, data }) }
    }
  }
  const create = (): WorkerLike => {
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: (message: ToWorker) => { if (message.type === 'ipc') thread.postMessage(message.message) },
      terminate: () => {}
    }
    heard = worker
    thread.on('message', (message) => { worker.onmessage?.({ data: { type: 'ipc', message } } as MessageEvent<FromWorker>) })
    return worker
  }
  const page: Page = {
    create,
    calls,
    failures,
    refuses: undefined,
    kill: async () => {
      await thread.terminate()
      heard?.onmessage?.({ data: { type: 'exit', code: 1 } } as unknown as MessageEvent<FromWorker>)
    },
    close: async () => {
      delete holder['orivon']
      await thread.terminate()
    }
  }
  return page
}
