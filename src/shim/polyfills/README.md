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
(`os.ts`'s `homedir()`/`tmpdir()`) and [`../untransferable.ts`](../untransferable.ts) (the pool of `buffer-node.ts`, and the marks of `worker-threads.ts`); `module.ts` also on [`../addon/`](../addon/), which installs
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
`EventEmitter.EventEmitter`. So a member they lack reads `undefined`. `events` is the package itself.
[`stream.ts`](stream.ts) is readable-stream 4 (Node 18's streams), corrected on the package's own objects to what Node
24.11.1 has, so every caller of the package, the shim's own modules included, sees it: the page's `process` for the
package's callbacks and its `pipe`, and the shim's `string_decoder` for `setEncoding` (the bundler plugin resolves the
`process/` and `string_decoder/` the package asks for to the shim's own modules; the npm `process` package waits for a
timer and the npm `string_decoder` refuses `base64url`), a 64 KiB default buffer, `Readable.from`
([`stream-from.ts`](stream-from.ts)), `duplexPair` ([`stream-duplex-pair.ts`](stream-duplex-pair.ts)), `fromWeb` and
`toWeb` over the platform's web streams ([`stream-web.ts`](stream-web.ts)), the `Symbol.asyncDispose` methods,
`_isArrayBufferView`, and `_isUint8Array` and `_uint8ArrayToBuffer` as Node's (the typed array's tag decides, so another
realm's array is one). `stream/promises` is the package's `promises` object, the same object as `stream.promises`.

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

**`zlib`'s Brotli and Zstd members are Node's classes over the reference libraries.** [`zlib-base.ts`](zlib-base.ts) is Node's
`ZlibBase`, ported as a function constructor over the page's `stream`: it validates the options and the flush levels, runs
the write loop against a handle with the binding's surface, and has `flush`, `close`, `reset` and the one-shot helpers. It knows no codec.
[`brotli.ts`](brotli.ts) adds `Brotli`, `BrotliCompress` and `BrotliDecompress` with Node's parameter checks and the eight
exports, over the engine of [`../brotli/`](../brotli/README.md); [`../zstd/zstd.ts`](../zstd/zstd.ts) does the same for the
eight Zstd exports, over the engine of [`../zstd/`](../zstd/README.md). [`zlib-constants.ts`](zlib-constants.ts) holds
`zlib.constants` and the flat names beside it, and [`zlib-crc32.ts`](zlib-crc32.ts) `crc32`. The other members of `zlib` stay on browserify-zlib.

**`Buffer` is the `buffer` package's class with Node's members put on it.** [`buffer-node.ts`](buffer-node.ts)'s
`installNodeBuffer` replaces, on the class and its prototype, every static and prototype method of Node 24's
`lib/buffer.js` (the pool of 8 KiB that `from(string)`, `from(array)` and `allocUnsafe` cut slices from, `fill`, `indexOf`,
`compare`, `copy`, `toString` with its clamping of `start` and `end`, the `<encoding>Slice` and `<encoding>Write`
methods, `Symbol.species` answering a `Buffer`). The native binding Node calls is plain JavaScript here: the search, the
compare, the fill and the copy are written to Node's own rules, down to a UTF-16 search for a buffer that answers the
unit boundary below an odd length where it should answer -1. The seven encodings, `base64url` among them, are
[`buffer-encodings.ts`](buffer-encodings.ts); the integer and float accessors are [`buffer-numbers.ts`](buffer-numbers.ts), built
from the steps of Node's `lib/internal/buffer.js` so an out-of-range value, a non-integer offset and a missing `byteLength`
fail with the same error; the argument errors and validators are [`buffer-errors.ts`](buffer-errors.ts). It runs once per
class, so the page's own `Buffer` global (a separate evaluation of the package) and the frame's get it as the shim's
`require('buffer').Buffer` does, and a buffer made before keeps working. What the class keeps of the package is what an
app already reaches: `_isBuffer`, `TYPED_ARRAY_SUPPORT`, an `isBuffer` that reads `_isBuffer` (so it holds across the page's
realms), `parent` and `offset`, and the call form `Buffer(...)`. `util.inspect` of a buffer with extra properties shows them in
full only when the inspector passes itself as the third argument, as Node's does. `buffer.constants`, `kMaxLength` and
`kStringMaxLength` are Node's numbers (2^53 - 1, and V8's 536870888); an allocation larger than the engine can
make fails with the engine's own error. A lone surrogate inside a string searched for makes Node 24.11.1 abort, so the tests never
search for one.

**`buffer.transcode` is Node's function over the platform's decoders** ([`buffer-transcode.ts`](buffer-transcode.ts)):
the four encodings Node's ICU converts between (`utf8`, `ucs2`/`utf16le`, `latin1`/`binary`, `ascii`), with each pair
answering as Node 24.11.1 does: `utf8` to `ucs2` and `ucs2` to `utf8` refuse a malformed input (`U_INVALID_CHAR_FOUND`),
`latin1` and `ascii` to `ucs2` widen each byte, and every other pair substitutes U+FFFD for what the source cannot decode
and `?` for what a single-byte target cannot hold, or nothing for a default-ignorable code point. An encoding Node has no
converter for (`hex`, `base64`) is `U_ILLEGAL_ARGUMENT_ERROR`. The tests hold it to Node beside it over random byte
strings and every one-byte and two-byte input.

**`buffer.resolveObjectURL` reads the page's `blob:` URLs through a synchronous request**
([`buffer-object-url.ts`](buffer-object-url.ts)): a page has no table of its object URLs, and `fetch` answers later, so
the one call that answers within the call is a synchronous `XMLHttpRequest`. A Window reads the bytes as
`x-user-defined` text, since it refuses a binary response type to a synchronous request; a Worker asks for an
`ArrayBuffer`. A URL the platform cannot read answers `undefined`, as Node does for a URL it does not know.
