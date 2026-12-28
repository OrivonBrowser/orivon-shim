# `src/shim/wasi/`: a WASI host over `orivon.fs`

**What lives here.** A host for WebAssembly programs that import `wasi_snapshot_preview1` instead
of calling JavaScript (`wasm32-wasip1`), and `node-wasi.ts`, Node's `WASI` class over it, the
`wasi` row of [`../module-map.ts`](../module-map.ts). Every file call a program makes is an
`orivon.fs` call under its app's grants: the host adds errno translation and a descriptor table,
never authority ([`ADR-0040`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0040-native-shaped-node-features-run-as-webassembly.md)).
Durable: it depends on no Electron API, only on JSPI, which Chromium ships from version 137.

`support.json` is the table of what works, function by function, for a program built with WASIX, which imports
preview1 and 93 functions of its own (`wasix_32v1`). This host has none of those: a program that imports a shared
memory, as every WASIX program does, runs on [`../wasix/`](../wasix/), which answers them, and the table's levels are
what such a program gets there; the preview1 rows also hold for a `wasm32-wasip1` program on this host.
`wasix-functions.json` is the recorded list, and `tests/support.test.ts` fails when the table, the list and the
hosts disagree: a function added to a host needs its row changed.

**What it depends on.** [`../../contracts/`](../../contracts/), and within the shim
[`../fs/`](../fs/)'s paths, links, times and names of the top folder (so a Node program and a WASI program
in one app see the same files, links and times), `virtual-root.ts`, `orivon-global.ts`,
`node-errors.ts`, `errors.ts`, `warn-once.ts` and `polyfills/module-proxy.ts`.

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README. The host reaches files only through the `WasiFs` it is handed.

**Not served:** sockets (preview1 cannot dial) and signals. Against the preview1 conformance suite,
one of the 72 programs is expected to fail under each driver: it wants a link to an absolute path refused.
[`tests/conformance.test.ts`](tests/conformance.test.ts) runs it when `ORIVON_WASI_TESTSUITE`
names a checkout.

## `node:wasi`

`node-wasi.ts` is Node's class, `node-wasi-imports.ts` its `wasiImport` table and `node-wasi-stdio.ts` what `stdin`,
`stdout` and `stderr` name: the process's streams for 0, 1 and 2, a descriptor of the shim's `fs` for any other number.
Where the thread has synchronous files (`fs/sync-orivon.ts`) the table holds plain functions over the synchronous driver,
so a caller instantiates the module itself and `start()` returns a number. The table's `fd_read` answers stdin itself,
since the synchronous driver's stdin is always at its end, and `node-wasi-files.ts` answers a regular file given as one of
the three, which the host's table knows only as a stream. Elsewhere the table holds suspending imports and `start()` and
`initialize()` return promises. A forked child's piped stdin cannot be waited for by a blocked thread: it reads what has
arrived and then `EAGAIN`.

## Design notes

**Each call that may wait is written once, as a generator of effects** (`effects.ts`: an
`orivon.fs` call, a call on an open file, stdin, output, a pause), and runs under one of two
drivers (`drivers.ts`). The asynchronous one awaits each effect while the program is suspended
through JSPI. The synchronous one, for a module JavaScript calls directly (a native addon),
answers each before returning, from the `syncFs` it was given. Without one (a page's main thread,
or an app that is not cross-origin isolated), a file effect refuses with `NOSYS` and one console
line. Under the synchronous driver stdin always reads as end of input, with a console line, and a
pause blocks the thread. A driver never throws a termination into an effect generator, where a
`catch` could swallow it.

**Only imports that may await are wrapped in `WebAssembly.Suspending`** (`instantiate.ts`, the
one file that touches JSPI). Chromium refuses a `Suspending` import reached through an export not
wrapped in `promising`, and never calls it, so clocks, randomness, arguments and `proc_exit` stay
plain imports in each family's `sync` half. Moving one to `ops` breaks every module whose
exports JavaScript calls directly.

**Never hold a view of guest memory across a `yield`.** While a program is suspended another
export may grow its memory, which detaches the buffer. `memory.ts` builds a fresh view on each
access, and reads every pointer through `unsigned()`: an i32 above 2 GiB reaches JavaScript
negative.

**`errnoFor` prefers the broker's `platformCode`**: it is the one place `ENOTEMPTY`, `EISDIR` and
`ENOTDIR` survive. A `denied` carries none, so every denial is `EACCES`, uniform as the broker
keeps it. An error with no errno shape is a bug in the host and is rethrown, never turned into a
plausible `EIO`.

**A revoked grant terminates the program; a bare `limit` is retried** three times before it is
`ENOSPC` (`drivers.ts`, `effects.ts`). A program retrying against a root that no longer exists
would spin, and the in-flight cap clears on its own while a program has no code path for `EAGAIN`
on a file. Under the synchronous driver a revoked grant is only that call's `EIO`: an addon's host
outlives any one call, and its caller handles the error.

**A reactor's exports must be called through `WebAssembly.promising`** if they can reach a file
call; `initializeReactor` wraps only `_initialize`, and a `Suspending` import reached from an
unwrapped export traps. A reactor's files stay open after `_initialize`, since it lives on.

**Only one such call may be in flight on a given instance at a time.** `ctx.fds` and a
descriptor's `position` are read and written across the suspend point, with no lock; two
`WebAssembly.promising` calls that overlap would interleave that state. Orivon's own code never
overlaps them; `host.ts`'s import wrapper refuses a second concurrent async import with `BUSY`
as a cheap backstop.

**`path_remove_directory` moves the folder aside first.** `orivon.fs.rm` removes a directory only
recursively, so the folder is renamed, checked empty again and only then removed; a file made under
the old name meanwhile is refused (`ENOENT`) instead of deleted. Where the platform will not move it
(a watched folder on Windows) it is removed where it stands, with that window.

**Rights can only be narrowed, and are enforced once a program narrows them** (`preview1/rights.ts`):
until then nothing is refused, since the broker is the boundary. `O_TRUNC` needs the directory to hold
`path_filestat_set_size`, since it empties the file before there is a descriptor to narrow.

**The site's top folder is listed from marks**, one empty file for each name made there, plus the names met, because
`orivon.fs` will not list it. `root-marks.ts` hands both hosts the list `fs` keeps ([`../fs/`](../fs/)'s `root-index.ts`), so
a name one kind of program makes the others list, and `fs.watch` hears of it. The shim's own folders (`.orivon-shim-*`) are
no program's.

**Links and file times are the shim's own**: the same entries and the same records `fs/` uses, so what
one kind of program makes the other sees. Symbolic links are followed here (`link-resolve.ts`): one that leads out of a
directory descriptor is `NOTCAPABLE`; an absolute target is read in the program's own preopen names, or under
the app's virtual root for one a Node program wrote. Hard links are followed below the host, by the `WasiFs` it wraps
in [`../fs/named-fs.ts`](../fs/named-fs.ts), which leads every call on a name to the file's bytes; a descriptor's inode,
times and append turn are the file's, whichever name it was opened by. A host with no `orivon` to keep them in and no
file system named to the store (`useLinkFs`) has no links.

**Standard input can be asked what is waiting** (`stdio.ts`), so `poll_oneoff` waits on it beside a
time and takes nothing from the next read. The processor-time clocks count the time the program ran
less what it waited on the host.

**The synchronous modes (`O_SYNC`, `O_DSYNC`, `O_RSYNC`) are a `sync` after each write.**
