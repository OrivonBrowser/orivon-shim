// A page that runs synchronous children: the page's synchronous calls over a real folder, the helper's own file in a
// second thread over the same folder, and the module it loads to run a child, built from this checkout.

import esbuild from 'esbuild'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { removeSync } from '../../../tests/support/remove-sync.js'
import { shimEsbuildPlugin } from '../../../tests/support/shim-esbuild-plugin.js'
import type { FromWorker, ToWorker, WorkerLike } from '../../../worker/protocol.js'
import { SYNCHRONOUS } from '../../../worker/sync-channel.js'

const HELPER = new URL('../../../fs/sync-agent-worker.js', import.meta.url)
const RUN = fileURLToPath(new URL('../../sync-run.ts', import.meta.url))
const THREAD = fileURLToPath(new URL('./sync-run-thread.ts', import.meta.url))

export interface RunPage {
  /** The folder `orivon.fs` is over, the program's `/orivon/app`. */
  readonly root: string
  readonly create: (url: string) => WorkerLike
  /** Where the helper loads the module that runs a child. */
  readonly modules: readonly string[]
  close (): Promise<void>
}

export async function openRunPage (): Promise<RunPage> {
  const built = mkdtempSync(join(tmpdir(), 'orivon-shim-run-'))
  await esbuild.build({ entryPoints: [RUN], outfile: join(built, 'run.mjs'), bundle: true, format: 'esm', platform: 'browser', plugins: [shimEsbuildPlugin()], logLevel: 'silent' })
  await esbuild.build({ entryPoints: [THREAD], outfile: join(built, 'thread.cjs'), bundle: true, format: 'cjs', platform: 'node', logLevel: 'silent' })
  const thread = new Worker(join(built, 'thread.cjs'), { workerData: { helper: readFileSync(HELPER, 'utf8') } })
  const root = await new Promise<string>((resolve, reject) => {
    thread.once('error', reject)
    thread.once('message', (message: { root: string }) => { resolve(message.root) })
  })
  const at = (path: string): string => join(root, path)
  const call = <T>(run: () => T): T => {
    try {
      return run()
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException
      throw Object.assign(new Error(message), { name: 'OrivonError', code: code === 'ENOENT' ? 'notFound' : 'invalid', platformCode: code })
    }
  }
  const twin = {
    stat: (path: string) => call(() => { const s = statSync(at(path)); return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs } }),
    readFile: (path: string) => call(() => new Uint8Array(readFileSync(at(path)))),
    writeFile: (path: string, data: Uint8Array) => call(() => { writeFileSync(at(path), data) }),
    mkdir: (path: string, options?: { recursive?: boolean }) => call(() => { mkdirSync(at(path), options) }),
    readdir: (path: string) => call(() => readdirSync(at(path))),
    rm: (path: string, options?: { recursive?: boolean }) => call(() => { removeSync(at(path), options?.recursive) }),
    rename: (from: string, to: string) => call(() => { renameSync(at(from), at(to)) })
  }
  const holder = globalThis as unknown as Record<string, unknown>
  holder['orivon'] = { [SYNCHRONOUS]: { fs: twin }, fs: { readFileSync: twin.readFile } }
  return {
    root,
    modules: [pathToFileURL(join(built, 'run.mjs')).href],
    create: () => {
      const worker: WorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage: (message: ToWorker) => { if (message.type === 'ipc') thread.postMessage(message.message) },
        terminate: () => {}
      }
      thread.on('message', (message) => { worker.onmessage?.({ data: { type: 'ipc', message } } as MessageEvent<FromWorker>) })
      return worker
    },
    close: async () => {
      delete holder['orivon']
      await thread.terminate()
      rmSync(root, { recursive: true, force: true })
      rmSync(built, { recursive: true, force: true })
    }
  }
}
