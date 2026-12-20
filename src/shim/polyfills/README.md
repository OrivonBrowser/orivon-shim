# `src/shim/polyfills/`: the core polyfills

**What lives here.** The modules a dependency graph needs just to *evaluate*, independent of any
capability: wrappers over the `buffer`, `crypto`, `os`, `path`, `stream`, `util` and `zlib` packages, and
hand-written `assert`, `querystring`, `string_decoder`, `timers`, `url` and `stream/promises`,
`module` (`createRequire`: a native addon's `.node` path over [`../addon/`](../addon/), and any other file through [`cjs-loader.ts`](cjs-loader.ts)),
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
`tty.isatty()` is false for every descriptor and the stream classes refuse as *not-applicable*.
`http2` carries Node's real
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
seeded random sample of 2,000. One key is not Node's: Ctrl+Z with no `'SIGTSTP'` listener does nothing, as in Node on Windows,
where Node on Linux and macOS leaves raw mode and stops its process until `SIGCONT`, which a page cannot do to itself. The
test runs Node's interface with `process.platform` set to `win32` beside this one, and `support.json` files
`Interface` and `createInterface`, in both modules, as `different`.

**`readline/promises` is Node's, over that interface.** [`readline-promises.ts`](readline-promises.ts) ports `lib/readline/promises.js`
and `lib/internal/readline/promises.js`: the `Interface` whose `question` returns a promise (settled by the answer, or rejected
with an `AbortError` when its `signal` fires or Ctrl+C is typed in a terminal), `Readline`, which keeps cursor and clearing
writes until `commit()` and drops them on `rollback()`, and `createInterface`. `readline.promises` is the same object as
`require('readline/promises')`. `Readline` checks its stream with Node's own `isWritable`,
written there over the symbols `readable-stream` and Node's streams share, so it does not depend on the page's `stream`. [`tests/readline-promises.test.ts`](tests/readline-promises.test.ts)
runs every case on `node:readline/promises` and on this module and requires equal writes, results and whole errors.
Its `Interface` and `createInterface` share their names with the two in `readline-interface.ts`, and a bundle built without
`keepNames` renames one of each pair (`Interface2`), so each file sets `name` outright, and
[`../bundler/tests/readline-names.test.ts`](../bundler/tests/readline-names.test.ts) bundles both modules through the plugin
and compares the name of every function and class they export with Node's.
