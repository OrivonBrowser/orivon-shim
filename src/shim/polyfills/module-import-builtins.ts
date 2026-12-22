// The builtins a module loaded at run time may ask for by name that the CommonJS loader's own registry
// (cjs-builtins.ts) leaves out, registered as the run-time loader loads: a tool loaded from the app's files asks for
// `worker_threads` or `v8` as it starts. `sqlite` and `test` stay out: each loads more than a module.

import childProcess from '../child-process/index.js'
import cluster from '../cluster/index.js'
import inspector from '../inspector/index.js'
import inspectorPromises from '../inspector/promises.js'
import repl from '../repl/repl.js'
import v8 from '../v8/v8.js'
import wasi from '../wasi/node-wasi.js'
import { registerBuiltin } from './cjs-builtins.js'
import domain from './domain.js'
import traceEvents from './trace-events.js'
import workerThreads from './worker-threads.js'

for (const [name, exports] of Object.entries({
  child_process: childProcess, cluster, domain, inspector, 'inspector/promises': inspectorPromises, repl, trace_events: traceEvents, v8, wasi, worker_threads: workerThreads
})) registerBuiltin(name, exports)
