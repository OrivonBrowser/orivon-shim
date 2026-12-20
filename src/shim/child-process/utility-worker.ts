// The script the Worker of an Electron utility process runs first, as a build places it
// (`@orivon/shim/electron/utility-process`): the Node layer a child runs on, every built-in a bundle built with the
// modules shared asks its runtime for, and utility-runtime.ts, which runs the process once the page says which.
// Nothing imports it. A build bundles it into one classic script with no import or export, which the start script
// of a classic Worker runs with `importScripts` and that of a module Worker imports (utility.ts).

import '../worker/early-globals.js'
// Built-ins that register themselves when evaluated: the page's shared runtime carries each, so this script does.
import '../cluster/index.js' // missing-c
import '../inspector/index.js'
import '../inspector/promises.js'
import '../polyfills/domain.js'
import '../polyfills/trace-events.js'
import '../repl/repl.js'
import '../test-runner/index.js'
import '../test-runner/reporters/index.js'
import '../v8/v8.js'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import workerThreads from '../polyfills/worker-threads.js'
import wasi from '../wasi/node-wasi.js'
import type { ParentChannel } from '../worker/parent.js'
import type { ToWorker } from '../worker/protocol.js'
import childProcess from './index.js'
import { type UtilityProcessStart, type UtilityScope, runUtility } from './utility-runtime.js'

// The three built-ins the loader behind `require` leaves to whoever needs them (../polyfills/cjs-builtins.ts). With
// them it answers every built-in the page's shared runtime does.
registerBuiltin('child_process', childProcess)
registerBuiltin('wasi', wasi)
registerBuiltin('worker_threads', workerThreads)

const scope = globalThis as unknown as UtilityScope & {
  postMessage (message: unknown, transfer: Transferable[]): void
  importScripts (...urls: string[]): void
  onmessage: ((event: MessageEvent<ToWorker | UtilityProcessStart>) => void) | null
}
const handlers: Array<(message: ToWorker) => void> = []
const parent: ParentChannel = {
  post: (message, transfer = []) => { scope.postMessage(message, transfer) },
  onMessage: (handler) => { handlers.push(handler) }
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'utility') {
    void runUtility(message, parent, scope, { classic: (url) => { scope.importScripts(url) }, module: async (url) => await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url) })
  } else for (const handler of handlers) handler(message)
}
