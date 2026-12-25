// The one shared runtime of a built Electron app, as a script. A build bundles this file with the plugin into one
// classic script, and the boot of a page loads it before the app's main. A bundle built with `modules: 'shared'`
// holds no built-in and no `electron`: each is a stub that asks `globalThis.__orivonElectron.runtime.require` for it,
// so main, the preload and the tab's page share one instance of every module, and this script is where those
// instances are.
//
// As it is evaluated the script composes the runtime from the env the boot left at `globalThis.__orivonElectron.env`,
// over the real parts, and writes it beside that env; then it gives the runtime its built-ins. In a page where no
// boot left an env it throws by name.
//
// `electron`, under each of its names, is the runtime's own to answer. The built-ins are this script's: every row of
// the module map but `node:sqlite`, whose engine stays in the bundle that opens a database (plugin-options.ts says
// why). Each `require()` below is resolved by the plugin, so the runtime is given what `require()` answers in Node:
// the module object itself, a function for `assert` and `events`. A built-in goes under its bare name, which the
// runtime answers for the `node:` form too, and which is the name a stub asks for.
//
// In the frame of a hidden window the boot loads this script too, and it gives that realm a runtime of its own:
// `frame-globals.ts`, its first import, gives the frame Node's globals before any built-in is evaluated, and the runtime
// it composes there answers built-ins evaluated in the frame, beside an `electron` over the app the tab runs.
//
// A page of the app's that is not the app's own (`isolated-page.ts`) starts with this script too, for its first two imports
// alone: that starts the page's agent, and nothing after it is evaluated there. What comes before it only registers the
// Node layer the agent may ask for (`isolated-node.ts`).
//
// Unlike the plugin beside it, this file runs in the page.

// First: what a page that is not the app's own is given where its window gives its page Node.
import './isolated-node.js'
// Then: in such a page nothing below may run.
import '../../shim-electron/isolated-start.js'
// Then: a module below reads Node's globals as it loads.
import './frame-globals.js'
// The app's bundles hold no built-in, so what a file of theirs would add for its own words is loaded here.
import '../polyfills/cjs-builtins-all.js'
import '../polyfills/process-bindings.js'
import { registerLazyBuiltin } from '../polyfills/cjs-builtins.js'
import { REAL_FACTORIES } from '../../shim-electron/factories.js'
import { startSharedRuntime } from '../../shim-electron/runtime.js'
import type { RuntimeApi } from '../../shim-electron/seams.js'
import { registerUtilityLaunch } from '../../shim-electron/utility-process.js'
import { launchUtilityProcess } from '../child-process/utility.js'
import { setAppRoot } from '../app-paths.js'

/** Gives `runtime` every built-in this script carries. Each is evaluated here, as the script loads. */
function carry (runtime: RuntimeApi): void {
  runtime.define('assert', require('assert'))
  runtime.define('async_hooks', require('async_hooks'))
  runtime.define('buffer', require('buffer'))
  runtime.define('child_process', require('child_process'))
  runtime.define('console', require('console'))
  runtime.define('constants', require('constants'))
  runtime.define('crypto', require('crypto'))
  runtime.define('dgram', require('dgram'))
  runtime.define('diagnostics_channel', require('diagnostics_channel'))
  runtime.define('dns', require('dns'))
  runtime.define('dns/promises', require('dns/promises'))
  runtime.define('events', require('events'))
  runtime.define('fs', require('fs'))
  runtime.define('fs/promises', require('fs/promises'))
  runtime.define('http', require('http'))
  runtime.define('http2', require('http2'))
  runtime.define('https', require('https'))
  runtime.define('module', require('module'))
  runtime.define('net', require('net'))
  runtime.define('os', require('os'))
  runtime.define('path', require('path'))
  runtime.define('path/posix', require('path/posix'))
  runtime.define('perf_hooks', require('perf_hooks'))
  runtime.define('process', require('process'))
  runtime.define('querystring', require('querystring'))
  runtime.define('readline', require('readline'))
  runtime.define('readline/promises', require('readline/promises'))
  runtime.define('stream', require('stream'))
  runtime.define('stream/promises', require('stream/promises'))
  runtime.define('string_decoder', require('string_decoder'))
  runtime.define('timers', require('timers'))
  runtime.define('timers/promises', require('timers/promises'))
  runtime.define('tls', require('tls'))
  runtime.define('tty', require('tty'))
  runtime.define('url', require('url'))
  runtime.define('util', require('util'))
  runtime.define('util/types', require('util/types'))
  runtime.define('vm', require('vm'))
  runtime.define('wasi', require('wasi'))
  runtime.define('worker_threads', require('worker_threads'))
  runtime.define('zlib', require('zlib'))
  runtime.define('assert/strict', require('assert/strict'))
  runtime.define('path/win32', require('path/win32'))
  runtime.define('stream/consumers', require('stream/consumers'))
  runtime.define('node:sea', require('node:sea'))
  runtime.define('sys', require('sys'))
  runtime.define('punycode', require('punycode'))
  runtime.define('stream/web', require('stream/web'))
  runtime.define('_http_agent', require('_http_agent'))
  runtime.define('_http_client', require('_http_client'))
  runtime.define('_http_incoming', require('_http_incoming'))
  runtime.define('_http_outgoing', require('_http_outgoing'))
  runtime.define('_http_server', require('_http_server'))
  runtime.define('_http_common', require('_http_common'))
  runtime.define('_stream_duplex', require('_stream_duplex'))
  runtime.define('_stream_readable', require('_stream_readable'))
  runtime.define('_stream_writable', require('_stream_writable'))
  runtime.define('_stream_passthrough', require('_stream_passthrough'))
  runtime.define('_stream_transform', require('_stream_transform'))
  runtime.define('_stream_wrap', require('_stream_wrap'))
  runtime.define('_tls_common', require('_tls_common'))
  runtime.define('_tls_wrap', require('_tls_wrap'))
  runtime.define('trace_events', require('trace_events'))
  runtime.define('v8', require('v8'))
  runtime.define('cluster', require('cluster'))
  runtime.define('inspector', require('inspector'))
  runtime.define('inspector/promises', require('inspector/promises'))
  runtime.define('repl', require('repl'))
  runtime.define('domain', require('domain'))
  runtime.define('node:test', require('node:test'))
  runtime.define('node:test/reporters', require('node:test/reporters'))
}

/** Tells the Node layer the folder the app's source tree is under (`app-paths.ts`), for a `Sidecar`'s entry. Before any app code runs, in a hidden frame too. */
function register (runtime: RuntimeApi): RuntimeApi {
  setAppRoot(runtime.parts.config?.appPath)
  return runtime
}

/**
 * `require` made at run time (`module.createRequire`, a preload chosen at run time and the files it requires) answers
 * `electron` under each of its names, as Electron's does in any file.
 */
function answerElectron (runtime: RuntimeApi): void {
  for (const name of ['electron', 'electron/main', 'electron/renderer', 'electron/common']) registerLazyBuiltin(name, () => runtime.require(name))
}

// `utilityProcess.fork` starts its Worker through the Node layer, which the Electron runtime cannot import: this script holds both.
registerUtilityLaunch(launchUtilityProcess)
const runtime = register(startSharedRuntime(REAL_FACTORIES))
carry(runtime)
answerElectron(runtime)
