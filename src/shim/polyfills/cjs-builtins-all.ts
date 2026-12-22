// The registry a run-time `require` answers from, with the built-ins cjs-builtins.ts leaves out: what a bundle whose code
// names `process.getBuiltinModule` holds (bundler/named-features.ts). Each is evaluated when first asked for, as Node
// loads it, since some change the realm as they load (`domain`, `cluster`).

/* eslint-disable @typescript-eslint/no-require-imports */
import { registerLazyBuiltin } from './cjs-builtins.js'

type Loaded = { readonly default: unknown }

registerLazyBuiltin('child_process', () => (require('../child-process/index.js') as Loaded).default)
registerLazyBuiltin('wasi', () => (require('../wasi/node-wasi.js') as Loaded).default)
registerLazyBuiltin('worker_threads', () => (require('./worker-threads.js') as Loaded).default)
registerLazyBuiltin('module', () => (require('./module.js') as Loaded).default)
registerLazyBuiltin('cluster', () => (require('../cluster/index.js') as Loaded).default)
registerLazyBuiltin('domain', () => (require('./domain.js') as Loaded).default)
registerLazyBuiltin('inspector', () => (require('../inspector/index.js') as Loaded).default)
registerLazyBuiltin('inspector/promises', () => (require('../inspector/promises.js') as Loaded).default)
registerLazyBuiltin('repl', () => (require('../repl/repl.js') as Loaded).default)
registerLazyBuiltin('trace_events', () => (require('./trace-events.js') as Loaded).default)
registerLazyBuiltin('v8', () => (require('../v8/v8.js') as Loaded).default)
registerLazyBuiltin('node:test', () => (require('../test-runner/index.js') as Loaded).default)
registerLazyBuiltin('node:test/reporters', () => (require('../test-runner/reporters/index.js') as Loaded).default)
