# `src/shim/`: `orivon-node-shim`

**What lives here.** Two kinds of thing:

1. Node's `net`, `dgram`, `fs`, `tls`, `dns` and `http` APIs rebuilt on `orivon.*`, so ordinary
   Node libraries run unmodified in a renderer. Without it no Node.js app can be a URL-delivered
   app ([`ADR-0005`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0005-apps-are-url-addressed-not-bundled.md)).
2. **Core polyfills**: the modules a dependency graph needs just to *evaluate* (`Buffer`,
   `stream`, `events`, `path`, `os`, `crypto`, `zlib`, `util`, plus hand-written `url`,
   `querystring`, `string_decoder`, `timers`, `assert`, and the modules a server's dependencies load: `tty`,
   `readline`, `http2`, `diagnostics_channel`, `async_hooks`, `perf_hooks`, `console`, `process`), the `dup` rows of
   [`compatibility-matrix.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/planning/compatibility-matrix.md) Table 3.

| Folder | Holds |
|---|---|
| (top level) | `globals.ts`, `virtual-root.ts`, `current-script.ts` (the running script's address, from a script element only), `app-paths.ts` (the app's source root, where the runtime registered it), `module-map.ts` (the alias table), `node-errors.ts`, `errors.ts`, `uncaught.ts`, `unimplemented.ts`, `pin-names.ts` (the names a bundle keeps), `orivon-global.ts`, `bind-scope.ts`, `origin-channel.ts` (a channel every realm of the app hears, a forked child too), `port-releases.ts`, `stream-bytes.ts`, `encoding.ts`, `warn-once.ts`, `untransferable.ts` (what `markAsUntransferable` marks, and the `DataCloneError` a transfer list naming it gets), `transferable-signal.ts` (the signals `util.transferableAbortSignal` marks), `uncloneable.ts` (`markAsUncloneable`), `arg-errors.ts` (Node's argument errors), `callable-class.ts` (classes called without `new`), `child-signals.ts` and `child-signals-install.ts` (signals across a fork), `expose-gc.ts`, `is-shim-source.ts`, `limit-retry.ts` (asks again when the per-origin limiter refuses), `system-programs.ts` (where a program finds the programs the shim runs), `support.json` (the table of what works, member by member, served as `orivon-shim/support.json`; `support-table.ts` is its type) |
| [`node-globals/`](node-globals/) | What Node has on `globalThis` and a page lacks, loaded by a bundle that names it |
| [`fs/`](fs/) | Node's `fs` over `orivon.fs` |
| [`net/`](net/) | `net`, `tls`, `dgram` and `dns` over `orivon.net` |
| [`http/`](http/) | `http` and `https`: the client, and `http.createServer` and `https.createServer`, over `net/`'s real socket and listeners |
| [`polyfills/`](polyfills/) | The core polyfills |
| [`llhttp/`](llhttp/) | llhttp as WebAssembly: the HTTP/1 parser of `http` and `_http_common` |
| [`http2/`](http2/) | Node's `lib/internal/http2` over nghttp2 as WebAssembly |
| [`tls-engine/`](tls-engine/) | OpenSSL as WebAssembly: TLS over the shim's sockets |
| [`crypto-engine/`](crypto-engine/) | OpenSSL as WebAssembly: the ciphers and digests under `crypto` |
| [`shell/`](shell/) | The shell a child process's command line runs in: `just-bash`, built into one engine |
| [`async-context/`](async-context/) | The rewrite that carries `AsyncLocalStorage`'s store and `async_hooks` ids across an `await` |
| [`bundler/`](bundler/) | The esbuild plugin a port bundles with, and the `sqlite3.wasm` it hands the port with the `library` declaration for it: build tooling, not shim code |
| [`wasi/`](wasi/) | A WASI preview1 host over `orivon.fs`, and Node's `wasi` module over it; `support.json` there is the table of what works for a WASI or WASIX program, served as `orivon-shim/wasi/support.json` |
| [`wasix/`](wasix/) | A WASIX host for a program that imports a shared memory, WASIX calls or `wasi_unstable`, which `spawn` runs: processes, threads, sockets, signals and a terminal |
| [`wasi-p2/`](wasi-p2/) | A WASI 0.2 host over `orivon.fs` and `orivon.net`, for a component `spawn` runs from jco's output |
| [`worker/`](worker/) | What a child needs to run in a Web Worker, its `orivon.*` calls carried to the page |
| [`worklet/`](worklet/) | An audio worklet made from text, which a Web3site's policy refuses at its `blob:` address |
| [`child-process/`](child-process/) | Node's `child_process` over those Workers |
| [`cluster/`](cluster/) | Node's `cluster` over `child_process.fork`: workers are forked Workers, a shared port is relayed by the primary |
| [`inspector/`](inspector/) | Node's `inspector` and `inspector/promises`: a `Session` on the page itself, no port ever open |
| [`v8/`](v8/) | Node's `v8`: `serialize` and `deserialize` over a JavaScript reader and writer of the V8 value serializer format, and the page's own heap figures |
| [`repl/`](repl/) | Node's `repl`, a port of `lib/repl.js` over the page's `readline.Interface` and `vm` |
| [`test-runner/`](test-runner/) | Node's `node:test` and `node:test/reporters`: the test runner, its mock and snapshot, and the five reporters |
| [`zlib/`](zlib/) | The gzip and deflate engine: Node's zlib as WebAssembly, `pako` behind the same interface, and the binding object Node's streams drive |
| [`zstd/`](zstd/) | `zlib`'s Zstd members over the reference zstd library compiled to WebAssembly |
| [`sqlite/`](sqlite/) | Node's `node:sqlite` over the SQLite WebAssembly build, its database files in the app's files |
| [`brotli/`](brotli/) | The Brotli engine under `zlib`'s Brotli members: the reference library as WebAssembly, and the binding objects Node's streams drive |
| [`addon/`](addon/) | Native addons, loaded as their WebAssembly builds through emnapi |

**A bundler must alias each specifier exactly** (`module-map.ts`'s `aliasPattern`). A prefix
alias also captures subpaths and sends the shim's own imports back into the shim
(`polyfills/util.ts` imports `util/util.js`). A port bundling with its own bundler instead of the
esbuild plugin needs one exact entry per specifier, `node:` forms included (webpack: `util$`);
[`bundler/alias-table.generated.json`](bundler/alias-table.generated.json) lists them. A row marked
`prefixOnly` (`sqlite`) is only the `node:` form: the bare name is another npm package.

**Tests run against the page's polyfills** (`vitest.config.ts`), not Node's builtins. Test files
and `tests/support/` keep `node:*`; `tests/support/page-buffer.ts` and `page-stream.ts` give a
test the page's own classes.

**Guest paths are POSIX whatever runs the shim.** The virtual root and a WASI guest name are slash paths, so a module that handles one imports
`path/posix`, never a bare `path`: a page gets the polyfill for both, but the local nodes run the WASI host in a Node process where a bare
`path` is the platform's own (backslashes on Windows). `tests/guest-paths-posix.test.ts` fails a shim source that imports the bare form.

**`zlib` is Node's own classes over the libraries Node is built with**, compiled to WebAssembly ([`zlib/`](zlib/README.md),
[`brotli/`](brotli/), [`zstd/`](zstd/)); gzip and deflate run on `pako` where a page compiles no WebAssembly. Why each
polyfill package was chosen: [`shim-dependency-review.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/planning/shim-dependency-review.md) section Status.

