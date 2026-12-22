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
import { carryFrom } from './origin-link.js'

const scope = globalThis as unknown as ForkScope & {
  postMessage (message: unknown, transfer: Transferable[]): void
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null
}
const handlers: Array<(message: ToWorker) => void> = []
const post = scope.postMessage.bind(scope)
const parent: ParentChannel = {
  post: (message, transfer = []) => { post(message, transfer) },
  onMessage: (handler) => { handlers.push(handler) }
}

// Imported where the thread starts, not here: `worker_threads` reads the thread's identity as it evaluates, which the
// runtime publishes only once a thread's start has arrived.
const loadThreadBuiltins: LoadThreadBuiltins = async () => {
  const [workerThreads, childProcess, wasi, test] = await Promise.all([
    import('../polyfills/worker-threads.js'), import('../child-process/index.js'), import('../wasi/node-wasi.js'), import('../test-runner/index.js')
  ])
  return { worker_threads: workerThreads.default, child_process: childProcess.default, wasi: wasi.default, 'node:test': test.default }
}

/** A child the runtime could not set up has failed to start: its parent hears so, never nothing. */
function failedToStart (error: unknown): void {
  const { name, message, code, errno } = (error ?? {}) as { name?: string, message?: string, code?: string, errno?: number }
  parent.post({ type: 'failed', error: { name: name ?? 'Error', message: message ?? String(error), ...(code === undefined ? {} : { code }), ...(errno === undefined ? {} : { errno }) } })
  scope.close()
}

/**
 * A thread and a forked child of Node have no global `postMessage`: a package that looks for one to tell a web Worker
 * from a Node child (`workerpool`) takes the Node path.
 */
function asNodesChild (): void {
  // orivon:locked-global -- the child's own Worker scope, never a page global
  Object.defineProperty(scope, 'postMessage', { configurable: true, writable: true, value: undefined })
}

/** Set where the page that started this child carries the app's channels to it (origin-link.ts). */
let isLinks: ((message: ToWorker) => boolean) | undefined

scope.onmessage = (event) => {
  const message = event.data
  if (isLinks?.(message) === true) return
  if ((message.type === 'fork' || message.type === 'spawn') && message.origin !== undefined) isLinks = carryFrom(message.origin, parent.post, message.type === 'fork')
  if (message.type === 'fork' || message.type === 'thread') asNodesChild()
  if (message.type === 'spawn') void runSpawn(message, parent).finally(() => { scope.close() })
  else if (message.type === 'fork') void runFork(message, parent, scope, async (url) => await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url)).catch(failedToStart)
  else if (message.type === 'thread') void runThread(message, parent, scope, async (url) => await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url), loadThreadBuiltins).catch(failedToStart)
  else for (const handler of handlers) handler(message)
}
