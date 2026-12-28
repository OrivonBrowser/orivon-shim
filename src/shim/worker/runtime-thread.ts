// Inside the Worker: gives an app module the Node process a worker_threads
// thread has, over setupChildProcess (runtime-fork.ts): argv/env/cwd,
// stdout/stderr posting, process.exit ending only the thread, and uncaught
// errors reaching 'error' then 'exit' 1. No IPC (a thread has no send or
// connected): `parentPort` is its own MessageChannel, wrapped in Node's
// event shape (node-port.ts) and published where every bundle's copy of the
// worker_threads polyfill reads it, under a registered symbol, before the
// module that reads isMainThread/parentPort/workerData at evaluation time is
// imported; the thread's name, its resource limits and the environment data it
// was started with travel the same way. The process is Node's worker process:
// thread-process.ts removes or refuses what a worker cannot have. A thread
// started with `eval: true` runs its string as a CommonJS script in place of a
// module. The thread may start threads of its own: it numbers them and files
// them through the link to the process's thread hub (thread-hub.ts), and they
// end with it.

import { loadModule } from './missing-module.js'
import { Buffer } from 'buffer'
import { useMaker } from './child-threads.js'
import type { ParentChannel } from './parent.js'
import type { ThreadStart } from './protocol.js'
import { type ForkScope, setupChildProcess } from './runtime-fork.js'
import { seedEnvironmentData } from './environment-data.js'
import { type NodeMessagePort, setPortMail, wrapPort } from './node-port.js'
import { wrapPortsDeep } from './deep-ports.js'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { createRequire } from '../polyfills/module.js'
import { heldProgram, programAt } from './held-program.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from './symbols.js'
import { followDirectory, installLinkHub } from './thread-hub.js'
import { installThreadMessages } from './thread-messages.js'
import { endMarker } from './thread-end.js'
import { restrictThreadProcess } from './thread-process.js'
import type { ProcessHost } from '../globals-types.js'
import type { Liveness } from './liveness.js'

const EVAL_FILENAME = '[worker eval]'

/** `port`, whose `close()` posts the end mark first: nothing can be posted on it afterwards. */
function markedOnClose (port: NodeMessagePort, markEnd: () => boolean): NodeMessagePort {
  const close = port.close.bind(port)
  // orivon:locked-global -- an own method of one wrapper of the thread's parentPort, never a page global
  Object.defineProperty(port, 'close', { configurable: true, writable: true, value: () => { markEnd(); close() } })
  return port
}

/**
 * Runs `code` as Node runs a worker's string: a script in the thread's global scope (so `var` and function
 * declarations are globals and `this` is the global object), with `require`, `module`, `exports`, `__filename` and
 * `__dirname` globals beside it. Where the string is the text of `file`, these are that file's, as for a worker's main
 * module. Needs the site's policy to allow `'unsafe-eval'`; under one that does not, the engine's `EvalError` reaches
 * the caller and nothing else runs.
 */
export function runWorkerScript (scope: ForkScope, code: string, cwd: string, file?: string): void {
  const global = scope as unknown as Record<string, unknown> & { eval: (code: string) => unknown }
  const folder = file?.slice(0, file.lastIndexOf('/'))
  const module = { id: file === undefined ? EVAL_FILENAME : '.', path: folder ?? '.', exports: {}, filename: file ?? `${cwd}/${EVAL_FILENAME}`, loaded: false, children: [], paths: [] }
  global.module = module
  global.exports = module.exports
  global.__filename = file ?? EVAL_FILENAME
  global.__dirname = folder ?? '.'
  if (file !== undefined) global.require = Object.assign(createRequire(file), { main: module })
  global.eval(code)
}

/** A module's text imported from a blob: address, which resolves no relative or bare specifier. */
async function importText (source: string, load: (url: string) => Promise<unknown>): Promise<void> {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  try { await load(url) } finally { URL.revokeObjectURL(url) }
}

/**
 * The modules a run-time `require` in a thread answers beyond the shared registry's (`../polyfills/cjs-builtins.ts`),
 * by name: loaded once the thread's own `worker_threads` globals are published, since the module reads them as it
 * evaluates. Each is the thread's own copy of the module, which shares what it keeps with every other bundle's through
 * registered symbols.
 */
export type LoadThreadBuiltins = () => Promise<Readonly<Record<string, unknown>>>

