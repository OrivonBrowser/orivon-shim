# `src/shim/polyfills/`: the core polyfills

**What lives here.** The modules a dependency graph needs just to *evaluate*, independent of any
capability: wrappers over the `buffer`, `crypto`, `os`, `path`, `stream`, `util` and `zlib` packages, and
hand-written `assert`, `querystring`, `string_decoder`, `timers`, `url` and `stream/promises`,
`module` (`createRequire`: a native addon's `.node` path over [`../addon/`](../addon/), and any other file through [`cjs-loader.ts`](cjs-loader.ts)),
`worker_threads` (`Worker` over [`../child-process/`](../child-process/)'s Web Worker runtime,
`isMainThread`/`parentPort`/`workerData` read at evaluation time) and `vm`
(code run in the page's own realm, and contexts that are a scope in front of it), and the modules a server's dependency graph asks for as it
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
`tty.isatty()` is false for every descriptor and the stream classes throw what Node throws for a descriptor that is
no terminal (the next paragraph); `readline` has no member yet and each refuses as *unimplemented*. `http2` carries Node's real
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

**The run-time `require` reads files and names builtins; it never searches `node_modules`**
([`cjs-loader.ts`](cjs-loader.ts), behind `createRequire` and a forked child's global
`require`). A relative or absolute path loads through the exact name, `.js`, `.cjs`, `.json` and
`/index.js`, read with the shim's `readFileSync` (so it works on a page as well as in a Worker)
and evaluated by `vm.compileFunction` with `(exports, require, module, __filename, __dirname)`.
That evaluation needs the served CSP's `'unsafe-eval'`, which a page's document and the child
host's document both carry, and a Worker started from a `blob:` URL inherits; where a CSP refuses
it the call fails with a named error, never silently. A bare name is answered from
[`cjs-builtins.ts`](cjs-builtins.ts)'s table, or fails `MODULE_NOT_FOUND` with a message that says
there is no `node_modules` resolution: `ws`'s `try { require('bufferutil') }` depends on that
code. `child_process`, `wasi`, `worker_threads` and `electron` are left out of the table, since
each stands on machinery a loader should not pull into every bundle; `registerBuiltin` adds
one. Every module's `require` shares one cache, keyed by resolved path. Cycles return the partial
exports as Node does, and a module that throws is dropped from the cache. Provisional: package
resolution would settle whether a `node_modules` directory ever appears in an app's own fs.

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

**A `vm` context is a scope in front of the page's realm, not a second realm, and not a security boundary.**
[`vm-context.ts`](vm-context.ts) keeps a registry of the objects `createContext` made contexts and the engine that runs
code in one: a script runs as a direct `eval` inside two `with` statements ([`vm-scope.ts`](vm-scope.ts)), the first over a
proxy of the sandbox (so `this`, `globalThis` and a free name all read and write it) and the second over a guard that
answers for a name that is a property of the page's global: it reads as `undefined` there (Node throws ReferenceError), and an undeclared assignment creates a property of the sandbox. A top-level `let`, `const` or `class` of a page script is found by name, since it is no property of the global.
`acorn` ([`vm-source.ts`](vm-source.ts)) reads each script once: `var` and function declarations end on the sandbox
(the functions through a second evaluation of their text alone, so they exist before the script runs), `let`, `const` and
`class` bindings stay in the context for later scripts through closures made beside the declaration, and a dynamic
`import()` is renamed to the engine's own handler. Every change to the text keeps the line breaks and every character
before it where it was, except that a `let`, `const` or `class` declaration is followed by a call that records it, which
moves the rest of its line, so a stack frame names the line the caller wrote. The intrinsics are the page's own, so the
code can reach the page and `orivon` (`({}).constructor.constructor('return globalThis')()`), and `[] instanceof Array`
holds inside; a context's `console` has Node's method names and prints nothing. The row of `support.json` says what else
differs. `Script#createCachedData` returns the shim's own marker and the source's length, not engine data. The entry
points the rest of the module builds on are `contextRecordOf`, `evaluateIn`, `functionIn` and `scopeOf`;
[`vm-script.ts`](vm-script.ts) holds `Script` and the calls that run one, [`vm-options.ts`](vm-options.ts) checks the
options as Node does, and [`vm.ts`](vm.ts) assembles the module. `tests/vm-context.test.ts` runs the same cases on Node's
`vm` and the shim's and asserts the differences by name.

**`vm.compileFunction`, `vm.measureMemory` and `vm.constants` sit beside the context engine.**
[`vm-function.ts`](vm-function.ts) makes the function as an anonymous function expression, so `toString()` and `name` are
Node's, after `new Function` has read the parameters and the body on their own (the engine's own syntax error, and no body
that closes the wrapper); a `parsingContext` evaluates that text through `evaluateIn`, and `contextExtensions` become one `with`
layer each, the last innermost, in front of the parameters. [`vm-memory.ts`](vm-memory.ts) answers `measureMemory` from
`performance.measureUserAgentSpecificMemory()` or Chromium's `performance.memory`, the page's numbers and never a context's.
[`vm-constants.ts`](vm-constants.ts) holds the two symbols and the frozen object that `vm.constants` is. The tests
`tests/vm-function.test.ts`, `tests/vm-memory.test.ts` and `tests/vm-constants.test.ts` run Node's `vm` beside the shim's.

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

**`worker_threads.moveMessagePortToContext` is a port of a context over the channel of another.**
[`vm-port.ts`](vm-port.ts) takes the channel of the port with `detach()` ([`../worker/node-port.ts`](../worker/node-port.ts)) and
returns what Node's native port is: no emitter and no event target, `postMessage`, `start`, `close`, `ref`, `unref` and
`hasRef` only, delivering by calling its own `onmessage` after `start()` with an event of `data`, `target`, `type` and
`ports`. It asks whether an object is a context through [`vm-registry.ts`](vm-registry.ts), which `vm.ts` fills as it loads,
so `worker_threads` (and with it every thread's runtime) does not carry the context engine and its parser. A port in a
message reaches the context's code as a port of the context at any depth a structured clone enters, and `port.constructor`
refuses every call, as Node's does, so a script cannot make a port out of an object. The tests
`tests/vm-port.test.ts` run Node's `worker_threads` and `vm` beside the shim's and assert the differences by name.
