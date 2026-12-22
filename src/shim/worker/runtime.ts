// The Worker's entry point. It is not imported by anything: the unit suite
// bundles it into runtime.generated.json (tests/runtime-bundle.test.ts), and
// launch.ts starts every child Worker from that text through a blob: URL,
// which works whatever bundler an app uses and whatever its served CSP.

import './early-globals.js'
import type { ParentChannel } from './parent.js'
import type { ToWorker } from './protocol.js'
import { type ForkScope, runFork } from './runtime-fork.js'
import { runThread, type LoadThreadBuiltins } from './runtime-thread.js'
import { runSpawn } from './runtime-spawn.js'

const scope = globalThis as unknown as ForkScope & {
  postMessage (message: unknown, transfer: Transferable[]): void
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null
}
const handlers: Array<(message: ToWorker) => void> = []
const parent: ParentChannel = {
  post: (message, transfer = []) => { scope.postMessage(message, transfer) },
  onMessage: (handler) => { handlers.push(handler) }
}

// Imported where the thread starts, not here: `worker_threads` reads the thread's identity as it evaluates, which the
// runtime publishes only once a thread's start has arrived.
const loadThreadBuiltins: LoadThreadBuiltins = async () => {
  const [workerThreads, childProcess, wasi] = await Promise.all([
    import('../polyfills/worker-threads.js'), import('../child-process/index.js'), import('../wasi/node-wasi.js')
  ])
  return { worker_threads: workerThreads.default, child_process: childProcess.default, wasi: wasi.default }
}

/** A child the runtime could not set up has failed to start: its parent hears so, never nothing. */
function failedToStart (error: unknown): void {
  const { name, message, code, errno } = (error ?? {}) as { name?: string, message?: string, code?: string, errno?: number }
  parent.post({ type: 'failed', error: { name: name ?? 'Error', message: message ?? String(error), ...(code === undefined ? {} : { code }), ...(errno === undefined ? {} : { errno }) } })
  scope.close()
}

scope.onmessage = (event) => {
  const message = event.data
  // A spare started ahead of the thread it will run says it is up (page-wait.ts).
  if ((message as { type: string }).type === 'warm') scope.postMessage({ type: 'warm' }, [])
  else if (message.type === 'spawn') void runSpawn(message, parent).finally(() => { scope.close() })
  else if (message.type === 'fork') void runFork(message, parent, scope, async (url) => await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url)).catch(failedToStart)
  else if (message.type === 'thread') void runThread(message, parent, scope, async (url) => await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url), loadThreadBuiltins).catch(failedToStart)
  else for (const handler of handlers) handler(message)
}
