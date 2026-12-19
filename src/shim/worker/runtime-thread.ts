// Inside the Worker: gives an app module the Node process a worker_threads
// thread has, over setupChildProcess (runtime-fork.ts): argv/env/cwd,
// stdout/stderr posting, process.exit ending only the thread, and uncaught
// errors reaching 'error' then 'exit' 1. No IPC (a thread has no send or
// connected): `parentPort` is its own MessageChannel, wrapped in Node's
// event shape (node-port.ts) and published where every bundle's copy of the
// worker_threads polyfill reads it, under a registered symbol, before the
// module that reads isMainThread/parentPort/workerData at evaluation time is
// imported. A thread started with `eval: true` runs its string as a CommonJS
// script in place of a module. The thread may start threads of its own: it
// numbers them and files them through the link to the process's thread hub
// (thread-hub.ts), and they end with it.

import { Buffer } from 'buffer'
import type { ParentChannel } from './parent.js'
import type { ThreadStart } from './protocol.js'
import { type ForkScope, setupChildProcess } from './runtime-fork.js'
import { wrapPort, wrapPorts } from './node-port.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from './symbols.js'
import { installLinkHub } from './thread-hub.js'
import { installThreadMessages } from './thread-messages.js'
import type { Liveness } from './liveness.js'

const EVAL_FILENAME = '[worker eval]'

/**
 * Runs `code` as Node runs a worker's string: a script in the thread's global scope (so `var` and function
 * declarations are globals and `this` is the global object), with `require`, `module`, `exports`, `__filename` and
 * `__dirname` globals beside it. Needs the site's policy to allow `'unsafe-eval'`; under one that does not, the
 * engine's `EvalError` reaches the caller and nothing else runs.
 */
export function runWorkerScript (scope: ForkScope, code: string, cwd: string): void {
  const global = scope as unknown as Record<string, unknown> & { eval: (code: string) => unknown }
  const module = { id: EVAL_FILENAME, path: '.', exports: {}, filename: `${cwd}/${EVAL_FILENAME}`, loaded: false, children: [], paths: [] }
  global.module = module
  global.exports = module.exports
  global.__filename = EVAL_FILENAME
  global.__dirname = '.'
  global.eval(code)
}

export async function runThread (start: ThreadStart, parent: ParentChannel, scope: ForkScope, load: (url: string) => Promise<unknown>): Promise<void> {
  const hub = installLinkHub(scope, start.control, start)
  // The threads this one started end with it, whichever way it ends, as Node's do.
  const ending: ParentChannel = {
    post: (message, transfer) => {
      if (message.type === 'exit') {
        hub.stopChildren()
        start.control?.close()
      }
      parent.post(message, transfer)
    },
    onMessage: (handler) => { parent.onMessage(handler) }
  }
  const { proc, liveness, crash } = setupChildProcess(scope, ending, start)
  // A ref'd thread started in this one keeps it running, as in Node (../child-process/thread.ts reads this).
  ;(scope as unknown as Record<symbol, Liveness>)[FORK_LIVENESS_SYMBOL] = liveness
  // Node's stdin option: false (the default) never provides data, so a thread reading it sees EOF at once.
  if (!start.stdin) proc.stdin.push(null)
  parent.onMessage((message) => {
    if (message.type === 'stdin') proc.stdin.push(Buffer.from(message.data))
    else if (message.type === 'stdin-end') proc.stdin.push(null)
  })

  // A ref'd parentPort listener is what keeps a thread running on its own, as Node's does; unref()/close() release it.
  const parentPort = wrapPort(start.parentPort, (active) => { if (active) liveness.ref(); else liveness.unref() })
  // Only a 'message' payload was wrapped one level deep before this: workerData needs the same
  // treatment, or a port inside it reaches the thread as a raw web MessagePort with no `.on`.
  ;(scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] = {
    threadId: start.threadId, workerData: wrapPorts(start.workerData), parentPort, resourceLimits: {}
  }

  // workers-c: what postMessageToThread sends this thread reaches its process.on('workerMessage') listeners.
  installThreadMessages(scope, start.control, (event, ...args) => proc.emit(event, ...args))

  parent.post({ type: 'started' })
  liveness.ref()
  try {
    if (start.evalSource !== undefined) runWorkerScript(scope, start.evalSource, start.cwd)
    else await load(start.url)
  } catch (error) {
    crash(error)
  }
  liveness.unref()
}
