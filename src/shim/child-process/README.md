# `src/shim/child-process/`: Node's `child_process`

**What lives here.** The `child_process` module target ([`../module-map.ts`](../module-map.ts)). A
child is WebAssembly or JavaScript in a Web Worker ([`../worker/`](../worker/)), never an
operating-system process
([`ADR-0040`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0040-native-shaped-node-features-run-as-webassembly.md)):
`spawn`, `execFile` and `exec` run a WASI program from the app's bundle over [`../wasi/`](../wasi/),
a WASIX program over [`../wasix/`](../wasix/),
or a WASI 0.2 component over [`../wasi-p2/`](../wasi-p2/), the last two of which can open sockets; `fork` runs an
app module with `process.send` and an IPC channel. Durable: no Electron API.

Also `thread.ts`'s `Worker`, `worker_threads`' target (`../polyfills/worker-threads.ts`), not
`child_process`'s: it lives beside `fork` because it wraps the same `ChildProcess` and reuses
`spawn.ts`'s `launchChild()`, minus IPC and plus its own `parentPort` `MessageChannel`. It checks its
arguments in Node's order and with Node's messages (`worker-exec-argv.ts` holds the flag names `execArgv`
may carry, `worker-resource-limits.ts` the limits it reports), numbers each thread through the thread hub
(`../worker/thread-hub.ts`), starts `eval: true` strings and threads nested in a thread, and has the
members of Node's `Worker` prototype.

Also the halves of an Electron utility process that need the Node layer, which
[`../../shim-electron/`](../../shim-electron/) may not import: `utility.ts`, the page's launch,
handed to [`utility-process.ts`](../../shim-electron/utility-process.ts) (`utilityProcess.fork`)
through its `registerUtilityLaunch`; `utility-runtime.ts`, what runs in the Worker;
`utility-address.ts`, the address the process has of itself; and `utility-worker.ts`, the script
that Worker runs first, which a build places (`orivon-shim/electron/utility-process`). They live
beside `fork` for the reason a thread does: the same `ChildProcess` and `launchChild()`, and always
a Worker of the page itself. They are no part of the `child_process` module: `index.ts` imports
none of them.