export async function runThread (start: ThreadStart, parent: ParentChannel, scope: ForkScope, load: (url: string) => Promise<unknown>, loadBuiltins?: LoadThreadBuiltins): Promise<void> {
  const hub = installLinkHub(scope, start.control, start)
  if (start.maker !== undefined) useMaker(start.maker)
  // The threads this one started end with it, whichever way it ends, as Node's do.
  const markEnd = endMarker(start.parentPort, start.endMark)
  const ending: ParentChannel = {
    post: (message, transfer) => {
      if (message.type !== 'exit') { parent.post(message, transfer); return }
      hub.stopChildren()
      start.control?.close()
      parent.post(markEnd() ? { ...message, endMarked: true } : message, transfer)
    },
    onMessage: (handler) => { parent.onMessage(handler) }
  }
  const { proc, liveness, feedStdin, crash } = setupChildProcess(scope, ending, start)
  // What Node's process lacks or refuses in a worker (abort, chdir, the id setters, ...), applied after the fork's own.
  restrictThreadProcess(proc, start.threadId)
  // The thread cannot chdir: its directory is the process's, which the root announces down the control port.
  const host = (proc.reallyExit as unknown as Record<symbol, ProcessHost>)[Symbol.for('orivon.process.host')] as ProcessHost
  followDirectory(start.control, (directory) => { host.setDirectory(directory) })
  // A ref'd thread started in this one keeps it running, as in Node (../child-process/thread.ts reads this).
  ;(scope as unknown as Record<symbol, Liveness>)[FORK_LIVENESS_SYMBOL] = liveness
  // Node's stdin option: false (the default) never provides data, so a thread reading it sees EOF at once.
  if (!start.stdin) proc.stdin.push(null)
  parent.onMessage((message) => {
    if (message.type === 'stdin') feedStdin(message.data)
    else if (message.type === 'stdin-end') feedStdin(null)
  })

  // A ref'd parentPort listener is what keeps a thread running on its own, as Node's does; unref()/close() release it.
  const onParentPortActive = (active: boolean): void => { if (active) liveness.ref(); else liveness.unref() }
  // The ports are wrapped when the thread's code first reads them, by the copy of node-port.ts its own `worker_threads`
  // runs on (this runtime's bundle holds another copy, whose wrappers that code would not recognise as its
  // `MessagePort`); where no such copy has loaded, by this runtime's own, and by the runtime's copy of `worker_threads`
  // in a thread started with `eval: true`, which has no other. `workerData` is converted at any depth, as Node hands a
  // port wherever it sits, or a port inside it reaches the thread as a raw web MessagePort with no `.on`.
  let parentPort: NodeMessagePort | undefined
  let workerData: { readonly value: unknown } | undefined
  if (start.parentMail !== undefined) setPortMail(start.parentPort, start.parentMail)
  const globals: WorkerThreadsGlobals = {
    threadId: start.threadId,
    name: start.name,
    resourceLimits: { ...start.resourceLimits },
    ports: undefined,
    get parentPort () { return (parentPort ??= markedOnClose((globals.ports?.wrapPort ?? wrapPort)(start.parentPort, onParentPortActive), markEnd)) },
    get workerData () { return (workerData ??= { value: (globals.ports?.wrapPortsDeep ?? wrapPortsDeep)(start.workerData) }).value }
  }
  ;(scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] = globals
  // What the creator had set when it started this thread; what the thread sets from here on stays in it and its own threads.
  seedEnvironmentData(scope, start.environmentData)

  // What postMessageToThread sends this thread reaches its process.on('workerMessage') listeners.
  installThreadMessages(scope, start.control, (event, ...args) => proc.emit(event, ...args))

  parent.post({ type: 'started' })
  liveness.ref()
  try {
    // A string run with `eval: true`, or a CommonJS dependency's own `require`, finds these as it would in Node. A
    // module's own bundle may hold a copy of `worker_threads` that loads after them, and its ports must be that copy's
    // `MessagePort`: the copy loaded here leaves them to it (a string has no other copy, so it takes them).
    if (loadBuiltins !== undefined) {
      globals.deferPorts = start.evalSource === undefined
      try { for (const [name, exports] of Object.entries(await loadBuiltins())) registerBuiltin(name, exports) } finally { globals.deferPorts = false }
    }
    if (start.evalModule === true) await importText(start.evalSource!, load)
    else if (start.evalSource !== undefined) runWorkerScript(scope, start.evalSource, start.cwd, start.evalFile)
    else {
      programAt(scope, start.url)
      await loadModule(start.url, load)
    }
    await heldProgram(scope)
  } catch (error) {
    crash(error)
  }
  liveness.unref()
}
