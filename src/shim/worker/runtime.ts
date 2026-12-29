// The Worker's entry point. It is not imported by anything: the unit suite
// bundles it into runtime.generated.json (tests/runtime-bundle.test.ts), and
// launch.ts starts every child Worker from that text through a blob: URL,
// which works whatever bundler an app uses and whatever its served CSP.

import './early-globals.js'
import { consoleToParent } from './notes.js'
import { parentOf } from './parent.js'
import type { ToWorker } from './protocol.js'
import { type IntegrationParent, runIntegrationComponent } from './integration-component.js'
import type { ToComponent } from './integration-component-protocol.js'
import { workerDeps } from './integration-component-runtime.js'
import { type ForkScope, runFork } from './runtime-fork.js'
import { runThread, type LoadThreadBuiltins } from './runtime-thread.js'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { runSpawn } from './runtime-spawn.js'
import { startsUnder } from '../wasix/tab-share.js'
import { sayOver } from './end-later.js'
import { carryFrom } from './origin-link.js'

const scope = globalThis as unknown as ForkScope & {
  postMessage (message: unknown, transfer: Transferable[]): void
  onmessage: ((event: MessageEvent<ToWorker | ToComponent>) => void) | null
}
const handlers: Array<(message: ToWorker) => void> = []
const post = scope.postMessage.bind(scope)
const parent = parentOf(post, (handler) => { handlers.push(handler) })

const component: IntegrationParent = {
  post: (message) => { post(message, []) },
  onMessage: (handler) => { handlers.push(handler as unknown as (message: ToWorker) => void) }
}

// Imported where the thread starts, not here: `worker_threads` reads the thread's identity as it evaluates, which the
// runtime publishes only once a thread's start has arrived.
const loadThreadBuiltins: LoadThreadBuiltins = async () => {
  const [workerThreads, childProcess, wasi, test] = await Promise.all([
    import('../polyfills/worker-threads.js'), import('../child-process/index.js'), import('../wasi/node-wasi.js'), import('../test-runner/index.js')
  ])
  return { worker_threads: workerThreads.default, child_process: childProcess.default, wasi: wasi.default, 'node:test': test.default }
}

/**
 * A forked child's script. The runner of `node -e` and of a file of the app's folder has no bundle to carry the built-ins
 * a thread's `eval` lacks too, so they are given to its `require` first.
 */
async function loadForked (url: string): Promise<unknown> {
  if (new URL(url).pathname.endsWith('/orivon-node.js')) for (const [name, exports] of Object.entries(await loadThreadBuiltins())) registerBuiltin(name, exports)
  return await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url)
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
  if (message.type === 'integration-component') {
    void workerDeps().then(
      async (deps) => { await runIntegrationComponent(message, component, deps) },
      (error: unknown) => { component.post({ type: 'component-failed', reason: `the component's Worker has no file system: ${String((error as Error)?.message ?? error)}` }) }
    )
    return
  }
  if (isLinks?.(message as ToWorker) === true) return
  if ((message.type === 'fork' || message.type === 'spawn') && message.origin !== undefined) isLinks = carryFrom(message.origin, parent.post, message.type === 'fork')
  if (message.type === 'fork' || message.type === 'thread') { asNodesChild(); startsUnder(message.tab) }
  if (message.type === 'spawn') consoleToParent(parent.post)
  if (message.type === 'spawn') void runSpawn(message, parent).finally(() => { if (message.program.kind === 'threaded') sayOver(scope); else scope.close() })
  else if (message.type === 'fork') void runFork(message, parent, scope, loadForked).catch(failedToStart)
  else if (message.type === 'thread') void runThread(message, parent, scope, async (url) => await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url), loadThreadBuiltins).catch(failedToStart)
  else for (const handler of handlers) handler(message as ToWorker)
}