**Breaking an app.** What a working app relies on is a row of Orivon's
[`test/app-behaviours/catalogue.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/test/app-behaviours/catalogue.md),
proven there by an end-to-end spec that runs against the `orivon-shim` version Orivon pins. The catalogue and the specs live
in Orivon, not here. A change of behaviour reaches Orivon through a pull request there that bumps the pin, with its
catalogue row and spec ([how they are written](https://github.com/OrivonBrowser/orivon-mvp/blob/main/test/app-behaviours/README.md));
the specs of the new pin are what show whether it breaks an app.

**What it depends on.** [`src/contracts/`](../contracts/), and
[`src/shim-electron/`](../shim-electron/) in four places, the only imports across the two sibling packages:
`unimplemented.ts`'s `refusingProxy` (`unimplemented.ts` says why it is a direct import and not a shared
module; provisional, settled by Orivon's open question A160), `picked-paths.ts`, the table of stand-in paths that `fs/` reads
([`fs/README.md`](fs/README.md)'s Design notes, "Picked paths"), the Electron runtime, which
[`bundler/shared-runtime.ts`](bundler/README.md) composes from `runtime.ts`, `factories.ts` and `seams.ts` and hands the
built-ins (its first module, `frame-globals.ts`, reads `hidden-frame.ts` to know a hidden window's frame and
`realm-crossing.ts` to reach the tab's `orivon` from it), and the utility process: `shared-runtime.ts` registers its launch with `utility-process.ts`, and
`child-process/utility.ts` and `utility-runtime.ts`, the launch and the Worker's half, use `utility-process.ts`,
`ipc.ts`'s `MessagePortMain`, `emitter.ts` and `unimplemented.ts`. Its npm dependencies are the polyfill packages,
`@emnapi/core` and `@emnapi/runtime`, which `addon/` loads native addons' WebAssembly builds
through (`d-0163`), and `@sqlite.org/sqlite-wasm`, which `sqlite/` runs.

**What it must never import.** `electron`, or Orivon's [`src/broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker). The shim runs in the
renderer and reaches the broker only through `orivon.*`; importing the broker would hand it
main-process authority.

