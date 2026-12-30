// A Worker stand-in that runs the real Worker runtime (../../../worker/) in
// the test's own process, so child_process is tested end to end without an
// Electron launch. Messages keep their order, and each hops a microtask, as
// they would cross a thread.

import { createContext, runInContext } from 'node:vm'
import { hasJspi, jspiWebAssembly } from '../../../wasi/tests/support/jspi.js'
import { instantiateFrom } from '../../../wasi-p2/tests/support/component-fixture.js'
import type { ParentChannel } from '../../../worker/parent.js'
import type { FromWorker, ToWorker } from '../../../worker/protocol.js'
import { type ForkScope, runFork } from '../../../worker/runtime-fork.js'
import { runThread } from '../../../worker/runtime-thread.js'
import { WORKER_THREADS_SYMBOL } from '../../../worker/symbols.js'
import { runSpawn } from '../../../worker/runtime-spawn.js'

/** What a forked module or a thread does, keyed by its URL; given the Worker's global scope. */
export const forkModules = new Map<string, (scope: ForkScope) => void | Promise<void>>()
export const threadModules = new Map<string, (scope: ForkScope) => void | Promise<void>>()

/** Runs the module a test registered as `url`; one it did not register does nothing. */
async function runKnown (modules: ReadonlyMap<string, (scope: ForkScope) => void | Promise<void>>, url: string, scope: ForkScope): Promise<void> {
  const run = modules.has(url) ? modules.get(url) : undefined
  if (typeof run === 'function') await run(scope)
}

export const workers: InProcessWorker[] = []

/**
 * Set by a test that has each thread register the modules a run-time `require` answers there, as the runtime does
 * (worker/runtime.ts `loadThreadBuiltins`). The polyfill reads the thread's identity off the realm's global as it
 * evaluates, and a thread's scope here is an object of its own, so the scope's globals are put on the global for the
 * evaluation, and the polyfill is imported afresh (a query on its URL) for each thread.
 */
export const threadBuiltins = { on: false }
let freshImports = 0

async function loadThreadBuiltins (scope: ForkScope): Promise<Record<string, unknown>> {
  ;(globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  const [workerThreads, childProcess, wasi] = await Promise.all([
    import(/* @vite-ignore */ `../../../polyfills/worker-threads.js?thread=${String(++freshImports)}`) as Promise<{ default: unknown }>,
    import('../../index.js'), import('../../../wasi/node-wasi.js')
  ])
  return { worker_threads: workerThreads.default, child_process: childProcess.default, wasi: wasi.default }
}

/** Set by a test that has a forked child's timers be Node's, which hold it while they are pending (worker/liveness.ts): they are its scope's. */
export const childTimers = { on: false }

/** Set to make the next Worker fail to construct, as a page whose CSP refuses one does; or the
 * next real `postMessage` to it throw, as a non-cloneable value would from `launchChild()`'s own
 * post to a real Worker (a case this fake, message-by-reference harness otherwise never hits). */
export const failNext = { worker: false, postMessage: false }

export class InProcessWorker {
  onmessage: ((event: { data: FromWorker }) => void) | null = null
  onerror: ((event: { preventDefault: () => void }) => void) | null = null
  terminated = false
  #killed = false
  readonly #handlers: Array<(message: ToWorker) => void> = []
  readonly #scope: ForkScope

  constructor () {
    const target = new EventTarget()
    this.#scope = Object.assign(target, { close: () => { this.terminated = true }, ...(childTimers.on ? { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout } : {}) }) as unknown as ForkScope
    workers.push(this)
  }

  postMessage (message: ToWorker): void {
    if (failNext.postMessage) {
      failNext.postMessage = false
      throw new DOMException('could not be cloned', 'DataCloneError')
    }
    queueMicrotask(() => {
      if (this.terminated) return
      if (message.type === 'spawn') void runSpawn(message, this.#parent(), jspiWebAssembly, async (glue) => instantiateFrom(await (await fetch(glue)).text(), jspiWebAssembly))
      else if (message.type === 'fork') void runFork(message, this.#parent(), this.#scope, async (url) => { await runKnown(forkModules, url, this.#scope) })
      else if (message.type === 'thread') {
        // A thread started with `eval: true` runs its string as a script of its own global, so its scope is a real realm: `this`, `var` and `eval` mean what they do in a Worker.
        if (message.evalSource !== undefined) Object.assign(createContext(this.#scope), { eval: runInContext('eval', this.#scope) })
        void runThread(message, this.#parent(), this.#scope, async (url) => { await runKnown(threadModules, url, this.#scope) }, threadBuiltins.on ? async () => await loadThreadBuiltins(this.#scope) : undefined)
      } else for (const handler of this.#handlers) handler(message)
    })
  }

  terminate (): void { this.terminated = true; this.#killed = true }

  #parent (): ParentChannel {
    return {
      // What the Worker posted before it closed its own scope still arrives, as a real Worker's does: an uncaught error posts 'crash' and then closes (setting terminated) in the same turn, just before 'exit'. Only a Worker its parent terminated says nothing more, but 'exit' and 'crash'.
      post: (message) => { queueMicrotask(() => { if (!this.#killed || message.type === 'exit' || message.type === 'crash') this.onmessage?.({ data: message }) }) },
      onMessage: (handler) => { this.#handlers.push(handler) }
    }
  }
}

export function createInProcessWorker (): InProcessWorker {
  if (!hasJspi) throw new Error('this Node has no JSPI behind --experimental-wasm-jspi')
  if (failNext.worker) { failNext.worker = false; throw new DOMException('Refused to create a worker', 'SecurityError') }
  return new InProcessWorker()
}
