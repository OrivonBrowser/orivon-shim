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

**`url`'s file URL conversions are Node's own, over the engine's `URL`** ([`url-file.ts`](url-file.ts)):
`fileURLToPath`, `fileURLToPathBuffer` and `pathToFileURL` are `lib/internal/url.js` and the path escaping of
`src/node_url.cc`, with `{ windows }` read as Node reads it, drive letters, UNC hosts (shown as `domainToUnicode` shows them),
an encoded separator refused, and Node's errors. A call with no `windows` answers
as Node does on Linux, as the app's `process.platform` says, whatever the host runs. A UNC path whose host the URL
parser refuses throws `ERR_INVALID_URL`, where Node aborts the process. The parser is the engine's, so what Chromium and
Node's ada disagree on is a difference these functions carry, as `URL` and `URLPattern` do (both the engine's own): a file URL
string with a `C|` drive letter, four slashes after `file:`, `..` past a drive letter or `C:` as a host reads differently in
Chromium, and a `URL` whose host is `localhost` is read as an empty host. The domain conversions in [`url-idna.ts`](url-idna.ts)
check every `xn--` label themselves, since Chromium's host parser takes an ASCII one as it stands, and the table
[`support.json`](../support.json) files `domainToASCII`, `domainToUnicode` and `URLPattern` as different for what a run in
Chromium measures.
`urlToHttpOptions` is in [`url.ts`](url.ts).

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

**The legacy `url` API is Node's own code, and its IDNA is the platform's.** [`url-legacy.ts`](url-legacy.ts) holds the
`Url` function and `parse`, `format`, `resolve` and `resolveObject` of Node 24.11.1's `lib/url.js`, with its primordials
written as the methods they call, its validators and `ERR_INVALID_URL` as this package's errors, and the host and path
rules, the auto-escaping, the dot handling of a resolve and the twelve fields of a parsed URL as Node has them (`Url` is a
plain function with enumerable methods on its prototype, so an inspected result prints as `Url {`). Node's copyright and
permission notice stay at its top. `url.format` of a WHATWG `URL` with the options object rebuilds the `href` as ada's
formatter does (no fragment, no search, no credentials, the host as Unicode). `url.parse` prints DEP0169 once and an invalid
port DEP0170 once, through `process.emitWarning`, unless `process.noDeprecation` is set; Node leaves DEP0169 out for a call
made from a file under `node_modules`, which a bundle has no path to tell. [`url-idna.ts`](url-idna.ts) is the
domain conversion: `domainToASCII` and `domainToUnicode` run the host parser of the platform's `URL` on a special scheme, as
Node's C++ does with ada, so the engine's IDNA tables decide which domains pass; the RFC 3492 decoder that shows an `xn--`
label as Unicode is the one part written here, and `toASCII` (what `url.parse` calls on a host) lets the same parser judge
a label that is not plain ASCII or begins with `xn--`, keeping it from reading a host as an IPv4 address or refusing a control
character that ada lets stand. The tests hold the module to Node beside it over Node's own test inputs and over seeded
sweeps (`tests/url-legacy-cases.ts`, `tests/url-legacy.test.ts`, `tests/url-legacy-sweep.test.ts`,
`tests/url-idna.test.ts`); they run on Node's `URL`, which is ada, so Chromium's own tables are not seen by them.

**`querystring` is Node's own code.** [`querystring.ts`](querystring.ts) is `lib/querystring.js` of Node 24.11.1 (`parse`,
`stringify`, `escape`, `unescape`, `unescapeBuffer`, `decode` and `encode`) with its primordials written as the globals
they name, and [`internal-querystring.ts`](internal-querystring.ts) its `internal/querystring` (the percent-encoder that
`escape` and the legacy `url.format` share, and the hex-digit table `parse` reads). `parse` and `stringify` read `escape`
and `unescape` from the module's object when they run, so an app that replaces either on `require('querystring')` changes
them as in Node, and the functions keep Node's names (`qsEscape`, `qsUnescape`) and lengths. A malformed escape is decoded
from the bytes `unescapeBuffer` makes, read as UTF-8 by a `TextDecoder` that keeps a leading U+FEFF, which is what
`Buffer.prototype.toString` shows, so the answer does not depend on the page's `Buffer` decoder. `tests/querystring-differential.test.ts`
holds every function to Node beside it over seeded input: separators and assignments of more than a character,
`maxKeys`, a custom `decodeURIComponent` (and one that throws), a replaced `escape` or `unescape`, a lone surrogate, wide
characters beside a malformed escape.
