// The `process` a worker_threads thread has, against what Node 24.11.1 answers in a worker (measured, every member of the
// table plus `exit`, `umask`, `env`, `stdin`, `title`, `kill`, `abort`, `chdir` and the id group): eight functions refuse
// with ERR_WORKER_UNSUPPORTED_OPERATION, `umask(mask)` refuses while `umask()` reads, four internals do not exist, the
// diagnostic report names the thread, and every other member is the forked child's own. A forked child keeps all of them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { installGlobals } from '../../globals.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../../virtual-root.js'
import { fork } from '../fork.js'
import { Worker } from '../thread.js'
import { forkModules, threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-process.test'

/** Each throws `TypeError [ERR_WORKER_UNSUPPORTED_OPERATION]: process.<name>() is not supported in workers` in a Node worker. */
const REFUSING = ['abort', 'chdir', 'setuid', 'seteuid', 'setgid', 'setegid', 'setgroups', 'initgroups']
/** Present on the main thread, absent in a worker. */
const ABSENT = ['_debugEnd', '_debugProcess', '_startProfilerIdleNotifier', '_stopProfilerIdleNotifier']

type Proc = Record<string, unknown> & {
  umask: (mask?: number) => number
  cwd: () => string
  report: { getReport: () => { header: { threadId: number } } }
}

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  forkModules.clear()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

/** What a call does, as a program can tell it: the value, or the class, code and message of what it threw. */
function attempt (call: () => unknown): unknown {
  try { return { value: call() } } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { threw: { name, code, message } }
  }
}

async function processOfThread (): Promise<{ proc: Proc, worker: Worker }> {
  let proc: Proc | undefined
  threadModules.set(`${ORIGIN}/thread.js`, (scope: ForkScope) => {
    proc = scope.process as unknown as Proc
    // A listener on the port keeps the thread running, as a ref'd parentPort listener does.
    const globals = (scope as unknown as Record<symbol, { parentPort: { on: (event: string, listener: () => void) => void } }>)[WORKER_THREADS_SYMBOL] as { parentPort: { on: (event: string, listener: () => void) => void } }
    globals.parentPort.on('message', () => {})
  })
  const worker = new Worker('/thread.js')
  await vi.waitFor(() => { expect(proc).toBeDefined() })
  return { proc: proc as Proc, worker }
}

describe('process in a worker_threads thread', () => {
  it('refuses the eight members Node refuses in a worker, as functions named unavailableInWorker, with Node\'s code and message', async () => {
    const { proc, worker } = await processOfThread()
    for (const name of REFUSING) {
      const member = proc[name] as (...args: unknown[]) => unknown
      expect(typeof member, name).toBe('function')
      expect(member.name, name).toBe('unavailableInWorker')
      expect(member.length, name).toBe(0)
      expect(attempt(() => member.call(proc, name === 'chdir' ? '/orivon/app' : 0)), name).toEqual({ threw: { name: 'TypeError', code: 'ERR_WORKER_UNSUPPORTED_OPERATION', message: `process.${name}() is not supported in workers` } })
    }
    await worker.terminate()
  })

  it('lets umask() read the mask and refuses every call that gives one, undefined excepted, as Node\'s wrappedUmask does', async () => {
    const { proc, worker } = await processOfThread()
    expect(proc.umask.name).toBe('wrappedUmask')
    expect(proc.umask.length).toBe(1)
    expect(attempt(() => proc.umask())).toEqual({ value: 0o22 })
    expect(attempt(() => proc.umask(undefined))).toEqual({ value: 0o22 })
    for (const mask of [0, 0o22, null, '22']) {
      expect(attempt(() => proc.umask(mask as never)), String(mask)).toEqual({ threw: { name: 'TypeError', code: 'ERR_WORKER_UNSUPPORTED_OPERATION', message: 'Setting process.umask() is not supported in workers' } })
    }
    await worker.terminate()
  })

  it('does not have the four internals Node leaves out of a worker', async () => {
    const { proc, worker } = await processOfThread()
    for (const name of ABSENT) {
      expect(name in proc, name).toBe(false)
      expect(proc[name], name).toBeUndefined()
    }
    await worker.terminate()
  })

  it('names the thread in the diagnostic report, as Node does', async () => {
    const { proc, worker } = await processOfThread()
    expect(worker.threadId).toBe(1)
    expect(proc.report.getReport().header.threadId).toBe(1)
    await worker.terminate()
  })

  it('differs from the page\'s process in exactly the four absent members and the behaviour of the refusing ones', async () => {
    const page: Record<string, unknown> = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, page as never)
    const pageProcess = page.process as Proc
    const { proc, worker } = await processOfThread()
    expect(Object.keys(pageProcess).filter((name) => !(name in proc)).sort()).toEqual([...ABSENT].sort())
    // Whatever the thread has beyond the page's is a forked child's own IPC-free setup: argv, env and the streams, set on the same keys.
    expect(Object.keys(proc).filter((name) => !(name in pageProcess))).toEqual([])
    for (const name of [...REFUSING, 'umask']) expect(typeof proc[name], name).toBe(typeof pageProcess[name])
    await worker.terminate()
  })

  it('leaves a forked child its working directory change and its own umask: only a thread refuses them', async () => {
    let child: Proc | undefined
    forkModules.set(`${ORIGIN}/child.js`, (scope: ForkScope) => { child = scope.process as unknown as Proc })
    const forked = fork('/child.js')
    await vi.waitFor(() => { expect(child).toBeDefined() })
    expect(attempt(() => ((child as Proc).chdir as (directory: string) => void)('/orivon/app'))).toEqual({ value: undefined })
    expect((child as Proc).umask(0o22)).toBeTypeOf('number')
    expect('_debugEnd' in (child as Proc)).toBe(true)
    forked.kill()
  })

  it('keeps what a worker has: exit ends only the thread, and the working directory, environment, title and signals answer', async () => {
    // Windows gives a process no HOME of its own.
    vi.stubEnv('HOME', '/home/of-the-test')
    const { proc, worker } = await processOfThread()
    vi.unstubAllEnvs()
    expect(proc.cwd()).toBe('/orivon/app')
    expect(typeof (proc.env as Record<string, string>).HOME).toBe('string')
    expect(proc.title).toBe('node')
    expect(typeof proc.kill).toBe('function')
    expect(typeof proc.exit).toBe('function')
    const exited = new Promise<number>((resolve) => worker.once('exit', resolve))
    try { (proc.exit as (code: number) => void)(3) } catch {}
    expect(await exited).toBe(3)
  })
})