**Binding requirements.** Read
[`handle-contracts.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/architecture/handle-contracts.md) section What the shim must do
before writing a line here; code cites its rules by number:

1. Completeness is measured against a dependency's real call graph (`net.isIP()`, which
   `bittorrent-dht` calls before every send).
2. A polyfilled timing primitive makes errors louder, never quieter (`globals.ts`).
3. Every reply over a `MessagePortMain` has an explicit timeout.
4. No transferables on the renderer -> main path (`electron#34905`).
5. Synchronous accessors are served from values captured at acquisition.
6. The raw `MessagePortMain` never enters the main world.

In Orivon, also read [`.claude/skills/orivon-electron/SKILL.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/.claude/skills/orivon-electron/SKILL.md), and its `references/webtorrent-and-node-deps.md` and `references/main-process-apis.md`.

## Design notes

**A realm speaks to the app's others over [`origin-channel.ts`](origin-channel.ts), never over a bare `BroadcastChannel`.**
Orivon runs a site's forked children in a session partition of their own, and `BroadcastChannel` and Web Locks end there: the
site's tabs and their threads hear each other, its children and theirs hear each other, and nothing passes between. A handed
socket, `cluster`'s relay, `net` over a path and the notices of `fs` all do pass, over the message link the fork has
([`worker/origin-link.ts`](worker/origin-link.ts)). Only `worker_threads`' own `BroadcastChannel` stays inside, as in Node it
stays inside a process.

- *Who carries.* A page with children carries for its partition, and a child for the realms of the children's partition that
  chose it: its threads and what it forks by its own hand, or, for a realm with no such child (the child host, a child whose
  tab was closed), the first that answers. They agree over one more channel, `orivon.origin`: a realm says what it has open, a
  carrier what is open across, and what crosses goes there and not on the name's own channel. A page with no child has that
  channel and one message on it, and no other cost.
- *One way to each end.* A child has one parent, a realm in its partition one carrier, a page forwards to its own children
  only, and what has crossed is not forwarded again. So a message arrives once and in the order it was sent, with nothing to
  number or compare. Sending over every way and dropping what came before would not hold: a way that opens in mid-stream
  delivers message 7 while 5 and 6 are still on the other, and the receiver, having had 7, would drop them.
- *Only what is wanted.* A message goes to the link when the name is open on the other side and not otherwise, and a `pair`
  (two ends, a random name) whose other end is across posts nothing in its own partition.
- *Its end.* A name closes on the other side when its last end does, when the child ends, or when its realm is ended without a
  word, which the carrier hears through a Web Lock the realm holds: `onaway`. There is no lock both partitions see, so what
  asks one (is that server there, is that end alive) asks across whether the name is open: a path both sides take in the same
  instant is given to both.
- *What it needs.* The child's end is in the Worker runtime, which is the browser's: under an Orivon whose child host holds an
  older version of this package a child never answers the page's offer, and channels stay inside their partition.

**`globals.ts` writes its globals by plain assignment**, never a locked `defineProperty`:
[`ADR-0021`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0021-page-globals-carry-the-platform-descriptor.md).
`npm run check:page-globals` and `tests/globals.test.ts` guard it.

**`process` and `os` answer as Node does, on Linux.** Provisional ([`ADR-0073`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0073-apps-see-a-node-process-on-linux-x64.md)): `process.version` and
`versions.node` are the Node release `node-builtin-exports.generated.json` is measured against, there is no
`process.browser`, and `platform`, `arch`, `os.platform()`, `os.type()` and `os.arch()` are `linux` and `x64` on
every host, because the files an app sees follow Linux rules ([`node-identity.ts`](node-identity.ts) is the one
place, passed to `installGlobals` as an option so that function stays self-contained). A library then takes the
path it takes under Node and Electron. Orivon never sets `versions.electron` or `process.type`: they belong to an
Electron port's own build. Each field and its reason is in `globals-types.ts`; where a `nextTick`/`setImmediate`
error goes, and why `setImmediate` is a `MessageChannel` task, is in `globals.ts`. A forked child and a thread get the
same identity from the same function (`worker/early-globals.ts`).

**`process` describes Node's build from a recording, and its user as one who is not root.** `release`, `versions`, `config`,
`features`, `moduleLoadList` and the flags of `allowedNodeEnvironmentFlags` are what Node 24.11.1 on Linux x64 answers,
recorded in [`process-identity.generated.json`](process-identity.generated.json) (`tests/process-identity.test.ts` rewrites it
with `ORIVON_WRITE_PROCESS_IDENTITY=1`) and handed to `installGlobals` through `NODE_IDENTITY`. They name Node's components
(`v8`, `uv`, `openssl`, `modules`, `napi`), not the engine that runs the page; `features.inspector` is `false`, and `electron`
and `chrome` are never in `versions`. `getuid` and the ten other user and group functions answer the user `os.userInfo()` gives
(1000, not root, a test holds the two together): the own id changes nothing, any other id is `EPERM`. `process.report` builds
Node's document from what the page knows and `writeReport` writes it through the registered slot
`Symbol.for('orivon.process.fs')`, which `fs/` fills when it loads; `process.sourceMapsEnabled` and `process.setSourceMapsEnabled` read and write the registered slot
`Symbol.for('orivon.process.sourceMaps')`, the one flag `module.getSourceMapsSupport` and `module.setSourceMapsSupport` keep
([`polyfills/module-source-maps.ts`](polyfills/module-source-maps.ts)): a change through one is seen through the other, and
the slot holds the frozen object with no prototype Node's `getSourceMapsSupport` answers. `globals.ts` may import neither
module, so a member that needs one reads its slot.

**Refusing an unbuilt member by name (A135, A169).** `net/net.ts`, `net/dns.ts`, `fs/fs.ts` and
`http/http.ts`/`https.ts` wrap their default export with `refusingProxy`; every other module does
it through [`polyfills/module-proxy.ts`](polyfills/module-proxy.ts)'s `nodeModule`. An unbuilt
member throws a named `OrivonShimError` when **called**, never when read, so feature detection
(`typeof`, `?.`, destructuring) cannot crash. The cost: `typeof` says `'function'`, which is true
of real Node for almost all of this surface.

**Only a name Node has is stood in for.** Each proxy is given the names its module lacks, from
`refused-names.generated.ts`; every other name is `undefined`, is not `in` and is not a key, as on
Node's module, so a library that asks `fs._stat` or `crypto.getFips2` is not handed a function.
`tests/refused-names.test.ts` generates the list and holds each module's Node exports to the shim's
own plus the listed ones. A module given a proxy is added to that test's `NODE_PROXIED`. A member Node exposes as **data** (`fs.constants`,
`dns.promises`) must be listed in `refusingProxy`'s `known` with a real value; a throwing stand-in
would lie about its type.

**The same refusal reaches a bundled CommonJS `require()` too (A287).** The proxy above only
guards the *default* export; a bundler's CJS interop can hand `require()` the module's ESM
*namespace* instead (esbuild does), where an unbuilt member was plain `undefined`. Each covered
local module target re-exports a generated file, `<its own folder>/generated/<name>.ts`
(alongside the module it stands in for, rather than pooled elsewhere, so a reader already in
that folder sees both halves) -- one named export per Node function/class member the module does
not provide itself, throwing the identical `OrivonShimError` its own classify function already
throws for that name. An explicit export of the same name in the hand-written module shadows the
generated one, so a member this shim later builds drops its stand-in on the next regeneration. A
member Node exposes as data gets no stand-in there either (same reason as above), and is listed
in a comment of that file instead (a name it exported would be one more of the module's namespace than Node's has). [`node-builtin-exports.ts`](node-builtin-exports.ts) is the
checked-in list of what real Node exports per module-map.ts specifier -- compared against, never
against a live `require()` (CI's Node version is not guaranteed to be the one it was written
from). [`tests/generated-refusals.test.ts`](tests/generated-refusals.test.ts) freshness-checks
every generated file and rewrites them with `ORIVON_WRITE_SHIM_REFUSALS=1`.
[`tests/support/generated-refusal-targets.ts`](tests/support/generated-refusal-targets.ts) lists
which local targets this covers, and why the subpath rows (`fs/promises` and the like) do not
yet have one.

**Why a second error class.** A Node-stdlib gap and an Electron desktop-shell gap are different
situations for a porting developer ([Orivon's code guidelines](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/development/code-guidelines.md) Rule 3), so this package has its own
`OrivonShimError`; `errors.ts` documents its four reasons.

**Every stream here passes `autoDestroy` and `emitClose` explicitly.** The page's `stream` is
readable-stream 4 with Node 24's additions ([`polyfills/stream.ts`](polyfills/stream.ts)), and the lifecycle
holds under whichever `stream` a module is built on: a `net.Socket` whose sides have both ended emits `'close'`
and releases its broker handle. `ClientRequest` is the exception (`http/client.ts` says why). Every `destroy()`
override is idempotent: a second destroy, with an error or not, does nothing, as in Node. `tests/support/`'s
lifecycle suites run under the page's stream and under Node's.

**What the app's code throws in a callback of the shim is the process's uncaught exception**
([`uncaught.ts`](uncaught.ts)), as a throw from a callback of Node's event loop is. The shim hears the browser through
promises, where a throw would only reject the promise: the page would print an unhandled rejection that neither
`process.on('uncaughtException')` nor the page's window 'error' handler hears. So every promise callback that runs the
app's code (an emit, an 'error' with no listener among them, a push, a callback the app passed, the callback of an `fs`
call) runs it through `fromEventLoop`, which takes the ticks it queues before the reactions it chains, as Node does, and
throws what it threw again from `process.nextTick`;
`globals.ts` reports that to an 'uncaughtException' listener, or else to the page's own error handling. A callback the
shim runs later goes through `queueFromEventLoop`, on a tick, as Node does. What the app's `checkServerIdentity` throws is the same (`net/README.md`).

**The tick queue** (`globals.ts`) is not the microtask queue. A tick runs after the promise reactions already chained,
so an event an async function sends on the next tick reaches the listener its caller attaches after `await`. The queue
waits a fixed 64 microtasks, since a page cannot ask whether its microtask queue is empty; timers, `setImmediate` and
`fromEventLoop` take an event's ticks first. Shim code that runs the app's callbacks later, where Node uses
`process.nextTick`, uses it too and never `queueMicrotask`.

**`node-errors.ts` synthesises errnos in Linux numbering** (`d-0078`). Node's differ on macOS and
Windows, but code branches on `err.code`, and the renderer has no platform table to read.

**An error that stands for a Node error is `Error`, as Node's is.** The browser names its own errors `OrivonError`, and
an app may print, compare or switch on `error.name` and `String(error)`, so `toNodeError` never copies that name: the
error an app reads for a failed socket, server, datagram, lookup or file call has `name` `Error`, `code`, `errno`,
`syscall`, `address`, `port` or `hostname` as Node sets them, and for a call Node words as `<syscall> <code> <where>` the
message Node writes (`connect ECONNREFUSED 127.0.0.1:8080`, `read ECONNRESET`, `getaddrinfo ENOTFOUND example.test`),
so the first line of its stack reads as Node's too. The browser's code stays on `orivonCode`. What keeps an Orivon name
has no Node twin: `OrivonShimError` and `OrivonFsUnsupportedError` (a Node member the shim does not build),
`ElectronShimError`, and the `OrivonError` that `window.orivon` itself, and a Worker's mirror of it, throw to an app
that calls the browser's object directly. [`tests/error-names.test.ts`](tests/error-names.test.ts) holds the
messages to the Node that runs the tests.

**One virtual root: `/orivon/app` ([`virtual-root.ts`](virtual-root.ts)).** Provisional
(`d-0073`). `process.cwd()`, `os.homedir()`, `$HOME`, `$APPDATA` and Electron's
`app.getPath('userData')` all name it; `tmpdir` is `/orivon/app/tmp`, created on first use.
[`fs/paths.ts`](fs/paths.ts)'s `confine` strips it before any `orivon.fs` call, since the broker
takes only relative paths. A path outside it fails `EACCES` in the shim, the errno Node gives,
where the broker would only say `'denied'`. The value is deliberately no real host path, so no
library can mistake it for a platform directory it knows.
