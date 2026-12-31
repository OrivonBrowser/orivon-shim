# `src/shim/worker/`: children in Web Workers

**What lives here.** What a child needs to run in a Web Worker: the Worker's runtime
(`runtime.ts`, with `runtime-spawn.ts` for a WASI program, a WASIX program or a WASI 0.2 component,
`runtime-fork.ts` for an app module, and `runtime-thread.ts` for one run as a `worker_threads`
thread, sharing `runtime-fork.ts`'s `setupChildProcess` for the Node process a child gets), the
thread hub that numbers and registers the threads of one process (`thread-hub.ts`), the
page-side server and Worker-side client that carry the Worker's `orivon.*` calls to the page
(`orivon-server.ts`, `orivon-client.ts`; `served-picks.ts` answers a Worker's calls on what the person picked in the page, and `picked-link.ts` brings those calls to the page from a child the child host runs), the shared-memory channel for its synchronous calls
(`sync-channel.ts`), `node-port.ts` (a web `MessagePort` in Node's shape: `worker_threads`'
`parentPort`, `MessageChannel` and `MessagePort`), `held-program.ts` (a classic script that runs only
once the SQLite engine has loaded), and `launch.ts`, which starts a Worker. A logic component has its own pair: `integration-component.ts`
runs inside the Worker (its dependencies are `integration-component-runtime.ts`, and its files
`integration-opfs.ts`, over the origin's private file system; `integration-libraries.ts` links the libraries its glue imports), `integration-component-host.ts`
runs in the host document that owns the Worker (and `integration-component-net.ts` answers its sockets, which `socket-binding.ts` asks for), `integration-component-protocol.ts` is what they say
to each other, and `integration-value.ts` turns the component's node tables into values and back.
[`../child-process/`](../child-process/) is the one user today: `child.ts`'s `ChildProcess` and
`spawn.ts`'s launch routing back `fork` and `thread.ts`'s `Worker` alike. A Worker reaches exactly
what its page could, since it is the app's own code
([`ADR-0040`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0040-native-shaped-node-features-run-as-webassembly.md)).
Durable: it uses Web Workers, `MessagePort` and JSPI, no Electron API.

**`orivon.pay` and `orivon.use` are the calls made at the top of a Worker's `orivon`** (`orivon-client.ts`'s `TOP_LEVEL_CALLABLE`); every other member
is a namespace. A handle the page returns with a Promise-valued property (a payment's `done`) is described to the Worker with that name listed as
awaited and left out of its data. The client rebuilds it as one call that settles when the page's promise does, with a no-op catch on it, as `closed`
has, so a rejection nobody reads is not the Worker's unhandled one. The server records those promises when it describes the handle and serves each
once, never reading the live handle for a name a Worker sends, and a synchronous reply refuses a handle that holds one. A Worker's call reaches the
page's own function when it arrives, so what the page checks of the person (a payment's click) is checked then, not when the Worker started.

**What a realm remembers of the names in folders is dated (`name-clock.ts`)**, where the disk may take two names for one
([`../fs/README.md`](../fs/README.md)). A Worker sends the page 64 kB of shared memory with its first look at a folder; the page counts the
changes there, and writes the number of each at the place of its name, in the memory of every realm it serves, before it answers the call that made it.
Each `fs` call says whose it is (`namesOf`), through a Worker that serves another too, so that a realm is not told of its own.

**`host.ts`/`host-protocol.ts`: the child host's own relay** (ADR-0046). A spawn or a fork runs in
a Worker of the app's hidden host, never the page that started it; `host.ts` is what runs inside
that host, one real Worker per child, relaying between the Worker's ordinary `./protocol.ts`
traffic and the page's own dedicated port for that child (`host-protocol.ts`'s
`ToHostChild`/`StartChildMessage` -- a different, extra hop in front of the same
`ToWorker`/`FromWorker` protocol, not a replacement for it). The host runs in a session partition of its own, so the page and
the child carry the app's channels for each other over that relay (`origin-link.ts`, [`../origin-channel.ts`](../origin-channel.ts)). The locks of files a program of the page's own partition takes are held in the host's too (`far-locks.ts`). `../child-process/host-client.ts` is
the page's own half: the connection handshake and the remote-Worker adapter that lets
`launchChild()` route through a host exactly as it would start a local Worker. A spawn's own
program (`../child-process/program.ts`'s `loadProgram`) is loaded by the host itself, never
carried across the page -> host hop: a compiled `WebAssembly.Module` does not survive it
(ADR-0046's Context). A `worker_threads` thread never takes this route: it stays a local Worker of
whatever started it (ADR-0046's amendment), so `thread.ts`'s `Worker` never asks for a host
connection at all.

**A page that waits** (`page-wait.ts`, `thread-maker.ts`, `spares.ts`, `spare-slot.ts`, put in place of `Atomics.wait` by
[`../polyfills/atomics-wait.ts`](../polyfills/atomics-wait.ts)). A page's main thread may not block, so the wait spins and
the page is stopped, as Node's main thread is. A Web Worker starts only through its maker's event loop, so a
bundle that both waits and imports `worker_threads` has its threads made by a small Worker of its own (`thread-maker.ts`),
whose loop nothing holds, and is held until that is up: any number of threads made in one turn, or right after another wait,
run while the page waits. The page holds each as a `LinkedWorker` (`linked-worker.ts`), which relays to the Web Worker.
A thread's `orivon.*` calls are served by that same stopped loop, so the thread also files each request in shared memory
that the spin reads, and `orivon.fs` is answered there from the page's synchronous twin (a file it opens is held by the
page's blocking side; one opened before the wait is opened again by its name for each call, where who opened it says that
the name stays its own, as a database's does: `by-name.ts`). What has no synchronous form waits for the page: the network, a
`FileHandle`'s streams, any other file opened before the wait, a call that changes a file and was already on its way, a
thread started by a thread. A wait with no time limit throws where no thread could end it.
A `notify` that changes no value is not seen.

**What it depends on.** [`../../contracts/`](../../contracts/) (types), [`../wasi/`](../wasi/),
[`../wasi-p2/`](../wasi-p2/), [`../wasix/`](../wasix/), [`../child-process/program.ts`](../child-process/program.ts) (for
`host.ts`'s own spawn loading), `../globals.ts`, `../virtual-root.ts`, `../untransferable.ts` (`node-port.ts`'s refusal of a marked object in a transfer list), and the `buffer` and
`stream` polyfills. Loading a program reaches a bare `import ... from 'path'`
(`../fs/paths.ts`, `../wasi/fds.ts`), which `host.ts` bundles into a real preload script, not
through the app bundler's own aliasing -- the preload build's own resolve plugin
(Orivon's `electron.vite.config.ts`, `shimNodeSpecifiers`) resolves it the same way, for any importer
under `src/shim/`, and for a package the shim brings in (readable-stream asks for `buffer` and
`util`) whenever the builtin is one a sandboxed preload cannot `require` (all but `events`,
`timers` and `url`).

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README.

## Design notes

**Orivon's `electron.vite.config.ts` `shimNodeSpecifiers` needs a `config` hook, not only `resolveId`.**
A plugin's `resolveId` alone cannot resolve a shim's bare Node specifier for the preload build:
electron-vite's own preset puts every Node builtin into `rollupOptions.external` as a plain array,
and Rollup's module loader checks THAT before calling any plugin's `resolveId` at all (measured: a
shim importer's own `resolveId` here never ran, `require('path')` still in the built output) -- an
array only Rollup's own `getIdMatcher` consults, so a matching id is external whatever a plugin
would otherwise have resolved it to. The plugin's `config` hook runs after that preset's own (same
`enforce: 'pre'` bucket, later in the assembled plugin list) and replaces `external` with an
equivalent FUNCTION -- the one form of that option a plugin's `resolveId` still gets to run
underneath, since `getIdMatcher` calls a function form directly rather than pattern-matching an
array.

**`runtime.generated.json` is `runtime.ts` bundled, and it is checked in**, packed: raw deflate, base64.
A child Worker starts from it through a `blob:` URL, which works whatever bundler a port uses and passes
the served CSP's `worker-src 'self' blob:`. `launch.ts` unpacks it once for each realm, at the first start
of a child: off the thread (`DecompressionStream`) for a start that can wait, on it (`pako`) for one that
cannot, and straight into the blob, so no copy of the text is kept. The licence comments the packing hides
are in `runtime-notices.generated.js`, which the same test writes. `tests/runtime-bundle.test.ts` fails when
any of them is stale: after changing anything the runtime imports, run it with `ORIVON_WRITE_WORKER_RUNTIME=1`.

**A WASIX program's Worker starts from a smaller script**, `runtime-wasix.ts` bundled into
`runtime-wasix.generated.json`: the kernel and no Node module. A Worker parses its whole script before it runs a line,
and the whole runtime is some twenty times larger. The child host picks it, and so does a program `spawn` runs in the
page (`inPage`, [`../child-process/`](../child-process/README.md)); a WASIX program started from inside
a forked child or a thread runs in the whole runtime, which holds the same kernel. `dist/electron/program-kernel.js` is that
script as a file, for a build that places it so that the app's first program (`BootConfig.early`) starts before the runtime
script is there.

**What only a program with a window needs is a second script**, `runtime-wasix-window.generated.json`
(`../wasix/kernel/window/part.ts`): both `runtime-wasix` and the whole runtime are built without it. The page joins it
before the kernel's script, in one blob, for a start with `sockets`, `devices`, files with a `size` or
`ORIVON_MEMFD_OWN=1` (`window-part.ts`), so there is no request and no wait. A build with `workerRuntime: 'file'` has
the two joined as a third file. The Worker the boot started holds the kernel alone, so such a start takes one of its own.

**A WASIX program's descriptors past stderr are the child's ends of its pipes, and of Node's IPC channel**
(`wasix-descriptors.ts`): a pipe goes over the same messages and window as a forked child's
([`../child-process/`](../child-process/README.md), "stdio and signals").

**A forked child or thread gets a global `require`** (`runtime-fork.ts`'s `setupChildProcess`),
the loader behind `createRequire` ([`../polyfills/cjs-loader.ts`](../polyfills/cjs-loader.ts)):
esbuild's `__require` helper reads a global `require` when a bundle's dynamic `require` runs. The
loader's builtin table statically holds most of the shim, which makes `runtime.generated.json`
roughly five times larger than it was without it; every child pays that parse, a spawned WASI
program included.

**A forked child's console is a `Console` over its `process.stdout` and `process.stderr`**
(`routeConsole`, [`../polyfills/console-class.ts`](../polyfills/console-class.ts)), as Node's is: every
method (`dir`, `table`, `assert`, `group`, `time*`, `count*` as well as `log` and `error`) reaches the
parent's `child.stdout` and `child.stderr`, and a program that patches either `write` sees the output.
The Worker's own console still gets every call.

**`early-globals.ts` must stay the runtime's first import.** Polyfills in the bundle read
`process` while they load; in a tab the preload installs it first, and in a Worker this module does.

**A stream whose chunks are handles is pumped, a UDP socket's have a port of their own, every other stream is transferred.**
`TcpServer.connections` yields sockets, which carry streams of their own that structured clone
cannot copy, so the server reads it one socket at a time (`HANDLE_STREAMS`). A new contract stream
of handles must be added there, or its transfer fails.

**A UDP socket's datagrams go on a port of their own, in batches** (`datagram-lane.ts`, `datagram-batch.ts`). A transferred
stream carries one chunk a message and asks for the next with another, and each datagram is a chunk, so a socket that moves
data would spend its time on messages. The page's end reads and writes the page's two streams; what is at hand in one turn
goes as one transferred buffer, posted once 16 microtasks brought nothing further, never after a timer; and before the Worker
says that its program has ended (`parent.ts`), or the page would close the socket ahead of them. Each way has a
window: 256 datagrams to the Worker, past which the page stops reading and the browser drops as it does for a page that does
not read, and 64 from it, past which a write waits until the page's stream took some. `close`, `abort`, a failure and what a
handle's `close` waits for are as for any writable stream below.

**A Worker's writable stream is the page's own, one step away** (`relayed-writable.ts`). The stream is transferred, so a
write in the Worker answers once its chunk is posted. `close()` and `abort()` there wait until the page has made them, and a
handle's `close` call carries how many chunks were posted before it, which the page writes first (for at most
`WRITTEN_WAIT_MS`, as a peer may take none). Without it the call overtakes the chunks, being on another port, and an HTTP
response that closes its connection loses its last bytes. Both ends of the relay are always of one build: a forked child's
are in the host that starts it, not in the app's bundle.

**A handle's plain fields are copied once**, when it crosses: a live counter such as
`UdpSocket.droppedInbound` reads its value at that moment.

**A Worker's synchronous calls block on the page through shared memory** (`sync-channel.ts`).
The Worker posts the call as usual and waits in `Atomics.wait`; the page makes it on its own
`orivon` and writes the reply into a `SharedArrayBuffer`, in 1 MiB chunks. Only a cross-origin
isolated app has `SharedArrayBuffer`: elsewhere a Worker's `readFileSync` refuses by name, and an
addon's file calls refuse with `NOSYS`. The synchronous twin sits under
`Symbol.for('orivon.synchronous')` on the Worker's `orivon`, a registered symbol so each bundle's
shim finds the same one. It is not part of the contract. `window.orivon` has a twin of its own with the path-based `fs` members only and no `open` (the preload serves it over a blocking IPC call, Orivon's `src/broker/transport/sync-fs.ts`). A reply
carries no stream, so a call returning one refuses, and the page closes what that call opened. **Never make a synchronous call from the
thread that serves it**: it waits forever, which is why `tests/sync-channel.test.ts` runs the
Worker end in a `worker_threads` thread. Every path-based `fs` `*Sync` call ([`../fs/`](../fs/))
rides this same twin, one `orivon.fs` member at a time; on the page the same path-based calls run over the page's own
twin, and `readFileSync`/`existsSync` also work with no twin at all, over the runtime's own synchronous channel
([`ADR-0016`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0016-synchronous-file-reads-are-permitted.md)).

**`child_process.spawnSync`/`execSync`/`execFileSync` are not an `orivon.*` call, so they carry
their own request kind over the same channel** (`orivon-server.ts`'s `CallBody`'s `spawnSync`
variant, `sync-channel.ts`'s `Symbol.for('orivon.spawnSync')` on the Worker's `orivon`). `serveOrivon`
takes an optional `runSpawnSync` to answer it, given only where a Worker's `orivon.*` is served
([`../child-process/`](../child-process/)'s `spawn.ts`'s `launch()`) -- the grandchild it starts
runs on THIS thread, asynchronously, same as any other child; only the Worker that asked blocks.

**`orivon.use` is a call at the top of a Worker's `orivon`, and its handles cross as code handles.**
`orivon-client.ts`'s `TOP_LEVEL_CALLABLE` names the members of `orivon` that are functions themselves, not
namespaces of calls; `use` is the only one today, and the Worker's synchronous twin has none. The page's
`orivon.use` answers handles that are frozen, have no prototype and hold only `code` and functions
(Orivon's `src/preload/surface/`), which structured clone cannot copy, so the server
(`orivon-server.ts`'s `isCodeHandle`) describes one as a `HandleDescriptor` with `code: true`, its function names and its
`code` as data, and the client freezes the list it answers and rebuilds each handle frozen, with no prototype, `code` and one function per name, each calling the
page by the descriptor's number. A code handle has no `close` and no `closed`: it holds nothing open, so it never keeps
a forked child alive and nothing closes it before the port is disposed (`dispose()` skips it even when one of its functions
is called `close`). A handle's functions only ask the page for that code's function, so the server gives one number to every
handle with the same code and function names, and a Worker that asks again and again adds nothing to its table. A
synchronous reply refuses a code handle by name (`not-applicable`), as it refuses a stream. A function of a code that streams its
result gives the page a `CodeStream`, which holds an async iterator the port cannot carry: in this build the server ends the stream and
answers `unavailable`, so a Worker that calls one is told at once and does not wait. A Worker that serves its own
`orivon` to a child relays the call and the handle up the same way.

**A Worker that starts a child serves its own `orivon` to it, and the call travels up to the page.**
`serveOrivon` finds a method only among an object's own properties, so a name inherited from
`Object.prototype` is never callable; the Worker's `orivon` is a Proxy, so `orivon-client.ts` gives
it a `getOwnPropertyDescriptor` trap that reports what `get` answers. What exists is still decided
once, by the page's server against the real `orivon`.

**Disposing the server closes every handle the Worker still holds**, so a killed child leaves no
slot open in the broker's per-app handle table.

**A forked module's first IPC messages wait until it has run, or until it listens for
`'message'`** (`runtime-fork.ts`): its code loads asynchronously, and in Node a child's top level
runs before any message is processed, while a top-level `await` on the first message must still
receive it.

**A forked child ends on its own as a Node child does** (`liveness.ts`): once nothing holds its IPC
channel (no `'message'` or `'disconnect'` listener, or the channel closed) and no timer, immediate,
fetch, `orivon.*` call or open handle is pending, it emits
`'beforeExit'`, then `'exit'`, and ends with code 0. Scheduling that must not keep it alive uses
the unwrapped `setTimeout` that `trackScope` returns.

**What holds a forked child or a thread** is one count, its `Liveness`, published under `FORK_LIVENESS_SYMBOL`.
It takes a reference for a pending timer, immediate or `fetch`; a pending read of a body `fetch` answered
(its reader, iteration, `pipeTo`, and what `tee` or `pipeThrough` make of it), never a body nobody reads; a WebCrypto
call, a WebAssembly compile or a body read by `text()` and the like; an `orivon.*` call in flight; a socket or server until
it closes or is unref'd (`../net/handle-ref.ts`, an open file holding nothing, as in Node); a referenced message port
or `BroadcastChannel`; a `Worker`; the IPC channel while something listens on it; standard input while it is read; a
watcher; and a `ChildProcess` (`../child-process/child-hold.ts`). The child ends two turns after the count reaches
zero: Chromium reports a rejection nothing handled between one timer and the next, and Node's child exits 1 for it.

**A child's timers are Node's objects** (`liveness.ts`): `setTimeout`, `setInterval` and `setImmediate`
return a value with `ref`, `unref`, `hasRef`, `refresh` (timers) and `close`, which reports a number when
asked, and `clearTimeout` takes the object or that number. A server library calls `refresh()` on its ping
timer and `unref()` on a keep-alive, so a bare id would end the child with a `TypeError`. An unref'd timer
does not keep the child alive. `trackScope` wraps the functions `../globals.ts` installed first, which return
the same kind of object on a page, where nothing is counted and `ref` and `unref` change only `hasRef()`.

**A thread ends on its own the same way, minus the IPC channel** (`runtime-thread.ts`): what
keeps it alive instead is a referenced port, `parentPort` or any other it was handed or made, and
an open `BroadcastChannel`. `node-port.ts`'s wrapper counts itself on the 0-to-1 and 1-to-0 edge of
`hasRef()`, never on every listener change, since the count would otherwise be taken twice. A
first `'message'` listener or `ref()` takes it; `unref()`, `close()` or removing the last listener
gives it back.

**`'exit'` comes after the thread's last message** (`thread-end.ts`). Messages and the end travel
on two channels that nothing orders, so the runtime posts an end mark on the public port behind
what the thread posted (at `parentPort.close()` too) and says so on its `'exit'`; the `Worker`
delivers up to the mark, then the uncaught error if there was one, then `'exit'`. A runtime that
announces no mark waits only for what was already sent, and an announced mark that never arrives is given up after a
quiet second. A terminated thread announces none: its `Worker` delivers what was sent before it ended.

**A rejection nobody handled follows `--unhandled-rejections`** (`rejection-mode.ts`), read from a
child's or a thread's `execArgv` and `NODE_OPTIONS`: `throw` (the default), `strict`, `warn`,
`warn-with-error-code` and `none`, as Node's.

**A `KeyObject` crosses as its bytes** (`key-transfer.ts`): a structured clone of one is `{}`, so a
port and `workerData` carry the type and the DER or secret bytes, and `crypto` in the receiving
realm makes the key again. `BroadcastChannel` and the platform's own calls do not.

**A port handed on takes what it had not delivered with it** (`node-port.ts`). A web port keeps what it has not
dispatched when it is transferred, so a wrapper reads its port only once it is started or asked for a message. What it
has read is out of the platform's reach: the wrapper then posts it into a new channel, hands that channel's other end
on, and relays between the channel and the port it still holds, in both directions and with each side's close. A thread
holding a relay stays alive until it ends, the relay being the port's only path. Messages are posted on a web port
through `forward` or `#send` and read through `#next`, after arriving through `#arrive`.

**A thread's working directory is the process's, as in Node** (`thread-hub.ts`): it starts in the directory
of the realm that starts it (`process.cwd()` there), and the root, which holds a control port to every thread, posts
the directory it is in when a thread is filed and each directory `process.chdir` moves it to after
(`ProcessHost.directoryChanged`, `globals.ts`). A thread has no memory it shares with the root, so the directory
arrives as a message: a thread that reads before the message is handled reads the old one. A thread's own `chdir`
refuses, as Node's does.

**A `worker_threads.Worker` nested in a forked child or a thread keeps that child or thread alive while
it is ref'd** (the default): `runtime-fork.ts` and `runtime-thread.ts` each publish their own `Liveness`
under `FORK_LIVENESS_SYMBOL`, which `thread.ts`'s `Worker` reads off `globalThis` at construction and
refs; nothing does on the page, where nothing here ever exits on its own. This,
`WORKER_THREADS_SYMBOL` (what a thread's own `isMainThread`/`parentPort`/`workerData` read) and
`THREAD_HUB_SYMBOL` (below) are registered symbols in `symbols.ts` and `thread-hub.ts`, leaf modules, so
every bundle's copy of the shim agrees on the same one and the page's `worker_threads` names them
without importing the runtime.

**Threads are numbered and registered by the thread hub** (`thread-hub.ts`). The root realm (the page,
or a forked child's main) holds a `RootHub`: the counter that numbers its threads 1, 2, 3 as Node does,
and a registry from a thread id to the control port that thread was started with. A thread that starts
threads holds a `LinkHub` over its own control port instead: it numbers them from blocks of ids the
root hands out (blocks start at 2**32, 65536 ids each: one with a thread's start, one more whenever the
thread has used half of what it holds, which it asks the root for over the control port), or from one
`SharedArrayBuffer` counter where the site is cross-origin isolated, which numbers every thread in the
order started, as Node does. A thread hands each thread it starts 16 ids of its own for the turns before
the root's block reaches it. It tells the root of each thread it starts, so an id never repeats and the
root can reach any thread by id. The ids last while the root answers: a root held in a synchronous wait
(`Atomics.wait` on a thread) cannot, and then a nested thread has only its 16. A nested thread's `orivon.*` calls are served by
whoever made its Web Worker, and it ends when that thread ends, whichever way: the
`ParentChannel` `runtime-thread.ts` hands `setupChildProcess` stops the threads on its `'exit'`.

**A forked child's threads are made outside it where the site is cross-origin isolated** (`hosted-workers.ts`
on the making side, `child-threads.ts` on the asking side). A child may block right after `new Worker()`, so the realm that started it (the page, or the
child host) holds the other end of the child's *maker port* and makes its Web Workers. Each Worker made that way
gets a maker port of its own with its start, so a thread's threads never wait on a blocked realm either, and they
end when that Worker does, whatever it was doing: terminating a blocked thread ends what it started. A child the
child starts gets a port from the same maker (a `thread-maker` message), ended when it ends. A thread the root
made itself asks over its control port as before, and the root ends what it asked for when it unregisters the
thread. A host of an older shim version gives its children no maker port, and such a child makes its own threads.

**A program or a fork that a forked child or a thread starts has its Worker from there too.** A Worker that is ended
while one it made still loads may stay in Chromium for good, with it and its program's memory, and a child may be
killed at any moment. So none makes a Worker for a child of its own: whoever ends it does so at once, and the root asks
each program to leave and ends it once its Workers are gone (`end-later.ts`). Such a child of an older host makes its
own and is given two seconds to leave them (`makes-workers.ts`). So does a child of a thread of a page that waits
(above): the page's loop would answer it only once the wait is over, which may be for that very child.

**A thread's run-time `require` answers `worker_threads`, `child_process` and `wasi` as well**
(`runtime.ts`'s `loadThreadBuiltins`, run by `runtime-thread.ts` before the thread's code): the shared registry
of `../polyfills/cjs-builtins.ts` leaves them out, and a string run with `eval: true` has no bundle to carry
them. They are imported where the thread starts, not with the runtime, because `worker_threads` reads the
thread's identity as it evaluates. The runtime cannot hold a copy of its own text (`launch.ts` does), so the
runtime's bundle resolves `launch.js` to `launch-self.ts` (`tests/runtime-bundle.test.ts`), which starts a thread
nested in such a thread from the `blob:` URL the runtime was started from.

**`eval: true` runs the string as a script in the thread's own global scope** (`runtime-thread.ts`'s
`runWorkerScript`): `var` and function declarations are globals, `this` is the global object, and
`module`, `exports`, `__filename` (`[worker eval]`) and `__dirname` (`.`) are globals beside `require`.
It is the engine's `eval`, so it needs the site's policy to allow `'unsafe-eval'`; where it does not,
the `EvalError` reaches the parent's `'error'` and the thread ends with exit code 1.

**What a thread reads about itself comes with its start** (`runtime-thread.ts`). The `Worker` settles the
limits it was given over Node's defaults and takes a structured clone of its creator's environment data when it is
constructed (`environment-data.ts`, which also makes a value that cannot be cloned throw `DataCloneError` from the
constructor, as Node does); the thread publishes both, with its `name`, under the registered symbols
`worker_threads` reads. A thread's `setEnvironmentData` writes to its own realm's map, so it reaches the threads
that thread starts later and never the one that started it. `workerData`, a message and a
`postMessageToThread` value are converted at any depth (`deep-map.ts`: plain objects, arrays, `Map` and `Set` are
entered, anything else is a leaf), so a port in a nested array reaches the thread in Node's shape, as it does in Node. What the package sends in place of a value (a signal, a key, a port with memory, a mailbox notice) is an object under a reserved key, and an app's own object with such a key is renamed for the crossing (`escaped`), so data always arrives as data. `thread-process.ts` gives the thread the `process`
Node has in a worker: `abort`, `chdir`, the six id setters and `umask(mask)` throw
`ERR_WORKER_UNSUPPORTED_OPERATION`, four debugger internals are absent, and the report names the thread; a
forked child keeps every one of them.

**A thread's ports all come from one copy of `node-port.ts`, the one its own `worker_threads` runs on.** The
runtime's bundle and the app's bundle each hold a copy of the file, so a port the runtime wrapped would not be
the app's `MessagePort`: `receiveMessageOnPort` would refuse it, `instanceof` would be false, and a transfer list
holding it would reach the platform as a wrapper. The runtime therefore publishes `parentPort` and `workerData` as
getters on the registered `WORKER_THREADS_SYMBOL` object that wrap on the first read, through the `ports` the first
copy of the `worker_threads` polyfill sets there (`ThreadPorts`, `symbols.ts`), and through its own copy only where
no such code has loaded. A `workerMessage` listener's ports are wrapped the same way. As a safety net for a thread
that loads more than one copy, the copies share one registry (`node-port.ts`): a web port has one wrapper, and
`instanceof MessagePort` answers for a port of any copy. The copy of `worker_threads` the runtime imports for a
run-time `require` (above) is not the first copy of a thread started from a module: it is imported with
`deferPorts` set, claims no `ports` and answers `parentPort` and `workerData` from the thread's globals when
asked, so the copy the module is bundled with wraps them and `Object.getPrototypeOf(parentPort) ===
MessagePort.prototype` holds there, as in Node. A string run with `eval: true` has no other copy, so the runtime's
copy takes the ports and `parentPort` and `workerData` are plain data properties of what its `require` answers.

**The stdout sink posts a copy of each chunk**, never the host's own array: transferring it would
detach it, and the host reads its length afterwards for `fd_write`'s byte count, which a libc
checks before writing again.

**`host.ts` acks an orphaned child's output itself, rather than let it block.** A child's next
chunk of a stream waits for an ack the PAGE normally sends once it reads the chunk
(`../worker/parent.ts`'s `OutputAcks`); once the page's port is gone nothing else ever will, so a
still-running child that keeps writing (any daemon logs) would otherwise hang at its very next
write. Closing the port flushes one ack per stream immediately (unblocking a write already
waiting), and every `output` message the Worker sends afterward gets its own ack in reply instead
of a relay to the dead port.

**`host.ts`'s own page<->host port must be closed-watched with `addEventListener('close', ...)`,
never the `.onclose` property.** Measured directly: a real Chromium renderer's `MessagePort`
dispatches `'close'` to a listener added either way, but under plain Node -- which is what this
file's own unit tests (`tests/host.test.ts`) run a `MessagePort` pair under -- only
`addEventListener` ever fires it; `.onclose = ...` is silently never called. `addEventListener`
is what both agree on, so that is the only form used here.

**A blocked thread reads its ports through shared memory** (`port-mailbox.ts`). A web port delivers only by
event, so where the site is cross-origin isolated and `worker_threads` is loaded, a port that leaves its realm takes
two growable `SharedArrayBuffer`s with it, one for each direction. The sender files each message (in V8's serialized
form, or as a record that only the web port carries) and then posts on the web port; `takeMessage()` takes records from
the memory, and the web message is dropped if its record was taken. The web message names its record only once a
receiver that knows the memory has taken the port; until then it is the value itself, so anything else that holds the
port reads it as before. What a wrapper had queued and posts again as it hands its port on is counted, never filed.

**A thread's own threads are made by the root** where the site is isolated (`hosted-workers.ts`): a Web Worker starts
only through its maker's event loop, which a thread that then waits never turns. The root also serves that thread's
`orivon.*`. A root offers this in the thread's start (`hostsThreads`); without it a thread makes its Workers itself.

**A `NodeMessagePort` owns the queue of what has reached it and nobody has read** (`node-port.ts`).
A started port delivers from the queue, one message to a task so what a listener awaits has run
before the next one is called (every task of a realm rings one platform channel the realm keeps, `nextTask`, and the
queue takes from its front in constant time, `fifo.ts`: a channel per task cost 30 s for 200k messages in
Chromium where the platform's own channel takes 1.2 s, and an array's `shift` is quadratic in a backlog); `receiveMessageOnPort` takes from it with `takeMessage()`, the one
reader of the queue. A web port delivers only by event, so the wrapper reads its port into the
queue once it is started or `receiveMessageOnPort` asks, and not before: a port that crossed a
realm answers `receiveMessageOnPort` with what it has already received since the first ask, never
with a message still on its way (a thread that waits in `Atomics.wait` and then reads a message
another thread posted finds none until it returns to its event loop, and the first call on a port
only starts the reading). What reaches a port nobody listens to or asks stays in the platform's
queue and travels with the port when it is handed on, as Node's own does. A pair made
by `createMessageChannel` has no web channel while both ends stay in the realm: `postMessage`
clones into the other end's queue before it returns. A web channel opens when either end is handed
to the platform (`rawPort()`, for a transfer), and the messages the leaving end had not read travel
through it first. A port that is read (started, or asked for a message) and is not one end of such
a pair cannot take the messages it has taken but not delivered with it when it is transferred: they
stay behind. A port whose other end has closed keeps what reached it and stays open while any of it is
unread: it closes (and emits `'close'`) once its queue is empty, whether delivered to a listener or read with
`receiveMessageOnPort`, so a thread that posts three messages and closes leaves all three readable on the
page's end, started now or later, read with `receiveMessageOnPort` or handed on, as in Node
(`tests/port-peer-closed.test.ts`). A pair in this realm learns it from the other end's
`close()`; a web port learns it from the platform's own `close` event, which Chromium fires with its
MessagePortCloseEvent feature (Electron turns it on) and not otherwise, so without it such a port delivers the
messages and never emits `'close'`.

**A wrapper's channel can be handed to another wrapper** (`detach()`, `node-port.ts`): the new wrapper has what had
reached the old one, the end it is paired with and the web port under it (still read when the old wrapper was reading
it, now into the new queue), and the old one sends and delivers nothing, holds no reference and closes nothing the other
end can see. A port that is not a wrapper but stands for one (`standInFor`, `wrapperOf`) is read by
`receiveMessageOnPort` and carried in a transfer list as the channel it stands on. `takeMessage()` is the one reader of
the queue and `emit('message', ...)` the one delivery. A port that has left in a transfer list (a message, a
`Worker`'s `transferList`, `postMessageToThread`: `transferredAway`) is closed as Node's is, so `detach()` answers
`undefined` for it; the registry the copies of this file share holds the wrappers, the ports that stand for one and the ports
that left.

**`postMessage` refuses what Node refuses before it posts**: a transfer list naming an object
marked untransferable (`../untransferable.ts`) and a value holding an object marked uncloneable
(`../uncloneable.ts`), each with Node's `DataCloneError`. The exported `BroadcastChannel` is a
subclass whose `postMessage` checks the second (and which adds Node's `ref` and `unref`), and `new Worker` checks `workerData` the same way before it unwraps
the ports in it (the unwrapping copies a container, and a copy carries no mark). The platform's `structuredClone` and a bare
`postMessage` never read either mark: a global is never patched.

**`postMessageToThread` rides the thread hub** (`thread-messages.ts`, `thread-hub.ts`). The root
realm holds every thread's control port; a thread posts up the one it was started with and the root
forwards to the target's port, so a message between two threads takes two hops, as Node's takes
them through the main thread. A verdict port travels with the message, the buffers and ports of the
transfer list ride along, and whoever runs the target's `process.on('workerMessage')` listeners
answers on the verdict port. The thread runtime sets its end up (`installThreadMessages`) and the
root answers once per realm (`installRootRouter`, called when the `worker_threads` module loads
there). A listener on `workerMessage` does not keep a thread alive, as in Node.

**The Worker of a component holds one instance, and one call is in flight in it.** A call that
suspends in `uses.call` (or a poll) leaves linear memory and the compiler's shadow-stack pointer
where it stopped; a second entry would run on top of that and corrupt it or trap. So the host
document queues calls (`integration-component-host.ts`) and posts the next only when the last has
answered, and the Worker answers `limit` to a second one that arrives anyway, which only a host that
is not this one could send. A call that passes its deadline cannot be asked to stop, because a loop
in WebAssembly never yields: the document terminates the Worker, rejects that call `timeout`, and
starts a fresh Worker for the next. A queued call whose deadline passes is dropped without being
sent. A stopped Worker costs a restart: its instance, memory and anything it held but did not write
to its files are gone, and the first call after it pays the start again.

**The background instance is a second Worker, not a second call.** A component that exports
`background.run` is started there once the person's Background execution switch is on. It shares
the files of the host's session and nothing else: it serves no call, and the calls it makes
through `uses` are made on the integration's own behalf, never for a call another instance serves.

**What the browser retired is told to the instance that serves calls, as a call is.** `forget(partitions)` and `clear()` of
`integration-component-host.ts` wait in the same queue as the calls, so one entry is in flight: a call asked before one runs
first, and what it kept under a retired stamp is dropped by the erasure behind it. The Worker calls the
component's `forgetting` export (`forget`) or its `clearing` export (`clear`) by name and answers `done` only once it has returned,
`unsupported` when the component does not export it, and `failed` for a trap or a throw. An export jco was not told is
asynchronous would trap at its first suspending import each time it was called, so it is refused at load, read as missing
(`unsupported`), and the host document logs why once; the component still loads and serves its calls. A Worker the browser ended
(a withdrawn grant) posts `component-failed` alone, for a call or an erasure, so the failure ends the entry the document is serving and no
answer lets the next entry go to a Worker about to stop. A failure rejects, never resolves, so the browser keeps
owing what it was not told. An erasure that outlives `ERASE_MS` once it is the entry in the component stops the Worker as a call that outlives its deadline does; one that waits is ended only when nothing before it has settled for `ERASE_MS`, so the 64 batches of a Clear are each given the time and do not share one window. A
component with no `clearing` export is not wiped: its files hold what it keeps on its own account too, so the caller tells it every
stamp it was handed instead.
The background instance shares the component's files and is inside its `run`, which a second entry would corrupt, so an
erasure stops it before it reaches the component. Its listeners are told so with `'erasure'` as the second argument, which is no ending of
the component's own: the supervisor starts a fresh one over the files the erasure dropped, with no ending reported, no strike and its
wait unchanged. They are told once no erasure runs or waits, so erasures asked together are one stretch with no instance (a Clear asks the component's clear first and the stamps only once it said it has no such export, so one instance may start between the two, and the first batch stops it again); a
`background.start()` asked while one runs or waits resolves `false` and starts nothing, and its listeners are told the same way afterwards. An instance stopped before it said it was ready, by an erasure or by `background.stop()`, settles its `start()` with `false`.
An instance that was not running is left alone.

**A component's sockets are requests to the host document, and the document decides.** `socket-binding.ts` is `orivon.net` for
`wasi:sockets` inside the Worker, and each call becomes a `component-net` message that `integration-component-net.ts` answers in
the host document over the browser's sockets for the integration. The Worker is given a binding only when it was started
`egress`, a flag the document sets from what the browser says at that start (`integration-component-host.ts`'s `egress`), so a
Worker started after a take-back is socketless and its glue naming sockets is refused (the document answers `egress` for an integration
that holds a connect grant or any socket grant). A Worker for a run before any grant exists
(an install testing a network node) is started `offline` instead: its glue may name sockets so the component can be started and
tried, and the document, holding no network for it, answers every request `denied`. A read is one request for at most 64 KiB
and a write one request of at most 64 KiB: bytes travel as messages between the Worker and its document, never on the host's
channel of calls, and the document tells the browser a byte was consumed only when a read hands it over, so the broker's credit
window still bounds what is buffered. The Worker is untrusted, so the document checks every request, names a socket by a number
of its own, and caps a session at `MAX_SOCKETS`, the connections still opening counted with the open ones. A listener and a datagram socket are requests like a
connection: `listen` and `udp-bind` name a port and a scope, `accept` waits for one accepted connection and `udp-recv` for one datagram
(each is a socket of the session, so it counts against `MAX_SOCKETS`), and `udp-send` sends one. The browser asks the broker for the
bind under the integration's name and refuses it as it refuses a site's: by the ports and scope of the grant the integration holds, so
a `network` bind that no grant covers is refused `denied`, and `../bind-scope.ts`'s retry on loopback asks again at the narrower scope,
which a grant covers or does not. A bridge with no bind members refuses the request `denied`. Connections are asked of the browser one
for each `accept` that finds none waiting, so the listener takes nothing the Worker has not asked for, and a connection that arrives
with no room is closed; the `accept` it was for is asked of the browser again once a place is free. A send the browser refuses answers the waiting `udp-recv` with its destination, so a program under a grant that names hosts is reached by name (`../wasi-p2/by-name.ts`); the counts of datagrams dropped and refused stay with the browser. A revoked grant is read as `WasiTerminated`, and the Worker reports itself failed so the document stops it and closes
its sockets.

**A component's answer is untrusted until its table is checked whole.** `integration-value.ts`
checks the table rule (every node but the root listed exactly once, by a container at a lower
index) before expanding any node, so a cycle, a shared node or a table past `MAX_NODES` is refused
`invalid` and never walked.

**A component says what it is doing through `orivon:integration/progress`, and the host takes the line only for the call it is serving.**
The import's `report(serving, detail, fraction)` never throws and cuts the text to `PROGRESS_TEXT_LENGTH` before posting it to the host;
[`integration-component-host.ts`](integration-component-host.ts) accepts it from the provider role only, for the call id it is serving
now, and hands it to that call's context, where the rest of the path is the one a page-hosted integration takes.

**A component says more of its answer through `orivon:integration/answer`, under the same rule as `progress`.**
`prove(serving, block)` posts a `component-prove` (a block above 9007199254740991 or below 0 is not sent at all, so the answer stays unproven) and
`unavailable(serving, words)` a `component-unavailable` (the text cut to `ANSWER_WORDS_LENGTH`); both never throw. The host hands a mark to the
`prove` of the context of the call it is serving, if the context has one, and keeps the words for that call only: they ride on the error of a call
that ends `unavailable`, as its `words`, and on no other failure. What the browser lets a page read of them is its own rule, never the shim's.

A call that asked for proof (`ProvidedCallContext.proof`, `'with'` or `'only'`) reaches the component in the `proof` of its `call-context`, in the spelling the world gives `proof-ask`, and a call that asked none carries no `proof`.

A call that serves a site (`ProvidedCallContext.partition`, the opaque stamp of the space the browser keeps for it) reaches the component in the `partition` of its `call-context`, which is the only way the component can name what it kept when the browser later retires the stamp (`forget`); a call that serves no site carries none.

## A transferable AbortSignal

A web channel cannot carry an `AbortSignal`. A signal `util.transferableAbortSignal` marked
(`../transferable-signal.ts`) is sent by `signal-transfer.ts` as a plain object holding the far end of a channel of its
own, into which the source posts its abort and reason; the receiving end makes a signal from it, marked in turn.
`node-port.ts`, `thread-messages.ts` and `../child-process/thread.ts` pass every message and transfer list through it.
The platform's `structuredClone` and the page's own `postMessage` do not.

## A child's stdin

A web message reaches a thread only between turns, so a child blocked in `readFileSync(0)` would never see one. In a
cross-origin isolated app a child's input is a ring in shared memory (`stdin-pipe.ts`), 64 KiB as a pipe holds:

- **One writer:** the parent (`../child-process/child-input.ts`), or the child host for a child it runs, since a
  `SharedArrayBuffer` cannot cross to it from the page. `write` calls back once the bytes are in the ring, so the
  parent's stream answers false while the child is behind.
- **Input as messages** (a thread, a child the host runs, an app without shared memory): the child sends `stdin-ack` for
  what it has read, and `write` waits once more than 64 KiB is unread. A stream or descriptor wired to a child's stdin,
  or to a pipe past stderr, is read no faster.
- **Several readers, one position:** `process.stdin` (`stdin-stream.ts`) takes from the ring only when it is read, and
  synchronous reads take what the stream already holds first. A child given `stdin: 'inherit'`, and every thread, gets
  the same buffer as its descriptor 0 and takes from the same position. A WASI program reads it through `PipeReader`, a
  WASIX one through `wasix-input.ts`, which takes nothing ahead of the program.
- **Without shared memory** input crosses as `stdin` and `stdin-end` messages, and a synchronous read with nothing
  arrived is `EAGAIN`.