`host-client.ts` is [ADR-0046](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0046-an-app-s-children-live-until-its-last-page-closes.md)'s
page-side half: the connection handshake to the app's own child host, and the remote-Worker
adapter `launchChild()` (`spawn.ts`) routes a spawn or a fork through alike, whenever a host
answers. Where none does (a page outside Orivon, a Worker's own nested children, a unit test),
`launchChild()` starts a same-process Worker exactly as it always has. A spawn's own program is
loaded by whichever side actually starts the Worker -- the page for a same-process Worker, the
host for a host-routed one ([`../worker/host.ts`](../worker/host.ts)) -- since a compiled
`WebAssembly.Module` cannot cross the page -> host hop. `thread.ts`'s `Worker` never asks for a
host connection at all: a thread stays local to whatever created it, so a `SharedArrayBuffer` or a
shared `WebAssembly.Memory`/`Module` in its `workerData` never has to cross into another process.

`host-locks.ts` is the same page's way to the locks of files the host's programs hold ([`../wasix/README.md`](../wasix/README.md), "File locks"): one
connection over the same bridge, made when a program of the page's own partition first locks a file.

**A child's pid is the number `process.kill` reaches it by** (`pids.ts`). The page is pid 1 and a child takes the next number from 2,
given back when it ends; `process.kill(pid, signal)` and `process._kill` look the pid up in the realm that started the child (a
forked child that starts children of its own sees those, never the page's or a sibling's) through the slot
`Symbol.for('orivon.process.pids')`, since `globals.ts` may not import this folder. Any signal but `0` goes to
`ChildProcess.kill`, which ends the child or delivers the signal ([below](#stdio-and-signals)); with no `child_process` loaded the slot is unset and every other pid
is `ESRCH`. A `worker_threads` thread is no child (`ChildOptions.thread`): it takes no pid, and `process.getActiveResourcesInfo()` and
`_getActiveHandles()` list the `Worker` as Node does, as one `'MessagePort'` while it is ref'd, running and has a `'message'` listener.

**A spawned program's directories.** The app's files are its `/` and also `/orivon/app`, the path
the app's own code holds them at, so a program given a path in either form finds the same file
(`spawn.ts`'s `preopensFor`).

**What it depends on.** [`../../contracts/`](../../contracts/) (types), [`../worker/`](../worker/),
[`../wasi/`](../wasi/), [`../wasi-p2/`](../wasi-p2/) (`run.ts`, to check a component's jco output), [`../wasix/`](../wasix/) (which programs are its own, and the signal names), `../fs/paths.ts`, `../fs/open-files.ts` and the handle's type, [`../shell/`](../shell/), `../node-errors.ts`, `../errors.ts`,
`../orivon-global.ts`, `../warn-once.ts`, `../untransferable.ts`, `../uncaught.ts`, `../polyfills/module-proxy.ts`, and the `buffer`,
`events` and `stream` polyfills.

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README. The `utility*.ts` files alone import [`../../shim-electron/`](../../shim-electron/)
(the seam to `utilityProcess.fork`, `MessagePortMain`, the emitter), and nothing of the
`child_process` module imports them.

**An Electron utility process** runs a file the app lists under `electron.processes`, in a Worker
that runs `utility-worker.ts` first: the Node layer of a forked child, and every built-in the
page's shared runtime carries, so a bundle built with the modules shared finds each through
`globalThis.__orivonElectron.runtime.require`. The Worker is a classic one for a process built as a
classic script and a module one for a process built as an ES module; the one script serves both.
Around the process's code (`utility-runtime.ts`): `process.type` (`'utility'`), `process.argv`,
`process.env` (the Worker's own directory variables under the ones `fork` gave),
`process.parentPort`, and a `require` that also answers another listed file by the absolute path
the app has for it, as its bundle, run once. A Worker cannot intercept `import()`, so a build does
two things for that:

- it lowers `import()` to `require` (esbuild's `supported: { 'dynamic-import': false }`), so an
  `import(path)` it cannot read calls the Worker's `require`;
- it gives a classic bundle the global name `__orivonElectronProcess`, where the Worker reads the
  bundle's exports once `importScripts` has run it.

An ES-module bundle is answered as a promise of its namespace, which the lowered `import()`
resolves to; a plain `require` of one gets that promise. A process built as an ES module loads only
listed files built as ES modules, since a module Worker has no `importScripts`.

**The Worker of a utility process starts from a `blob:` script** of one statement, which loads the
site's script: `importScripts` in a classic Worker, an `import` in a module one. Every other child
starts from a blob too ([`../worker/`](../worker/)). A Worker started from an address of the site
answers to the headers the host sent with that one file, and a cross-origin isolated page may start
a Worker only from a response that carries an embedder policy of its own. A blob takes the page's
policies, so on a host that serves the built folder as plain files the process starts, and is
isolated where its page is. The engine's own address for such a Worker is the blob's, so
`utility-address.ts` gives the scope the address of the site's script, as a Worker started from
that script has it: `location`, and a relative address given to `fetch`, `importScripts`,
`Request`, `XMLHttpRequest`, `Worker`, `WebSocket` or `EventSource` resolves against it.
`import.meta.url` and a relative `import()` are those of the script that holds them, which is
loaded by its own address, so they need nothing. A Worker whose script the browser refuses before it
runs gets an `error` event with no message and no cause; the start's error then says the browser
gave no reason, names the site's script, and says to check that the host serves it and the headers
it sends.

What the process posts, its output and its end travel the Worker's own channel, in the order sent;
what its parent posts travels a `MessageChannel` the process starts reading at its first `message`
listener (`utility.ts`). The process ends by `process.exit`, by its parent's `kill()`, or by an
error nobody caught, whose stack goes to its `stderr` before it ends with 1; one with nothing
pending keeps waiting for a message. A synchronous file call, and so a database file of
`node:sqlite`, works in this Worker where it works in any: in a cross-origin isolated app
([`../worker/`](../worker/)).

**How a command resolves** (`program.ts`): a path on the app's own origin, tried as given and with
`.wasm` added. A preview1 program runs, on the WASIX host when it imports a shared memory, the WASIX calls or `wasi_unstable`; a WASI 0.2 component runs from the jco output the port
ships beside it, under `<program>.p2/`, which may also be shipped alone ([`../wasi-p2/`](../wasi-p2/)
says how, and a raw component refuses as `ENOEXEC` naming the command); a native program (ELF, PE, Mach-O, a `#!` script) is
refused by name as `ENOEXEC` with `reason: 'excluded'`; anything missing is `ENOENT`, Node's own
answer, so "is the tool installed" checks take their ordinary branch. A port whose code spawns a
computed path ships the WebAssembly build at that path, or its bridge rewrites the path.

**`spawnSync`/`execSync`/`execFileSync`** run the child somewhere else while the caller waits, through
`spawn-sync.ts`'s `runSpawnSync` over the same `spawn` as every other child. `execSync`'s line goes to the shell, and
`options.shell` sends the other two there, as in Node. Where the child runs:

- **On a page** (`sync-page.ts`), in the synchronous file helper ([`../fs/`](../fs/), "Large files on the page"). The
  helper runs on the browser's version of the shim, so it loads the module that runs a child (`sync-run.ts`) from
  `orivon-shim-sync-run.js` beside its own file; the plugin writes that file into a bundle's output folder when the
  program names one of the three, and holds its entry until the helper is up (`../bundler/sync-agent.ts`). The site's
  manifest lists both files in `assets`. The page
  spins until the answer is in the helper's reply file, a `timeout` is kept by its clock too, and what Node writes to the
  parent's streams arrives with the result. A call before the helper is up refuses by name.
- **In a Worker of a cross-origin isolated app**, over its synchronous channel
  ([`ADR-0016`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0016-synchronous-file-reads-are-permitted.md)'s
  amendment), served by the side that started the Worker.
- **Anywhere else** they refuse by name: that thread cannot wait.

**A shell** ([`../shell/`](../shell/)) runs `exec`'s and `execSync`'s line, a `spawn` or `execFile` with `shell`, `sh -c`, and
a utility spawned by name where the app ships no program of that name (`shell.ts` decides which).

**Refused by name:** `'ipc'` or a stdio entry past stderr for a WASI preview1 or 0.2 program or the built-in shell, a synchronous child's stdio entry past stderr, and a `fork` `execPath` that does not name Node. Of these, what Node would run is no throw at the call:
`spawn`, `execFile` and `exec` return a child that fails with the refusal, as Node's does when its program or shell cannot
start (`'error'`, then `'close'`, and the callback first). A `uid` or `gid` other than the program's own throws Node's `EPERM`
at the call.

## A program of the site's own, in the page

`spawn(path, args, { inPage })`, which Node does not have, runs a WASIX program the site serves in the page and ends it with the
page (`in-page.ts`); without it a child runs in the app's child host until the app's last page closes. The child is an ordinary
`ChildProcess`, on the Worker of a WASIX program's kernel. `in-page-option.ts` checks the option at the call (`in-page-files.ts`
its files, `in-page-checks.ts` what each member is made of):

| Member | What it says |
|---|---|
| `sha256` | The program's hash. Nothing of it runs before all of its bytes are read and have this hash |
| `sums` | `{ length, size, sha256: [...] }`: the SHA-256 of each `size` bytes of the program, the last piece being what is left. The program is then checked while it comes and not after, by the Worker that will run it. What the list says decides, and nothing says that `sha256` beside it names the same bytes: what was read so is kept for starts that give the same list, and is no answer to one, or to a file of `files`, that names the program by its hash alone. |
| `url` | Where the site serves it, where that is not the command. A list is a program in several parts, whose bytes one after another are the program: a file of a site holds 64 MiB at most |
| `path` | Where the program is a file to itself and what it starts, `/usr/bin/<name>`: `/proc/self/exe` answers it, and `posix_spawn` of it starts it again |
| `files` | `[{ path, url, sha256 }]`, each fetched by itself, 64 at a time; `url` may be a list here too. With a `size` a file is fetched when it is opened, as below |
| `archives` | `[{ url, sha256, files: [{ path, offset, size, mode? }] }]`: many files as one. An archive is fetched and checked once for the page, kept in memory every kernel of the page shares, and none of its files is copied before a program reads it |
| `packs`, `gzip`, `gzipOnly`, `ahead`, `sockets`, `devices` | below |

Without `path`, an `argv0` that is a path says which file the program is to itself: list the program among `files` at that path, and `/proc/self/exe` answers it,
so that a program finds what lies beside it. It stays the address the site serves where another file is at that path, and for an `argv0` that is a bare name.

The files are read-only, those that are WebAssembly programs or `#!` scripts executable (0755) unless an archive says another
`mode`, and only those of the start itself. All of it comes from the site's own origin, asked of the browser's cache first
(`cache: 'force-cache'`), so that a site that names its files by their hashes is read once, and of the server again where the
answer is refused or another file ([`../worker/site-bytes.ts`](../worker/site-bytes.ts), for the page and the kernel's Worker alike).

**Where they may lie.** Below `/orivon/app`, among the app's files: what the app has at such a path itself, a link
included, is not seen while the program runs and stays as it is; a shipped file gets no second name (`link` is `EXDEV`), and a
folder that holds one is not renamed (`EACCES`). Or below `/usr/`, for what is the program's own and no file of the project (its
library, its data, `/usr/bin/<name>`): those are in the kernel's memory
([`../wasix/kernel/vfs/made/brought.ts`](../wasix/kernel/vfs/made/brought.ts)), are never written to the person's computer, never
show under `/orivon/app`, stand behind a file the app's own folder has at the same path, and are seen by that program
and what it starts alone. They are root's files to the program, as those below `/orivon/app` are (0644, or 0755 where they run; `EACCES` for writing, moving, removing or renaming over one, `EEXIST` for making something at its name),
and a folder they are in takes files of the program's own, which the app's folder then keeps ([`../wasix/README.md`](../wasix/README.md)). Every other place is refused at the call, and so are `..`, `.` and an
empty segment, a path given twice, and a file inside another file: `/etc`, `/proc`, `/dev`, `/bin`, `/tmp` and the rest of
`/orivon` are the kernel's or the app's to answer.

**A file listed with its `size`** (and `mtime`, `executable`) is there for the program from the start, listed and `stat`ed
with no request, and fetched when the program first opens or reads it (`../worker/later-files.ts`, in the kernel's
Worker), in either place. It is checked whole by its SHA-256 before a byte is given; one with `pieces: { size, parts }` is served as parts,
each a file of the site with a sum of its own, and a read fetches the parts it meets. Without `pieces` its `url` is one address.
A failure is `EIO`, one line on the console, and tried again at the next open. At most 64 MiB of
files no program has open are kept in memory.

Small files of that kind can travel together. `inPage.packs` lists files of the site that carry others, each with a `path` of its own
that the program never sees, `sha256`, `size`, and `url` or `pieces`; a file with `in: { pack, offset }` is the `size`
bytes at `offset` of that pack. The pack is what is fetched and checked, once for all its files (in pieces, only the pieces
a read meets), and it counts against the 64 MiB as one file. A read within one part is a view of the pack's bytes, not a
copy. The file's own `sha256` only names it. An archive is there before the program runs and is held by the page for every start; a pack
is fetched when one of its files is opened, by each kernel for itself.

`gzip: true` on an entry of `files`, `packs` or `archives` says that what the site serves for it is a gzip copy, of the whole or of each
piece, unpacked here; `size`, `offset` and every `sha256` are of what the copy holds. A host that compresses nothing it sends then sends less,
and a site has less to keep. Name such a file with no `.gz` at its end: some hosts answer that as an encoding, which works too, and a site's build may take it for the copy of another file.

`inPage.ahead`, a list, names the paths (`path#2` for a piece) of files or packs to fetch before they are
asked for, six at once at low priority. A program started with `ORIVON_FILES_LOG=1` writes a line, `orivon-file-opened
<path>`, for each file it first reads: that is where such a list comes from.

The page reads the program once, and the first
start's Worker compiles it and hands the result back for the next, so this thread neither compiles nor rewrites it. A start
the boot made early (`BootConfig.early`) is taken by the first `spawn` that says the same hash, command, `argv0`, known
arguments, `env`, `cwd`, pipes and files, and that has no archive, no `path`, no file with a `size` and one `url`. A refused start is `'error'` (`ENOENT`, the reason after Node's words,
`orivonCode` where Orivon refused), then `'close'`; a forked child, a worker, `shell` and the synchronous calls refuse the
option by name.

`inPage.gzip` names a gzip copy of the program, fetched and unpacked in its place where the server sent the program
uncompressed. With `inPage.gzipOnly` the site holds that copy alone and nothing is asked for at the program's own path,
which is how a program past the 64 MiB a site's file may hold is served. The SHA-256 is the program's. A program published rewritten (`../wasix/kernel/programs/runnable.ts`) is compiled
by the page while it arrives, which is what lets the browser keep its compiled code for the next visit.

`inPage.sockets: [{ path, port }]` has the page serve Unix socket paths the program connects to: the port goes to the
program's kernel, and the page gives its other end to whoever serves (`in-page-sockets.ts` checks it,
[`../wasix/README.md`](../wasix/README.md) says what crosses). At most 16 paths; a port is used by one start.

`inPage.devices: [{ path, port, describe, joydev }]` has the page serve input devices (`/dev/input/eventN`, and `jsN`),
each fed over its port (`in-page-devices.ts`). At most 16.

`inPage.ahead: true` is for a program started once with large files (a language runtime and its library). Where the page
holds nothing of the program yet, the Worker is sent a `prepare`: it reads the program and the files itself, compiles the
program as it comes, which lets the engine keep the compiled code of an earlier visit (not of a program in parts), checks each hash and hands none of
it to the page, so no copy is made and no time is spent reading before the Worker runs. A program that is no WASIX one is
then refused in the Worker's words. With `inPage.gzip` the page reads the program all the same.

### What the page hears of it

Beside Node's events the child has four of its own, so that a page can show a server a program runs, or say why there is none,
with no connection of its own and so no permission to make one. A program run by the app's child host tells of the last three too.

| Event | Given | When |
|---|---|---|
| `loading` | `{ loaded }` | Bytes of the program, its files and archives have come, `loaded` in all since the start, as the site serves them and the program's own unpacked. None for what the page holds already, nor for files with a `size`, which the kernel fetches |
| `listening` | `{ address, port, family, outside }` | A program of the family listens on a TCP port. Sockets that share one are told of once. `outside` is false where the site may not listen there and only the family reaches it |
| `unlistening` | the same | The last of them no longer does: it closed, or its program ended. A program may take a port for a moment to see whether it is free, so what is to be shown is shown a little later |
| `refused` | `{ syscall, address, port, code }` | `listen`, `connect` or `getaddrinfo` was refused: `EACCES`, the site was not given that permission, or `EADDRINUSE` of a `listen`, another program of the computer has the port. `address` is the name the program looked up, where it did. The program has its own error all the same |

They come from the kernel's sockets ([`server-news.ts`](../wasix/kernel/sockets/server-news.ts)). A Unix socket and UDP are not told of.

### The program behind a name

`setProgram(name, { url, sha256, sums, files, packs, archives, path, env, ahead, gzip, gzipOnly })` ([`../programs.ts`](../programs.ts); a bundle of the esbuild plugin imports it from
`orivon-node-shim/programs`, any other from `orivon-shim/node/programs`) says once for the page that `name` is a program the
site serves. It is started with `inPage` by everything that names it:

```js
import { setProgram } from 'orivon-node-shim/programs'
setProgram('node', {
  url: ['/runtime/node.0', '/runtime/node.1'],
  sha256: '<of the two together>',
  archives: [{ url: '/runtime/project.pack', sha256: '<hex>', files: [{ path: '/orivon/app/index.js', offset: 0, size: 812 }] }],
  env: { HOME: '/orivon/app' }
})
```

- `spawn` and `execFile` by the name, by `path` (`/usr/bin/<name>` where not given) or behind `env`, a command of `exec`'s line,
  and a script whose first line names it, whether the app's folder holds the script or the program's own files do (`npm` at `/usr/bin/npm`);
- for `node` also each path `node` has here, `process.execPath`, which becomes its path, and `fork`, whose channel is Node's
  own at `NODE_CHANNEL_FD`, JSON lines whatever `serialization` asks for.

`startProgram(name, args, options)`, from the same module, is `spawn` for those names alone (`page-program.ts`): the same options
but `shell` and `inPage`, the same child, and a name nobody has set throws. A page that imports it and not `child_process` is 1.8 MB of script and not 11.7, since
neither the built-in shell nor the Worker for JavaScript is in it ([`launch-here.ts`](launch-here.ts), [`../worker/launch-wasix.ts`](../worker/launch-wasix.ts)).

`prepareProgram(name)`, from the same module, has the program read, checked and compiled now, with the files a start waits for: a page that puts files in
place before it starts the program does both at once. A start made meanwhile takes what is on its way and tells of it (`loading`). It rejects where something
cannot be read, and the start that follows asks again.

`env` is under the environment the caller gives. `sockets` and `devices` are refused: a port is given away once, so they belong to the
`inPage` of one `spawn`. Another program under a name or a path that has one is refused, since the first may be
running and starting itself by that path; the same bytes again take the new files. The synchronous calls refuse such a command by
name, and `execSync` of a line, which another realm runs, knows no such name. The built-in shell reads the app's own folder and not
what a program brings: a line that works on those files is run by a shell the program starts. A page that calls `setProgram` for
nothing changes nothing, and a `worker_threads` thread is what it was.

## A handle sent with a message

`send(message, handle)` keeps the handle where it is, since a page has none to give away, and makes a `net.Socket`,
`net.Server` or `dgram.Socket` of the same kind on the other side, over a channel of the app with a random name
([`../origin-channel.ts`](../origin-channel.ts), which the fork's own message link carries to a child the browser runs apart)
(`send-handle.ts` for the protocol, which is Node's `NODE_HANDLE` and its acknowledgement; `passed-*.ts` for each kind). A
socket sent without `keepOpen` is detached from the sender, as Node's is; the connection's own failure still reaches it
and, through it, the receiver. A connection of a shared server that its receiver never opened (it was closing or ended)
goes to another that listens, and the receiver's death closes those it had opened. A shared server or datagram socket takes turns
between those that listen, and stays open while any of them does, the sender's `close()` included. A write on a received
socket ends once the sender's side has passed the bytes on, so a message sent after it finds them written. The classes are
found by registered symbols (`../net/passable.ts`): a child holds a copy of `net` beside its runtime's.

## `node` as a program

`spawn` of `process.execPath`, `node`, `node.exe` or `/usr/bin/env node` (`node-program.ts`) runs JavaScript in a forked
child, unless the page has set `node` to a program of its own ([above](#the-program-behind-a-name)). A script the site serves, with no `-r`, `--import`, `-p` or `-c`, is forked as it is. Everything else (`-e`, `-p`,
stdin, a file of the site's folder) runs in `node-runner.js`, which `shimAssets()` lists as `orivon-node.js` and the site
serves at its root or beside its page. The runner is plain JavaScript with no imports and reaches Node's modules through the
child's `require`, so it works with whatever runtime the child host runs.

**The command line** is read in `node-arguments.ts` against the names Node has (`node-flag-names.ts`): a flag either acts,
or is kept in `process.execArgv` and does nothing, or ends the child as Node ends on a bad flag (status 9), as does one
that would have `node` run something else (`--run`, `--test`). `--env-file` is read from the site's folder before the
child starts, then `NODE_OPTIONS`. What `spawn`, `fork` and `execFile` refuse at the call is in `validate.ts`, and a
child with no `cwd` starts in its parent's directory (`directory.ts`).

## `stdio` and signals

`stdio.ts` reads `stdio` as Node does. A Worker has no descriptor, so a descriptor or a stream is wired in the parent: output
is written into it (`'exit'` waits for the last write) and input read from it. A descriptor's file is held for the child from
the call of `spawn` until it ends, so the parent may close its own copy at once, as with Node's duplicate. A child with no input of its own is sent an
end of input.

A Worker cannot be sent a signal. [`../child-signals-install.ts`](../child-signals-install.ts), which `fs`, `net` and this module import, every child bundle of the plugin runs, and the
Worker's runtime runs itself, tell the parent which signals the child listens for; `kill` then sends such a
signal on the package's own
messages (`ipc-shim`, which also carries passed handles and their acknowledgements, so no message of the app can be
taken for one) and the child decides how to end. A WASIX program handles signals itself
([`../wasix/`](../wasix/)): once it runs, every signal but `SIGKILL` is sent to it, and it ends with its own code or by the
signal. Every other case ends the Worker at once. `ChildProcess.kill` is the one place that decides (`child.ts`).

**A terminal.** `spawn`'s `terminal: { columns, rows }`, which Node does not have, shows a WASIX program in a terminal of
that size: its descriptors 0, 1 and 2 are one terminal, whose whole output arrives on `stdout`, and `child.resize(columns,
rows)` tells it of a new size. Every other program, a shell's included, has none and ignores it.

A pipe past stderr (`stdio[3]` and up, for `fork` and a spawned `node`) is carried as messages between the two ends,
with a window of 256K; the child reaches it through `fs` or `new net.Socket({ fd })`. An end that is closed fails what
the other writes from then on, `EPIPE`. A WASIX program has them too, below.

**A WASIX program** has every entry of `stdio` (`start-program.ts`, [`../worker/wasix-descriptors.ts`](../worker/wasix-descriptors.ts)):
a pipe past stderr is a socket pair inside the program's family, as Node makes it on Linux, and `'ipc'` is Node's JSON lines over
the descriptor `NODE_CHANNEL_FD` names. `options.shell` and `sh -c` run the program the site serves at the shell's path
(`/bin/sh`) where there is one, and the built-in shell where not. `tests/support/spawn-scenarios.mjs` records what Node on Linux
does with each option and `tests/wasix-program.test.ts` holds this to it.

`detached` starts a group that `process.kill(-pid)` reaches. **What a WASIX program leaves running goes on**, as on Linux, with
no `setsid` asked for: `'exit'` comes when the program ends, and `'close'`, which `exec` and `spawnSync` wait for, when no program holds
its streams any more. What is left is signalled by the child's group, `process.kill(-pid)`, `detached` or not; SIGKILL
to that ends every one of them, those in groups of their own too, as the end of the app's last page does. A forked child that ends by itself or by `process.exit`
with children still running leaves them running, unheard, and its Worker stays until the last has ended; a killed child
takes its children with it, since terminating its Worker ends theirs. The forked child's own `stdout` and `stderr` end with it where none it left writes into them ('inherit'),
so its parent's 'close' does not wait for a daemon. A child that is not `detached` is of its starter's process group, so it may
call `setsid`.

## Design notes

**`spawn` gives a program `/` as the app's files and `.` as its `cwd`**, both preopens, since a
WASI program has no working directory of its own; wasi-libc resolves a relative path against `.`.

**`close` waits for every stdio stream to close, and a stream nobody reads is drained at exit**, as
Node's `flushStdio` does; without it an unread `stderr` would hold `close` forever.

**A trap is reported as `exit` with `signalCode: 'SIGABRT'`** and the trap on `stderr`, as Node
reports a crashed child; a revoked grant is `SIGKILL`. `kill()` ends the child whatever the
signal named, unless the child takes it ([above](#stdio-and-signals)), and `signalCode` reports the name passed.

**`fork`'s `execArgv` is accepted and only `--expose-gc` has an effect**: it is `process.execArgv` in the child, and the
other flags have nothing to configure in a Worker.

**`kill()` stops the Worker at once and emits `'exit'` a turn later**, as Node's arrives after the
operating system reaps the child; code that calls `kill()` and then listens for `'exit'` sees it. A WASIX
program's `SIGKILL` goes through its kernel instead, which ends that program alone, as on Linux (the ones it started: `process.kill(-pid,
'SIGKILL')`); the Worker is terminated if it has not answered within a second. The time limit and the `maxBuffer` of `exec` and `spawnSync` close the
child's streams too, as Node's do, so what the command left holds nothing back.
`kill(0)` answers whether the child still runs. A Worker the page cannot create (a CSP without
`blob:` workers, no `window.orivon`) is a spawn failure: `'error'`, then `'close'`.

**A spawned or forked child's lifetime is its app's, not its page's** ([`ADR-0046`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0046-an-app-s-children-live-until-its-last-page-closes.md)).
Routed through a child host, it outlives the page that started it, for as long as another page of
the same app is open, and ends only with the app's last page -- `detached` and `unref()` do not
extend it further. The page that started it stops hearing from it the moment its own connection
port closes (a navigation, a close, a crash): the child keeps running, its stdin ends, and a fork
is told to disconnect, the same signal a real Node child gets when its parent process dies. Its
output is acknowledged rather than queued -- a chunk waiting on an ack the gone page can no longer
send is acked by the host itself, so a still-writing child is never blocked -- but goes nowhere:
nothing reattaches a later page to a child already running, and an app that wants to reach one
again does so the way its own code already would, by the port a daemon it started opened. A
`worker_threads` thread's lifetime is not this rule's: a thread lives and dies with whatever
started it (the page, or a forked child already covered by it), the way a Node thread lives and
dies with its process.

**A fork's internal messages.** A message that is an object whose `cmd` is longer than `NODE_` and starts with it is Node's own: it
reaches `internalMessage` listeners on either end of the channel (`ChildProcess` in the page, `process` in the Worker), never `message`
ones, as in Node. [`../cluster/`](../cluster/) talks to its workers this way. A child that ends emits `disconnect` before `exit` when its
channel was open, as Node does.

## A script by its path

`shebang.ts` reads the first line of a script started by its path, or found by name on a `PATH` folder of the app, and
starts `node`, the shell or a utility with it, as the kernel would, whether or not it has an executable bit. Of the other files
in the app's folder, a text that has the bit is run by `/bin/sh`, as `execvp` does, and what cannot run fails with Linux's code: EACCES (no
bit, a folder), ENOTDIR, ENAMETOOLONG (thrown at the call, as Node's), or ENOEXEC for a program, since those start from what the site serves. A script the site serves is found by its path only, one among the files of a program the page has set by its name too.
