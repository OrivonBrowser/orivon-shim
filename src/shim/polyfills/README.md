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
the `types` predicates are costly to get right by hand, and `isArray`, `_extend` and the legacy `is*` helpers are the package's
own. `inspect`, `format`, `callbackify`, `deprecate` and the rest of what Node's `util` does are Node's own code, in the files
named below. The cost is about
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

**`util.inspect`, `format`, `formatWithOptions`, `stripVTControlCharacters`, `styleText` and `debuglog` are Node 24.11.1's own
code.** [`util-inspect.ts`](util-inspect.ts) is `lib/internal/util/inspect.js` and [`util-format.ts`](util-format.ts) its
`format`; [`util-inspect-width.ts`](util-inspect-width.ts) measures a string's columns by a table read from Node's ICU
([`util-inspect-width-table.ts`](util-inspect-width-table.ts), checked code point by code point in
`tests/util-inspect-width.test.ts`); [`util-style.ts`](util-style.ts) and [`util-debuglog.ts`](util-debuglog.ts) are
`styleText` and `debuglog`, which write to `process.stderr` and read `NODE_DEBUG` once, when the module loads, as Node does
at start. Node's primordials are the intrinsics of [`util-primordials.ts`](util-primordials.ts), taken when it loads (every
pattern is hardened as Node's `hardenRegExp` does, and `SafeMap` and `SafeSet` keep the methods of load time), so an app that
replaces `Array.prototype.push`, `RegExp.prototype.exec` or `Map.prototype.get` afterwards changes no answer
(`tests/util-inspect-tamper.test.ts` breaks each in turn). `internalBinding('util')` is
[`util-inspect-bindings.ts`](util-inspect-bindings.ts), whose header lists the four answers a script cannot read.
`tests/util-inspect-limits.test.ts` pins each: a Promise always prints
`<pending>`, a live Proxy is read through its traps (and `showProxy` prints its target), a Map or Set iterator and a
WeakMap or WeakSet print `<items unknown>`, and an object a class made, whose prototype was removed, is named `Object`.
The platform's own `URL` and `URLSearchParams` carry no Node `inspect.custom`, so `util-inspect.ts` holds Node's two
inspectors for them, written over their public accessors and `forEach` (`tests/util-inspect-url.test.ts`). Every other
platform class prints as the engine shows it (`Blob {}`, `Event { isTrusted: [Getter] }`): the `inspect` row of
`src/shim/support.json` lists them. `tests/util-inspect.test.ts` and `tests/util-format.test.ts` hold the port to `node:util` over the corpus of
`tests/util-inspect-cases.ts`, in 24 sets of options. No package stands under the engine: `node-inspect-extracted` prints what Node prints for 4,683 of that corpus's 4,872
cases, the port for all 4,872.

**`util`'s MIME types, diff, dotenv parser and call sites are Node's code or Node's grammar, held to Node.**
[`util-mime.ts`](util-mime.ts) is `MIMEType` and `MIMEParams` of `lib/internal/mime.js` (the WHATWG MIME Sniffing parser, with
the parameters parsed on first use), [`myers-diff.ts`](myers-diff.ts) is `lib/internal/assert/myers_diff.js` (`myersDiff`,
`printMyersDiff`, `printSimpleMyersDiff`: `util.diff` in [`util-diff.ts`](util-diff.ts) is built on it),
and [`dotenv.ts`](dotenv.ts) is Node's C++ dotenv grammar (`util.parseEnv`) written as
the same steps over one string, quirks included. Each is tested against `node:util` beside it over hand-written and seeded
inputs. [`util-call-sites.ts`](util-call-sites.ts) is the one that cannot match: `getCallSites` parses the text of the page's
own V8 stack, so positions are the bundle's and no more frames come back than the page's `Error.stackTraceLimit`, which it
never changes; the test parses the real stack text of a child `node` and compares it with Node's own answer for each kind of
frame. Its `setTraceSigInt` keeps nothing, and reads `isMainThread` from the registered symbol of
[`../worker/symbols.ts`](../worker/symbols.ts), a leaf module, rather than importing `worker-threads.ts`.

**Deep comparison is Node's own algorithm, once** ([`deep-equal.ts`](deep-equal.ts)): a port of Node 24.11.1's
`lib/internal/util/comparisons.js`, with its primordials written as the intrinsics they hold and its binding calls as plain
JavaScript. It exports `isDeepEqual(a, b, strict)`, `isDeepStrictEqual(a, b, skipPrototype?)` and
`isPartialStrictEqual(actual, expected)`, which `util` and `assert` share, so two URLs, two functions, two WeakSets, a
regexp's `lastIndex`, float zeros and `NaN`, sets and maps by Node's pool algorithm and a sparse array are answered as Node
answers them. A `KeyObject` and a `CryptoKey` are compared as plain objects, because this module reaches neither class, and so is
a platform object whose state the engine keeps (two different `Event`s are equal); a
typed array of more than 65,536 elements is not asked for named own properties (the engine lists every index of one with
them, which costs 170 ms per million and fails at ten million). `isNativeError` is the one of
[`brand-checks.ts`](brand-checks.ts), which `util.types` and `inspect` ask too. `tests/comparisons-node.test.ts`
runs Node's `util.isDeepStrictEqual` and `assert`'s `deepEqual`, `deepStrictEqual`, `Assert({ skipPrototype })` and
`partialDeepStrictEqual` beside it over a corpus of every kind of value and over seeded random pairs, each way round.

