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
`randomInt`) and [`../virtual-root.ts`](../virtual-root.ts)
(`os.ts`'s `homedir()`/`tmpdir()`); `module.ts` also on [`../addon/`](../addon/), which installs
`process.dlopen` when it loads, and on [`../module-map.ts`](../module-map.ts) for
`builtinModules`; `worker-threads.ts` also on [`../child-process/`](../child-process/)'s
`thread.ts` for `Worker` and [`../worker/`](../worker/)'s `node-port.ts` (the Node-shaped
`MessagePort`) and `runtime-thread.ts` (the registered symbol a thread's own copy of this module
reads).

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README's "What it must never import".

## Design notes

**A package-backed module is a local wrapper, except `events`.** A wrapper re-exports
its package by name and wraps the default export with `module-proxy.ts`'s `nodeModule`, so a
member the package lacks refuses by name. It imports its package by a name the alias map does not
match (`'buffer/'`, `'crypto-browserify'`), never by the specifier it stands for, which would resolve
back to itself. `stream` and `events` keep the package's own object as their default: apps subclass
them and compare them by identity, and a `Proxy` default would make `EventEmitter` differ from
`EventEmitter.EventEmitter`. So a member they lack reads `undefined`. `events` is the package itself;
[`stream.ts`](stream.ts) is a wrapper only to give `Readable.from` a body
([`stream-from.ts`](stream-from.ts), to Node 24's measured behaviour), since readable-stream's browser
build has a stub there that throws. It sets it on the package's own class, so every caller of the
package, the shim's own modules included, has it.

**`crypto` is polyfill-grade, not Orivon-grade**, and an app cannot tell which it is using:
T26 in [`security-model.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/architecture/security-model.md) (A132). Closing that
would be a `src/contracts/` change, not one here.

**[`util.ts`](util.ts) stands on the `util` package, and corrects it** (`d-0074`, Orivon's Rule 6, prefer mature components):
`format`, `inspect` and the `types` predicates are costly to get right by hand. The cost is about
thirty small pure-JS packages in any bundle importing `util`, which is every bundle using
`stream`. The package reads `process.env.NODE_DEBUG` at load, so it needs the `process` global
installed first. What `util.ts` replaces, and why: its header.

**`tty`, `readline` and `http2` load and refuse by name.** An app has no terminal, so
`tty.isatty()` is false for every descriptor and the stream classes refuse as *not-applicable*;
`readline` has no member yet and each refuses as *unimplemented*. `http2` carries Node's real
`constants` ([`http2-constants.generated.json`](http2-constants.generated.json), a snapshot of
one Node version), which `http2-wrapper` and `undici` destructure as they evaluate; every
function that needs a session refuses as *not-built*, since `orivon.net` carries no HTTP/2
session, and a client falls back to HTTP/1.1 on the error.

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

**`async_hooks` cannot follow an `await`.** A page has no per-continuation context, so
[`async-hooks.ts`](async-hooks.ts) keeps one table of current stores. `AsyncLocalStorage#run`
sets its store for the synchronous run of the callback, and `AsyncResource` captures the table
when it is made and restores it in `runInAsyncScope` and `bind`: a callback bound inside `run`
sees the store when it is called later, and a continuation after `await` or a timer that nothing
bound sees `undefined`. `createHook` returns a hook that never fires, since no resource is
reported; `express`'s `on-finished` wraps every response in an `AsyncResource` and needs no
more. Provisional: what would settle it is the platform's `AsyncContext`, which no engine ships.

**`diagnostics_channel` is real JavaScript** ([`diagnostics-channel.ts`](diagnostics-channel.ts)):
one channel per name held by a `WeakRef`, `bindStore`/`runStores` over `AsyncLocalStorage`, and
`tracingChannel`. A subscriber that throws surfaces on the next tick, as in Node.

**The run-time `require` resolves as Node 24 does, in the app's own folder**
([`cjs-loader.ts`](cjs-loader.ts), behind `createRequire` and a forked child's global
`require`). A file is read with the shim's `readFileSync` (so it works on a page as well as in a Worker)
and evaluated as a function expression in `Module.wrapper`'s text, with `(exports, require, module, __filename, __dirname)`,
the head on the file's first line so that a stack frame names the file's own line.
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
