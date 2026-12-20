# `src/shim/polyfills/`: the core polyfills

**What lives here.** The modules a dependency graph needs just to *evaluate*, independent of any
capability: wrappers over the `buffer`, `crypto`, `os`, `path`, `stream`, `util` and `zlib` packages, and
hand-written `assert`, `querystring`, `string_decoder`, `timers`, `url` and `stream/promises`,
`module` (`Module` and `createRequire`: a native addon's `.node` path over [`../addon/`](../addon/), and any other file through [`module.ts`](module.ts)'s loader),
`worker_threads` (`Worker` over [`../child-process/`](../child-process/)'s Web Worker runtime,
`isMainThread`/`parentPort`/`workerData` read at evaluation time) and `vm`
(code run in the page's own context), and the modules a server's dependency graph asks for as it
loads: `tty`, `readline`, `http2`, `diagnostics_channel`, `async_hooks`, `perf_hooks`, `console` (with a real `Console` class over any writable streams) and `process`.

**What it depends on.** [`../../contracts/`](../../contracts/), [`../errors.ts`](../errors.ts),
[`../unimplemented.ts`](../unimplemented.ts), [`../uncaught.ts`](../uncaught.ts) (the callbacks of `pbkdf2` and
`randomInt`, and a hook that throws) and [`../virtual-root.ts`](../virtual-root.ts)
(`os.ts`'s `homedir()`/`tmpdir()`); `module.ts` also on [`../addon/`](../addon/), which installs
`process.dlopen` when it loads, and on [`../module-map.ts`](../module-map.ts) for
`builtinModules`; `worker-threads.ts` also on [`../child-process/`](../child-process/)'s
`thread.ts` for `Worker` and [`../worker/`](../worker/)'s `node-port.ts` (the Node-shaped
`MessagePort`) and `runtime-thread.ts` (the registered symbol a thread's own copy of this module
reads).

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README's "What it must never import".

## Design notes

**A package-backed module is a local wrapper, except `stream`.** A wrapper re-exports
its package by name and wraps the default export with `module-proxy.ts`'s `nodeModule`, so a
member the package lacks refuses by name. It imports its package by a name the alias map does not
match (`'buffer/'`, `'crypto-browserify'`), never by the specifier it stands for, which would resolve
back to itself. `stream` keeps the package's own object as its default: apps subclass it and compare
it by identity, and a `Proxy` default would make `Readable` differ from the one every stream class
extends. So a member it lacks reads `undefined`. [`stream.ts`](stream.ts) is a wrapper only to give
`Readable.from` a body ([`stream-from.ts`](stream-from.ts), to Node 24's measured behaviour), since
readable-stream's browser build has a stub there that throws. It sets it on the package's own class, so
every caller of the package, the shim's own modules included, has it.

**`events` is Node's own `EventEmitter`, written out** ([`events-emitter.ts`](events-emitter.ts)), not the `events`
package, which ignores the constructor's options and has no `captureRejections`, no `errorMonitor` hook and no
`code` on its errors. The module is the function itself, as in Node (`require('events') === require('events').EventEmitter`),
so an app subclasses it and compares it by identity, and `EventEmitter.call(this)` in a constructor works.
[`events-once.ts`](events-once.ts) is `events.once` (`signal`, and an `EventTarget` as the emitter);
[`events-validate.ts`](events-validate.ts) holds the `ERR_*` errors and validators Node's `events` calls, and its `AbortError`.
The message of the error an `'error'` event with no listener throws quotes the value through
[`util.ts`](util.ts)'s `inspect`, which is Node's only for a string with no single quote, a number but `-0`, a boolean, `null`,
`undefined`, a regular expression, a named function and a short plain object or array; a string holding a single quote, a
`Date`, a `Map` or `Set`, a typed array, a boxed primitive, a symbol, a bigint, a class instance and a cycle are among the
values it writes otherwise. The `events` package stays a dependency for an app that imports it by name (`events/`).

**`crypto` is polyfill-grade, not Orivon-grade**, and an app cannot tell which it is using:
T26 in [`security-model.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/architecture/security-model.md) (A132). Closing that
would be a `src/contracts/` change, not one here.

**[`util.ts`](util.ts) stands on the `util` package, and corrects it** (`d-0074`, Orivon's Rule 6, prefer mature components):
`format`, `inspect` and the `types` predicates are costly to get right by hand. The cost is about
thirty small pure-JS packages in any bundle importing `util`, which is every bundle using
`stream`. The package reads `process.env.NODE_DEBUG` at load, so it needs the `process` global
installed first. What `util.ts` replaces, and why: its header.

**`tty` and `http2` load and refuse by name.** An app has no terminal, so
`tty.isatty()` is false for every descriptor and the stream classes throw what Node throws for a descriptor that is
no terminal (the next paragraph); `http2` carries Node's real
`constants` ([`http2-constants.generated.json`](http2-constants.generated.json), a snapshot of
one Node version), which `http2-wrapper` and `undici` destructure as they evaluate; every
function that needs a session refuses as *not-built*, since `orivon.net` carries no HTTP/2
session, and a client falls back to HTTP/1.1 on the error.

**`tty` has Node's classes, and `process.stdout`, `stderr` and `stdin` become the page's own streams when `stream` loads.**
[`tty.ts`](tty.ts)'s `ReadStream` and `WriteStream` are function constructors over `stream.Duplex`, with the prototype
members Node's have, working on any stream-like object (`getColorDepth` and `hasColors` are Node's own, read against the page's
`process.env`); every constructor throws `ERR_TTY_INIT_FAILED` or `ERR_INVALID_FD`, since a page has no descriptor that is a
terminal. They extend `Duplex`, not Node's `net.Socket`: importing `tty` alone then adds the `stream` module to a bundle, where
`net.Socket` would add the `net` module as well. `globals.ts` may import nothing, so the streams of `process` reach it through
[`process-slots.ts`](process-slots.ts): `stream.ts` registers its `Writable` and `Readable` under `Symbol.for('orivon.process.stream')`
and `util.ts` its `format` under `Symbol.for('orivon.process.util')`. A page that never loads `stream` keeps small stand-in objects, and
one that loads it later gets the same objects turned into streams in place.

**`http2`'s SETTINGS functions are Node's own** ([`http2-settings.ts`](http2-settings.ts)):
`getDefaultSettings`, `getPackedSettings` and `getUnpackedSettings` only read and write the payload of a
SETTINGS frame, so they need no session. Node keeps the settings in one `Uint32Array` that its HTTP/2 library
packs; the same array is kept here, so what Node does with it, such as truncating a fractional value, reading a
`customSettings` id below seven as a position in that array or answering `undefined` for a value the protocol
forbids (an `initialWindowSize` above 2^31 - 1), happens here too.
`polyfills/tests/http2-settings.test.ts` runs Node's own `http2` beside them over seeded inputs.

**`constants` is data from real Node** ([`constants.generated.json`](constants.generated.json), a snapshot of one
Node version, Linux's numbering like `node-errors.ts`): the deprecated flat merge of `os`, `fs` and `crypto`
constants. `graceful-fs` and `random-access-file` read their open flags from it as they evaluate.

**`os` answers as a Linux x64 machine.** [`os.ts`](os.ts) keeps `platform()`, `type()` and `arch()` equal to
`process`'s, and `userInfo()`, `version()` and `machine()` answer fixed placeholders that agree with them (a user
that is not root, with the virtual root as its home). `getPriority()` and `setPriority()` check their arguments as
Node does and keep no priority. `os.constants` and `os.devNull` are Node 24's Linux x64 values, written out as data in
[`os-constants.ts`](os-constants.ts) and built with Node's own attributes, never read from the host.

**`async_hooks` reports what a page can see, and cannot follow an `await`.**
[`async-hooks.ts`](async-hooks.ts) holds `AsyncLocalStorage` and the ids of the running code,
[`async-resource.ts`](async-resource.ts) `AsyncResource`, [`async-hooks-registry.ts`](async-hooks-registry.ts) the
enabled hooks, the id counter, the context a callback runs in and the functions that tell the hooks, and
[`async-hooks-timers.ts`](async-hooks-timers.ts) the wrappers of the page's timer functions. A page has no
per-continuation context, so there is one table of current stores. `AsyncLocalStorage#run` and `enterWith` follow
Node 24's rules over it (`disable` empties the table of the scope it is called in, for every callback scheduled
there); `AsyncResource` captures the table when it is made and restores it in `runInAsyncScope` and `bind`, which answers
Node's function: with a `thisArg` a bound `runInAsyncScope`, and an `asyncResource` accessor that warns DEP0172 once. Neither
class names itself in its body, because a bundler renames such a class (`_AsyncResource`) and the name is Node's.
`createHook` tells `init`, `before`, `after` and `destroy` for an `AsyncResource` and, while a hook holds a callback,
for what `setTimeout`, `setInterval`, `setImmediate`, `process.nextTick` and `queueMicrotask` schedule (a `Timeout`, an
`Immediate`, a `TickObject`, a `Microtask`). The same wrappers carry a store into those callbacks and answer
`executionAsyncId`, `triggerAsyncId` and `executionAsyncResource` inside them.

The wrappers are plain assignments on the global object and on `process`, made only while a hook holds a callback or
an `AsyncLocalStorage` holds a store, never at import. The last disable puts each function back, and only where the
global still holds the wrapper: what another party installed since stays, and the wrapper under it passes every call
through. A function an app took before (`const { setTimeout } = globalThis`) is never seen, nor is a timer scheduled
before the wrappers went on, nor are the shim's own calls on the originals it holds (`globals.ts`), and a `Timeout`
ended by `close()` reports no `destroy`. A native
promise, an `await` and every I/O resource are never reported, `promiseResolve` never fires, and a store does not
follow an `await`, a `.then` or the callback of an event, a fetch, a stream or a worker message. `destroy` reaches the
hooks from a microtask after the call that ended the resource, where Node's comes from a later turn of its loop, and for a
collected `AsyncResource` through a `FinalizationRegistry`. A hook that throws is reported as an uncaught
error ([`../uncaught.ts`](../uncaught.ts)) in a later tick and the operation goes on, where Node ends the process.
`express`'s `on-finished` wraps every response in an `AsyncResource` and needs no more. Provisional: what would
settle the `await` limit is the platform's `AsyncContext`, which no engine ships.

**`perf_hooks` is the page's own `performance`, plus what Node adds to it.** The entry classes and `performance` are the platform's;
`Performance`, `PerformanceObserverEntryList` and `PerformanceResourceTiming` are the platform's classes too. The unit suite runs
under Node and cannot show a Chromium fact, so the last two were measured in headless Chromium 151 on Linux (Electron's own Chromium was not run) and differ
from Node's: their misuse errors carry no `code` and Chromium's message, `list.getEntriesByName(name, null)` answers no entry where Node ignores a null type, a resource
entry's `toJSON` has Chromium's 34 keys where Node has 23, and neither prints as Node's does in `util.inspect`. `createHistogram`
([`perf-histogram.ts`](perf-histogram.ts)) is Node's `RecordableHistogram` over a JavaScript port of the bucket arithmetic of HdrHistogram_c, the
library Node's native histogram is: a value counts in the bucket that keeps `figures` significant digits, `min`, `max`, the percentiles and the
mean read the lowest, highest or middle value of that bucket, and `percentiles` walks the library's percentile iterator (a recorded 123456 reads back as
123519). Counts live in a `Float64Array`, and the arithmetic that can pass 2^53 (the sum behind the mean, which wraps as Node's 64-bit sum does) runs in BigInt, so a histogram as
wide as Node's answers as Node's does. `tests/perf-histogram.test.ts` holds every read, option and argument error to Node's own histogram on seeded corpora. A layout the library
cannot hold (a `lowest` and `figures` that leave no room) throws a `RangeError` where Node ends its process, and a histogram posted to a Worker is refused by the
page's structured clone where Node's arrives as a histogram. `monitorEventLoopDelay` ([`perf-event-loop.ts`](perf-event-loop.ts)) is Node's `ELDHistogram` filled by a
repeating timer that records the time since its last tick in nanoseconds, never keeping the page alive; the engine clamps a page's timers, so it measures the
page's timers and not a loop's. `eventLoopUtilization` is an estimate: the first call starts one low-rate timer whose lateness beyond four milliseconds counts as
active time, the rest of the time since that call as idle, and lateness while the tab is hidden, which is throttling and not work, as idle, so it never reads busier
than the loop was. The timers of both and of `loopStart` are scheduled outside what `async_hooks` tracks: no hook hears them and none captures an `AsyncLocalStorage` store, as Node's libuv timers are neither. The four members Node adds to `performance` ([`perf-timing.ts`](perf-timing.ts)) are defined on the platform's `Performance` class when
`perf_hooks` loads, each only where absent: `timerify` records into its histogram but no platform `PerformanceObserver` receives its `function` entries,
`nodeTiming` reads its milestones from the page's time origin and the time the shim loaded (its `loopStart` is -1 until the first task after its first read has run, so loading `perf_hooks` schedules no timer; `nodeStart` and `v8Start` are 0, and `idleTime` is 0 until `eventLoopUtilization` is first called). `performance.toJSON()` stays Chromium's, `timeOrigin`, `timing` and `navigation`, where Node's answers `nodeTiming`, `timeOrigin` and `eventLoopUtilization`. And `markResourceTiming` asserts as Node does, then adds no entry and answers `undefined`: a page's resource-timing buffer belongs to the browser, and a fetch implementation that calls it when each response body ends (undici does) goes on working.

**`diagnostics_channel` is real JavaScript** ([`diagnostics-channel.ts`](diagnostics-channel.ts)):
one channel per name held by a `WeakRef`, `bindStore`/`runStores` over `AsyncLocalStorage`, and
`tracingChannel`. A subscriber that throws surfaces on the next tick, as in Node.

**The run-time `require` resolves as Node 24 does, in the app's own folder**
([`cjs-loader.ts`](cjs-loader.ts), behind `createRequire` and a forked child's global
`require`). A file is read with the shim's `readFileSync` (so it works on a page as well as in a Worker)
and evaluated by `vm.compileFunction` with `(exports, require, module, __filename, __dirname)`.
That evaluation needs the served CSP's `'unsafe-eval'`, which a page's document and the child
host's document both carry, and a Worker started from a `blob:` URL inherits; where a CSP refuses
it the call fails with a named error, never silently. A bare name is answered from
[`cjs-builtins.ts`](cjs-builtins.ts)'s table, or looked for as Node looks for a package: in the
`node_modules` folders from the requiring file's folder up to the app's root, through each
package's `exports`, `main` and `index`, and failing `MODULE_NOT_FOUND` with Node's message and
`requireStack`: `ws`'s `try { require('bufferutil') }` depends on that code. Nothing outside the
app's own folder is searched, so a package is found there only when something wrote it at run
time. `child_process`, `wasi`, `worker_threads` and `electron` are left out of the table, since
each stands on machinery a loader should not pull into every bundle; `registerBuiltin` adds
one. Every module's `require` shares one cache, keyed by resolved path. Cycles return the partial
exports as Node does, and a module that throws is dropped from the cache.

**Resolution is Node 24's, from its own source, held to Node by comparison**
([`module-resolution.ts`](module-resolution.ts), [`module-esm-resolve.ts`](module-esm-resolve.ts),
[`module-package-json.ts`](module-package-json.ts), [`module-resolve-statics.ts`](module-resolve-statics.ts)).
`_resolveFilename`, `_findPath`, `_resolveLookupPaths`, `_nodeModulePaths`, `_initPaths`, `_pathCache`,
`globalPaths` and `findPackageJSON` follow `lib/internal/modules/cjs/loader.js` and the `exports` and `imports`
resolution it shares with `import`, over the app's own fs; every call between them goes through `Module`, so a function
a library puts on one is the one the others call, and `Module._stat` and `Module._readPackage` are replaceable, with
Node's one experimental warning. The tests of `tests/module-resolve*.test.ts` build one folder tree twice, in a real
temporary folder for Node and in a fake app fs for this code, and each lookup of the corpus must give the same answer,
the same error (class, code, message, `requireStack`, path fields) and the same warnings, and the same
`Module._pathCache` afterwards. What differs on purpose: only the app's own folder is searched (no install prefix, no
home folder, no `NODE_PATH` entry outside it), a request for a `.node` file is answered as written, `package.json` is read
again on each lookup where Node keeps it for the process, the conditions are fixed (`--conditions` has no effect), a file
that a page can only find by reading is read once and handed to the load that follows, and Node's deprecation
DEP0151 (an ES-module `main` read as CommonJS) is not emitted.

**`module` is `Module`, the class a `require` is built on** ([`module.ts`](module.ts)): the default export is the constructor
function itself, as in Node, so `require('module') === require('module').Module`, `new Module(id, parent)` has Node's
fields and `Module.call(this, id, parent)` works for a library that inherits from it. Its static members are assigned
in `module.ts`, one name per line, so a function an app replaces there (`Module._load`,
`Module._resolveFilename`, `Module._extensions['.ts']`) is what every later `require` calls. The class is
[`module-class.ts`](module-class.ts) (`load`, `require`, `_compile`, `parent`, `wrap`, `wrapper`), the order a request is
answered in [`module-load.ts`](module-load.ts) (`_load`, the `.js`, `.json` and `.node` handlers, `createRequire`, `_preloadModules`, `runMain`), where a
request is looked for [`module-resolve.ts`](module-resolve.ts), the evaluation of a file's text
[`cjs-loader.ts`](cjs-loader.ts), and the two points other code hooks into [`module-hooks.ts`](module-hooks.ts):
`resolveWithHooks` and `loadWithHooks` are the identity while nothing is registered, and `observeLoad` calls each function
pushed onto `loadObservers` with a file's name and text just before `_compile` evaluates it. A member Node has and this
package has not built is the generated stand-in of [`generated/module.ts`](generated/module.ts), which refuses by name
when called.

**`module.registerHooks` runs Node's own chain over the loader's two seams** ([`module-customization.ts`](module-customization.ts),
which `resolveWithHooks` and `loadWithHooks` of [`module-hooks.ts`](module-hooks.ts) call). The chain, its context objects, its
validation and its error codes are those of Node 24.11.1's `lib/internal/modules/customization_hooks.js`: hooks run
last-registered first, each holds the one before it as `nextResolve` or `nextLoad`, an answer that does not call it must say
`shortCircuit: true`, and a request keeps the chain it began with when a hook registers or deregisters another while it runs.
A resolve hook sees the request as written, the importer as a `file:` URL (`parentURL`) and the conditions of a `require`
(`require`, `node`, `node-addons`, `module-sync`); a load hook sees the module by URL, its format (from its extension and the
`type` of its package, or what a resolve hook named) and the same conditions, and may answer text or bytes. A builtin is
`node:<id>` to a resolve hook, as in Node. Different: only a `require` that this package's loader serves meets a hook, so a
native `import()` and an ES module graph never do; a load hook is not called for a builtin, where Node calls it with the
format `builtin`; and the loader's resolution takes the request alone, so a hook that passes its own `conditions` on does not
change which file is found. `module.register`, whose asynchronous hooks customise the engine's ES module loader on a thread of
its own, refuses by name and says to use `registerHooks`. `syncBuiltinESMExports()` does nothing and returns `undefined`: the
named exports of a module here are fixed bindings of its own source, so a function patched onto the default object is not what
a later named import names, where Node updates it (`tests/module-hooks.test.ts` shows both).
`tests/module-hooks-chain.test.ts` runs the same hooks and files through Node's `require` and this loader and compares what
each hook was called with and what each mistake throws.

**`module.stripTypeScriptTypes` is Node's wrapper over Node's engine** ([`module-typescript.ts`](module-typescript.ts)):
`amaro` 1.1.4, the version `process.versions.amaro` names, MIT, with the Apache-2.0 `@swc/wasm-typescript` compiled into it.
Its options, argument checks, experimental warning, `ERR_INVALID_TYPESCRIPT_SYNTAX` and `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`
(with the snippet in the stack) are those of `lib/internal/modules/typescript.js`, and the output is byte for byte Node's
(`tests/module-typescript.test.ts`). Amaro builds a 2.6 MB WebAssembly module when it is first required, so the first call
requires it and an import of `module` does not: a bundle holds its 3.5 MB as source (and each Worker's runtime parses it: about
12 ms in Node 24's V8) but builds the engine only in a program that calls the function. Provisional: that first call compiles the module
synchronously, which a page limits by size on its main thread and a Worker does not; a main-thread run in a browser would
settle it.

**`process` is the global, with forwarding named exports** ([`process.ts`](process.ts)): the default
export is the global itself, so a bundled `require('process') === process`. The named function members
forward to the global at call time, and the data members are what the global holds when the module
loads.

**`process.getBuiltinModule`, `binding` and `loadEnvFile` read their data from slots, not imports.** `globals.ts`
installs `process` and may import nothing, so these three look up, at call time, a function set on the realm's
global under `Symbol.for('orivon.process.builtins')`, `'orivon.process.binding'` and `'orivon.process.parseEnv'`.
[`process-lookups.ts`](process-lookups.ts) sets them from [`cjs-builtins.ts`](cjs-builtins.ts)'s registry as that
module loads: a bundle that never loads the registry (nothing in it does a run-time `require`, imports `module`, or
starts a forked child) answers `undefined` for `getBuiltinModule` and `No such module` for `constants`, `util` and
`os`. Which ids are Node's, and the four that need the `node:` prefix, is that file's list, held to the running Node by
`tests/process-builtins.test.ts`. What a module starts and the process should list as pending (`getActiveResourcesInfo`)
is registered under `Symbol.for('orivon.process.resources')`; the shim's own timers need no entry.

**Four members that `express` and `got` reach through their dependencies are answered, not
refused.** `url.Url` is the legacy class (`parseurl` builds one with `new Url()`), `StringDecoder` is
a function that `StringDecoder.call(this, encoding)` can extend (`iconv-lite` does, for every body
`body-parser` reads), `buffer.isUtf8` and `isAscii` exist (`ws` prefers them, and destructuring a
refusing stand-in would have made it pick one that throws), and `util.types.isProxy` returns false,
since a Proxy cannot be told from its target in userland (a request timer asks it of every socket).

**`path.posix` and `path.win32` are Node's own code.** [`path-node.ts`](path-node.ts) holds the `posix` and `win32`
objects of Node 24.11.1's `lib/path.js`, sharing its `normalizeString`, `_format` and validators, with its primordials
written as the methods they call and its validators as [`../arg-errors.ts`](../arg-errors.ts)'s errors, so each answer
and each error is Node's, and so are the functions' names and lengths; Node's copyright and permission notice stay at its
top. The guest is POSIX, so `posix.resolve` reads `process.cwd()` as it is, and `win32.resolve` reads it as a POSIX path and
rewrites its slashes, as Node does on a POSIX host. `matchesGlob` ([`path-glob.ts`](path-glob.ts)) is `minimatch` called
with the options of Node's `lib/internal/fs/glob.js`, which is case-sensitive here because Node turns case folding on
only for a macOS or Windows host and the guest is Linux. `_makeLong` is `toNamespacedPath`, which answers the path
unchanged on POSIX. [`path.ts`](path.ts) wraps `posix` as the module's default export, with `posix` and `win32.posix`
pointing back at it. The tests hold each flavour to the calls Node's own `test-path-*.js` make
(`tests/path-posix-cases.ts`, `tests/path-win32-cases.ts`) and, on Node 24.11.1 on Linux, to Node beside it over generated
paths and over every kind of value that is no path.

**The names Node gives to a module it already has are the same object.** [`assert-strict.ts`](assert-strict.ts) is
`assert.strict` itself, [`path-win32.ts`](path-win32.ts) is `path.win32`, and [`sys.ts`](sys.ts) is `util`, each with
its members as named exports, so `require('assert/strict') === require('assert').strict` holds as in Node. `assert.strict`
lacks five members Node has (`Assert`, `CallTracker`, `doesNotMatch`, `ifError`, `partialDeepStrictEqual`): the module
sets each on the function as the refusal the generated stand-in is, unless the function has it, so a bundle that asks
the runtime for the module reads what a bundle that carries it reads. Node prints a deprecation warning when a file
outside `node_modules` requires `sys` (DEP0025) or `punycode` (DEP0040); these modules are evaluated as an app loads,
whoever asks, so they print nothing, and their rows in `support.json` say so.

**`punycode`, `stream/consumers` and `node:sea` are Node's own code.** [`punycode.ts`](punycode.ts) is `lib/punycode.js`
(punycode.js 2.1.0, with its MIT notice) with types added; [`stream-consumers.ts`](stream-consumers.ts) is
`lib/stream/consumers.js` over the engine's `Blob` and a streaming `TextDecoder`, which headless Chromium answers as Node
does for every case measured, and whose `buffer` is the shim's `Buffer`; [`sea.ts`](sea.ts) answers outside a single
executable application, where `isSea()` is false and the four asset functions check their arguments and then throw
`ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION`. `sea` has no bare name: it is `node:sea` only. [`stream-web.ts`](stream-web.ts)
holds the 17 classes of `stream/web` as the engine's own globals, so a stream built from the module is an instance of the
global class; a class the engine lacks refuses by name when used. The modules called by their legacy names
(`_http_*`, `_stream_*`, `_tls_*`) are in [`legacy/`](legacy/README.md).

**`events`' statics are Node's, over the emitter of [`events-emitter.ts`](events-emitter.ts).** [`events.ts`](events.ts)
assembles the module, which is `EventEmitter` itself: `on` ([`events-on.ts`](events-on.ts), the async iterator with its
queue, watermarks, close events and `signal`), `addAbortListener` ([`events-abort.ts`](events-abort.ts)),
`getEventListeners`, `getMaxListeners` and `setMaxListeners` ([`events-listeners.ts`](events-listeners.ts)),
`EventEmitterAsyncResource` ([`events-async-resource.ts`](events-async-resource.ts), built on first read over the shim's
`AsyncResource`), and the statics the emitter reads as it runs: `errorMonitor`, the `captureRejections` accessor on the
function (Node's, over the prototype's `kCapture`), `captureRejectionSymbol` and `usingDomains`. The argument errors are
Node's, from [`events-validate.ts`](events-validate.ts). Three things a page cannot do, and what is done instead: a
platform `EventTarget` keeps its listeners out of reach, so `getEventListeners` answers `[]` for one and `setMaxListeners`
keeps the count under Node's own symbol without ever warning; the listener of `addAbortListener`, of `on`'s `signal`
and of `once`'s `signal` (on any emitter) is an ordinary `abort` listener, and `once`'s on an `EventTarget` an ordinary event listener,
which an earlier listener's `stopImmediatePropagation()` can stop, and a `once` so stopped never settles; and
`EventEmitterAsyncResource` has the shim's async ids. [`tests/events-statics.test.ts`](tests/events-statics.test.ts) runs
each beside `node:events`.

**`util`'s MIME types, diff, dotenv parser and call sites are Node's code or Node's grammar, held to Node.**
[`util-mime.ts`](util-mime.ts) is `MIMEType` and `MIMEParams` of `lib/internal/mime.js` (the WHATWG MIME Sniffing parser, with
the parameters parsed on first use), [`myers-diff.ts`](myers-diff.ts) is `lib/internal/assert/myers_diff.js` (`myersDiff`,
`printMyersDiff`, `printSimpleMyersDiff`: `util.diff` in [`util-diff.ts`](util-diff.ts) and `assert`'s messages share it),
and [`dotenv.ts`](dotenv.ts) is Node's C++ dotenv grammar (`util.parseEnv`, and what `process.loadEnvFile` reads) written as
the same steps over one string, quirks included. Each is tested against `node:util` beside it over hand-written and seeded
inputs. [`util-call-sites.ts`](util-call-sites.ts) is the one that cannot match: `getCallSites` parses the text of the page's
own V8 stack, so positions are the bundle's and no more frames come back than the page's `Error.stackTraceLimit`, which it
never changes; the test parses the real stack text of a child `node` and compares it with Node's own answer for each kind of
frame. Its `setTraceSigInt` keeps nothing, and reads `isMainThread` from the registered symbol of
[`../worker/symbols.ts`](../worker/symbols.ts), a leaf module, rather than importing `worker-threads.ts`.

**`readline`'s key reader, cursor functions and history manager are Node's own code**, each file a port of one of Node
24.11.1's `internal/readline/*` and `internal/repl/history` with its notice at the top and its primordials written as the
methods they call. [`readline-utils.ts`](readline-utils.ts) has `CSI`, the `emitKeys` generator that turns characters into
`keypress` events, and the character-length and string helpers; [`readline-callbacks.ts`](readline-callbacks.ts) has
`cursorTo`, `moveCursor`, `clearLine` and `clearScreenDown`; [`readline-keypress.ts`](readline-keypress.ts) has
`emitKeypressEvents`; [`readline-history.ts`](readline-history.ts) has `ReplHistory`, whose history file is kept over the shim's
own `fs` and only when the caller asks for one. [`readline-symbols.ts`](readline-symbols.ts) holds the property the key reader
writes on the interface it feeds. `getStringWidth` and `stripVTControlCharacters` come from [`string-width.ts`](string-width.ts),
which is [`util-inspect-width.ts`](util-inspect-width.ts): Node's ICU build answers by Unicode property, which a page cannot
call, so the width of each code point is read from [`util-inspect-width-table.ts`](util-inspect-width-table.ts), a list of
ranges that `tests/support/width-table.ts` reads out of the Node that runs it. Node counts a string as the sum of its code
points' widths (a regional-indicator pair is 4, a joined family of emoji the sum of its members), so no sequence rule is
needed on top of the table. `tests/readline-leaves.test.ts` and `tests/string-width.test.ts` run Node's own functions beside
them: on every code point, on seeded random sequences, and on every escape sequence of the key table whole, byte by byte
and cut at seeded places.

**`readline.Interface` is Node's, in three layers.** [`readline-interface.ts`](readline-interface.ts) holds the port of Node
24.11.1's `lib/internal/readline/interface.js` and the legacy wrapper of `lib/readline.js`, with its primordials written as
the methods they call, its argument errors from [`events-validate.ts`](events-validate.ts) and Node's notice at its top.
`InterfaceConstructor` is a plain function, so `repl` can call it as `Interface.call(this, ...)`; the class `Interface`
that `readline/promises` extends sits on it and holds the symbol-keyed methods (`kTtyWrite`, `kRefreshLine`,
`kTabCompleter`, ...) with Node's async completer; the exported `Interface` is the function a program calls with or without
`new`, which carries the 22 underscore methods (`_ttyWrite`, `_refreshLine`, `_insertString`, ...), the 8 underscore accessors
over the symbol-keyed fields (`_prompt`, `_line_buffer`, `_sawKeyPress`, ...) and a completer that takes a callback. `Interface.name` is set outright, because a bundler renames a class
expression that shadows its binding. The line iterator is `events.on` with the `kFirstEventParam` option of Node's
`events`, which yields the line, not an array of arguments. The history manager, key table, width function and keypress
decoder are the leaf files beside it ([`readline-history.ts`](readline-history.ts), [`readline-utils.ts`](readline-utils.ts),
[`string-width.ts`](string-width.ts), [`readline-keypress.ts`](readline-keypress.ts)). Nothing is built and no listener is
installed when the module loads. [`tests/readline-interface.test.ts`](tests/readline-interface.test.ts) and
[`tests/readline-terminal.test.ts`](tests/readline-terminal.test.ts) run each scenario on `node:readline` and on this module
over a pair of `PassThrough` streams ([`tests/readline-support.ts`](tests/readline-support.ts)) and require the same output
writes, events, cursor positions and errors; the terminal test includes a corpus of wide, combining and emoji strings and a
seeded random sample of 2,000.

**`readline/promises` is Node's, over that interface.** [`readline-promises.ts`](readline-promises.ts) ports `lib/readline/promises.js`
and `lib/internal/readline/promises.js`: the `Interface` whose `question` returns a promise (settled by the answer, or rejected
with an `AbortError` when its `signal` fires or Ctrl+C is typed in a terminal), `Readline`, which keeps cursor and clearing
writes until `commit()` and drops them on `rollback()`, and `createInterface`. `readline.promises` is the same object as
`require('readline/promises')`. `Readline` checks its stream with Node's own `isWritable`,
written there over the symbols `readable-stream` and Node's streams share, so it does not depend on the page's `stream`. [`tests/readline-promises.test.ts`](tests/readline-promises.test.ts)
runs every case on `node:readline/promises` and on this module and requires equal writes, results and whole errors.

**`module`'s source maps and compile cache.** `SourceMap` ([`module-source-map.ts`](module-source-map.ts)) is Node
24.11.1's class (`lib/internal/source_map/source_map.js`) with its primordials written as the methods they call: the
parser, `findEntry`, `findOrigin`, index maps with `sections` and the base64 VLQ decoder are Node's own, so each answer
and each error of a bad payload is Node's; the V8 and Blink notices of that file stay at its top.
`setSourceMapsSupport` and `getSourceMapsSupport` ([`module-source-maps.ts`](module-source-maps.ts)) keep Node's one
flag as a frozen object with no prototype, checked as Node checks it, in a file of its own so that
`process.sourceMapsEnabled` and `process.setSourceMapsEnabled` can read and write the same flag. `findSourceMap`
([`module-find-source-map.ts`](module-find-source-map.ts)) sees only a file the shim's loader evaluated while the flag
was on: the loader hands each file to `observeSourceMap`, which reads its last `//# sourceMappingURL=` (a data URL, or a
file beside it in the app's own fs; a file under `node_modules` only with `nodeModules`) and its `//# sourceURL=`.
Node takes both from the engine's own scan of the script, which never reads a string; here they are found by pattern
with the engine's rules for a value, and a `//#` after code inside a string or a comment on its line is skipped, so
only one inside a template literal or a block comment that spans lines is taken for a comment. `generatedCode` is kept
and does nothing, since code a page passes to `eval` is never seen, the page's own bundle and ES modules never reach the
loader, and `error.stack` is never rewritten. The compile cache ([`module-compile-cache.ts`](module-compile-cache.ts))
answers as Node does with the cache switched off: a page has no code cache, so `enableCompileCache()` reports
`DISABLED`, `getCompileCacheDir()` is `undefined` and `flushCompileCache()` has nothing to write, each with Node's
argument checks. `module.constants` is Node's `{ compileCacheStatus }`.
`tests/module-source-map.test.ts`, `module-source-maps.test.ts`, `module-find-source-map.test.ts` and
`module-compile-cache.test.ts` run Node beside each (the flag and the cache in a child process, since turning source
maps on changes how Node writes its own errors).

**`domain` is Node's `lib/domain.js`, installed by the first `Domain`.** [`domain.ts`](domain.ts) is the module with its
primordials written as the methods they call. Evaluating it does nothing, because the shared runtime evaluates every module as
every app starts: the `async_hooks` hook that follows asynchronous work, the capture callback, the `EventEmitter.usingDomains`
flag, the replacement of `EventEmitter.init` and `emit`, the `process.domain` accessor and the `newListener` handler on
`process` all come when the first `Domain` is made, so an app that never makes one pays nothing. Implicit binding is that hook,
so a domain follows an `AsyncResource`, a timer, an immediate, a tick and a microtask, and never a native promise's
continuation, an `await` or an I/O callback. Node tells `after` only when a timer's, a tick's or an immediate's callback
returns, so the domain is still entered when `process._fatalException` takes an error the callback threw; the page's hooks tell
`after` as the callback unwinds, which would leave the domain first. The `after` that leaves a domain therefore keeps the stack
it left and the capture callback, and the error, if one comes straight after, puts that stack back before the domain's handler
runs; the next hook event or the end of the microtask drops it. Only a timer, an immediate, a tick and a microtask do that: an
`AsyncResource` scope tells `after` from a `finally` in Node as well, so an error thrown inside one is not the domain's. A
timer's callback that throws is the page's own uncaught error and never reaches `process._fatalException`, so no domain hears
it; the page's `error` event, which `install` listens for, ends the domains such a throw left entered, as Node's
`_errorHandler` does for every uncaught error. [`tests/domain.test.ts`](tests/domain.test.ts) runs each scenario in a page and in a Node beside it,
[`tests/domain-page-error.test.ts`](tests/domain-page-error.test.ts) holds the page's `error` event to ending a domain, and
[`tests/domain-inert.test.ts`](tests/domain-inert.test.ts) holds the evaluation to changing nothing.