**`util.parseArgs` is Node's parser** ([`util-parse-args.ts`](util-parse-args.ts)): `lib/internal/util/parse_args` ported
whole, so `options`, `strict`, `allowPositionals`, `allowNegative`, `tokens`, `default`, the null-prototype `values` and
every `ERR_PARSE_ARGS_*`, `ERR_INVALID_ARG_TYPE` and `ERR_INVALID_ARG_VALUE` message are Node's. With no `args` it slices
`process.argv` where Node does (after the script, or after the executable when `process.execArgv` holds `-e`, `--eval`, `-p`
or `--print`), and the shim's `process.argv` is empty, so an app passes its arguments. `tests/util-parse-args.test.ts`
holds it to Node's own `parseArgs` over a corpus of usage and of every configuration error and over seeded argument lists.

**`assert` has Node's structure and writes Node's messages** ([`assert.ts`](assert.ts) and [`assert/`](assert/)): an `Assert`
class whose prototype carries every method, a module whose own functions are those methods (`assert.equal` is
`Assert.prototype.equal`, `assert.strict.equal` is `strictEqual`, `assert.ok` and `assert.strict.ok` are `assert`), and
`assert.strict`, in the property order Node sets them. [`assert/assertion-error.ts`](assert/assertion-error.ts) is
`lib/internal/assert/assertion_error.js`: the layout of every operator's message (one line, the stacked `+` and `-`
pair, the line diff over [`myers-diff.ts`](myers-diff.ts), the `simple` and `full` modes, the cuts at 50, 512 and 1,024),
the fields, a stack whose first line reads `AssertionError [ERR_ASSERTION]: message`, and an inspection that prints a long
`actual` or `expected` short; its values print through [`util-inspect.ts`](util-inspect.ts) with the options Node passes.
[`assert/equality.ts`](assert/equality.ts) holds `fail`, `ok`, the eight comparisons, `match`, `doesNotMatch` and
`ifError`, over the comparisons of [`deep-equal.ts`](deep-equal.ts); each reads its instance's `diff` and
`skipPrototype` through an optional chain, so a method taken off an `Assert` instance answers with the defaults, as Node's.
`assert.CallTracker` is the wrapper that warns once with `DEP0173`, through [`util-deprecate.ts`](util-deprecate.ts). A
page has no terminal, so no message carries a colour escape, and it cannot read the script that called `ok`: a falsy value
with no message fails with `false == true`, the text Node uses when it cannot read the source of the call. A value that
`util.inspect` cannot read as Node does (a Promise, a Proxy, a Map or Set iterator) prints as `inspect` prints it here, so a
message that shows one differs from Node's, and the table files the names whose messages print values as `different`.
`tests/assert-messages.test.ts` runs every comparison over every pair of about ninety values, and `fail`, `ok`, `match`,
`ifError`, `AssertionError` built by hand and the `diff` and `skipPrototype` options, through `node:assert` and the
shim, and requires the same class, message, fields, first line of the stack and printed form; `tests/assert-class.test.ts`
holds the members, their order, their identities and the options of `Assert` to Node's.

**`assert`'s checks of thrown values, `CallTracker` and `partialDeepStrictEqual` are Node 24.11.1's own code** (the files of
[`assert/`](assert/) that [`assert.ts`](assert.ts) assembles). [`expected-error.ts`](assert/expected-error.ts) is `throws`,
`rejects`, `doesNotThrow` and `doesNotReject` with Node's `expectedException`, `compareExceptionKey`, `expectsError`,
`expectsNoError`, `getActual` and `waitForActual`, so a class, a RegExp, a validation function, an object of values and an Error
are compared as Node compares them and the messages are Node's; [`call-tracker.ts`](assert/call-tracker.ts) is
`internal/assert/calltracker.js`; [`partial.ts`](assert/partial.ts) is `partialDeepStrictEqual` over `isPartialStrictEqual`;
[`argument-errors.ts`](assert/argument-errors.ts) words the argument errors every `assert` method and the `Assert` class raise
(`ERR_INVALID_ARG_TYPE` over a list of types, `ERR_AMBIGUOUS_ARGUMENT`, `ERR_INVALID_RETURN_VALUE`, `ERR_MISSING_ARGS`,
`ERR_CONSTRUCT_CALL_REQUIRED`, `ERR_UNAVAILABLE_DURING_EXIT`). Node calls the
checks of a thrown value as plain functions, so the `diff` option of an `Assert` instance never reaches them, and here it does
not either; `partialDeepStrictEqual` reads it from the instance it was taken from, through [`options.ts`](assert/options.ts).
`CallTracker` refuses `calls` while `process._exiting` is true, read when it is called. `rejects` and `doesNotReject` accept what
`util.types.isPromise` accepts (and an object with a `then` and a `catch`), so a promise whose prototype was removed is refused.
The tests (`tests/assert-expected-error.test.ts`, `assert-call-tracker.test.ts`, `assert-partial.test.ts`) run each call on
Node's `assert` beside it, over every kind of thrown value against every kind of `expected` and message, so the errors they raise
are held to Node's with this build's `AssertionError`.
