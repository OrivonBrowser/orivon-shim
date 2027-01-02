# src/shim/wasix: a WASIX host

Runs a program compiled to WASIX (WASI plus processes, threads, sockets and signals) as
`child_process.spawn` runs it: a module that imports a shared memory, the WASIX calls or `wasi_unstable` is this host's, any other stays with
the preview1 host (`../wasi/`). It translates; it holds no authority.

## What is here

| Path | What it is |
|---|---|
| `abi.ts`, `channel.ts`, `messages.ts`, `module-info.ts` | What the kernel and a guest share: the calls a program imports, the shared block a thread asks over, the messages between Workers, and what a module's bytes say about it |
| `wasm-code.ts` | A module's code read instruction by instruction, and the pieces to write it again: what the two rewriters share |
| `code-metadata.ts` | The sections of a module that name instructions by their place (branch hints), moved with what a rewriter moves |
| `arena/` | The memory a family of programs shares: where it lies, and a module rewritten to reach it |
| `clock-words.ts` | The block of a process's clocks that its threads and the kernel share |
| `kernel/database/` | The locks of a database file towards `node:sqlite` of the site, "File locks" below |
| `kernel/shared/` | Which parts of it each process has mapped: anonymous memory, files, System V segments, robust locks |
| `memory-bounds.ts` | A module rewritten so that a thread sees what another thread grew |
| `memory-size.ts` | The word that holds the size of a program's memory for its threads, the page it lies in, and how far the engine's memory is ahead of it |
| `tab-share.ts` | What all the programs of a page take of the memory and the mappings its renderer may have, counted in one shared block |
| `catch-all.ts` | Whether a program has code that acts on every exception that passes, read from its bytes |
| `call-casts.ts`, `casts-stubs.ts`, `casts-table.ts`, `casts-choice.ts`, `casts-late.ts` | A module rewritten so that a call through a pointer of another type runs as on Linux, unless its first program is started with `ORIVON_CALL_CASTS=0`. A number of another kind is given as its bits, as the stack of a 32-bit Linux holds it, never converted: a width is cut, or extended with zeros, and a small integer read as a floating-point number is next to nothing. A floating-point result asked for in the other size is the same number. The likeliest callees of each call have a branch in the module; any other goes through a small module the host makes at the first such call and keeps |
| `export-table.ts` | A module of many exported functions rewritten to export one table of them, and an instance given its names back: an engine makes a JavaScript function of each export in every thread that starts |
| `latest-time.ts` | The latest time any thread of a family was told, so that no clock goes back from one thread to another |
| `arena/null-checks.ts` | A module rewritten, when its first program is started with `ORIVON_NULL_CHECKS=1`, so that a read or write below address 1024 is SIGSEGV; its handler may leave by `siglongjmp`, which a handler of an engine trap can only in a build with fork |
| `preempt-checks.ts`, `preempt-marked.ts`, `counted-loops.ts` | A module rewritten, when it arms a timer, or its first program is started in a terminal or with `ORIVON_PREEMPT=1`, so that a thread that only computes takes its signals at the head of its loops |
| `programs/` | The files a site gets when a program asks for what it does not ship: dash, toybox, `stty` (its source beside it) and DejaVu Sans, compressed, with their licences and `commands.json` (which names they answer to). `NOTICE` says which versions they are, where their source is and what differs from it |
| `errno.ts`, `signal-names.ts` | The errno numbers, and the signal names `child_process` reports |
| `ipc-descriptor.ts` | The number of a program's stream to who runs it, below |
| `shared-reads.ts` | Which descriptors are files a thread reads by itself, the site's or copies of the program's own, and where each is read next |
| `shipped-names.ts` | Every name the site ships in one block of shared memory, by which a thread looks for itself |
| `names-known.ts` | The names of a folder the site ships, as a thread was told them, and the count that says whether they still hold |
| `shared-bytes.ts` | The bytes of a site's file held once for a page and its programs' Workers, and a buffer given back before an engine collects |
| `collect.ts` | The allocation that makes an isolate collect, which the kernel and a guest both use |
| `kernel/input/` | The input devices the page serves, below |
| `kernel/window/` | The part only a program with a window needs (served socket paths, input devices, memfds in a program's own memory, files fetched when opened). The kernel's script is built without it; `part.ts` is a second script put before it for a start with `sockets`, `devices`, files with a `size` or `ORIVON_MEMFD_OWN=1`, and `given.ts` is what the part takes from the kernel |
| `kernel/browser-members.ts` | The one place a member only a newer browser has is asked for |
| `kernel/` | The kernel of one program and every program it starts: processes, threads, descriptors, waiting, signals. `calls/` answers the calls by area, `events/` holds inotify, timers, signalfd, `SIGIO` and leases |
| `kernel/stall/` | What every thread waits on, written when a program stalls (`ORIVON_WASIX_STALL=<seconds>` in its environment), a waiter that could go on marked `COULD GO ON`; and on demand, `report()` of a running kernel |
| `kernel/ipc-objects/` | What processes of a family name to one another: System V semaphores and message queues, POSIX message queues, named semaphores |
| `kernel/pty/` | Terminals: the line discipline every terminal has, pseudo terminals, their `ioctl`s, and which terminal controls a process |
| `guest/` | The script of one thread's Worker: links the imports, calls the entry, and answers what needs nobody else (`local/`) |
| `guest.generated.json` | `guest/entry.ts`, bundled; `tests/guest-bundle.test.ts` keeps it current (`ORIVON_WRITE_WASIX_GUEST=1`) |
| `tests/` | Real programs (`fixtures/*.c`, built by `scripts/wasix-fixtures.mjs`, whose header says with which library) on the host; `built-before/` holds programs of earlier libraries, never rebuilt |

## Beside WASIX: the `orivon_32v1` calls

| Import | What it is |
|---|---|
| `orivon_32v1.syscall(number: i32, a .. f: i64) -> i64` | What a program asks of Linux that WASIX has no function for, by Linux's asm-generic number. Answers 0 or more, or minus an errno as `errno.h` numbers it; an unknown number is `-ENOSYS`, told once for each program |
| `orivon_32v1.intl(op: i32, handle: i32, in: i32, in_length: i32, out: i32, out_length: i32) -> i32` | The `Intl` of the engine that runs the program, for one that brings a JavaScript engine without its own. Answered in the thread that asks (`guest/local/intl.ts`, which says how a text and an error come back); what can be asked is a fixed list of numbers (`intl-services.ts`), never a name. It also gives the local time of a `Date`: the C library here knows no time zone |
| `orivon_32v1.code_slots(count: i32) -> i32`, `code_fill(first: i32, count: i32, function: i32) -> i32`, `code_install(bytes: i32, length: i32, imports: i32, import_count: i32, slots: i32, slot_count: i32) -> i32`, `code_keep(bytes: i32, length: i32) -> i32` | WebAssembly a program writes while it runs, below |

A program that imports a function this host lacks still starts, and ends if it calls it. So it asks the number 1000000 first, Orivon's own and not
Linux's: the sum of the bits of what the host has (`kernel/calls/linux-own.ts`). This table is the one place where a bit is given out, and
`tests/own-bits.test.ts` holds it to the host; a bit is never used again for something else.

| Bit | What a host that answers it has |
|---|---|
| 1 | `intl` |
| 2 | `preempt` |
| 4 | `dl_modules`, `dl_address`, `dl_next` |
| 8 | `code_slots`, `code_fill`, `code_install` |
| 16 | `code_keep`, and imports from the module `"x"` in the code a program writes |
| 32 | The calls 10025 to 10029: it follows the files a program maps in its own memory |
| 64 | The call 10200 |
| 128 | `dl_close (handle: i32, finalize: i32) -> i32`: `dlclose`, which runs what the library registered and lets go of it; `finalize` is the slot of the C library's function that does the first |
| 256 | `context_rest (keep: i32) -> i32`: gives the memory of the engine's stacks back that no context of the thread runs on, all but `keep` of them |

`kernel/calls/linux.ts` holds the table of numbers. A part adds numbers in a file of its own, a `LinuxCalls` it lists in `TABLES`.

| Numbers | What answers them |
|---|---|
| 99, 194 to 197, 10020 to 10024 | Robust lists, `shmget` and its kind, and the C library's shared `mmap` |
| 10025 to 10029 | What the C library maps of a file in a program's own memory: mapped, moved, given back, `msync`, `mprotect` (`kernel/shared/followed.ts`) |
| 10030 `(fd, address, length, offset, flags)`, 10031 `(address, length, mode)`; 10025 and 10026 are the same two from a program linked before them, told from the row above by their arguments: a first one of 65536 or more is an address and so that row, as is a third one of 10026 above 2 | A memfd the C library holds in the program's own memory: where it lies, and that it lies there no more. `munmap` waits for a server that is behind before it takes the library's lock (`mode` 1), then unmaps without waiting (2) |
| 10040 `(handle)` | `dlclose` of a program that does not call `dl_close`: a library closed as often as it was opened is loaded anew by the next `dlopen` of its path (`kernel/calls/libraries.ts`) |
| 10200 `(path, buffer, room)` | A file the site ships, read whole: how many bytes it has, all of them in the buffer where there is room for them. Answered by the thread, and by ENOSYS where the site ships none: a program then opens the file |
| 25 `fcntl` | `F_GETLK`, `F_SETLK`, `F_SETLKW` (5, 6, 7) and `F_OFD_*` (36, 37, 38), with the sysroot's `struct flock`; the signal owner commands, leases, `F_NOTIFY`, pipe sizes and write-life hints |
| 26 to 28, inotify | Every change made through the family; through the `watch` option, those the page, its Workers and the site's other tabs make (names, content, and what is kept beside a file); and in what the person picked, by looking every two seconds (`kernel/events/`) |
| 73 `ppoll` | With the C library's poll bits; it swaps signal masks itself |
| 74, 85 to 87 | `signalfd4` and timerfd. A signalfd reads the queue of blocked signals |
| 262, 263, fanotify | EPERM, as for an ordinary user |
| 29, 198 to 212, 242, 243, 269: `ioctl` and the socket calls | Unix sockets by path and abstract name with control data, every socket option, netlink route dumps and the interface requests, with the sysroot's structures (`calls/linux-sockets.ts`, `linux-messages.ts`, `kernel/sockets/`) |
| 32 `flock` | `LOCK_SH`, `LOCK_EX`, `LOCK_UN`, `LOCK_NB` |
| 102, 103, 107 to 111, the timers | `setitimer` and the POSIX timers, held here (`kernel/posix-timers.ts`): they run while a program computes, whose signal it takes at its next call. CPU time is the time the program has existed |
| 115 `clock_nanosleep` | A sleep a signal cuts short with EINTR and the time left |
| 134 to 138, 240, the signal calls | What a thread blocks, what is queued, `sigtimedwait` and sending with a `siginfo_t` (`kernel/signal-state.ts`). 134 is told of SIGCHLD alone, for reaping |
| 43, 44 `statfs`, `fstatfs` | A type for each mount (ext4 for the site's files, tmpfs, proc), names of 255 bytes, and the room `navigator.storage.estimate()` tells the page |
| 47 `fallocate` | Extends a file, writes zeros (`PUNCH_HOLE`, `ZERO_RANGE`), and does nothing for `KEEP_SIZE` alone: no space is reserved. Collapsing and inserting are `EOPNOTSUPP` |
| 276 `renameat2` | `RENAME_NOREPLACE` claims a file's new name by creating it first; a folder, or a file held in memory, is looked at and then moved. `RENAME_EXCHANGE` moves through a third name and undoes on failure |
| 33, 50, 56 `mknodat`, `fchdir`, `openat` | FIFOs (a name the family keeps, `kernel/vfs/fifo.ts`) and plain files; `openat` only for `O_PATH` and `O_TMPFILE`. A file with no name is one under a hidden name that no listing shows, the page's `fs` included, and that no watch hears of; those of a family that was ended with its tab are removed when the next program starts (`kernel/vfs/unnamed-left.ts`) |
| 45 `truncate` | By its path: a watch hears MODIFY alone, and what is no file is refused at once |
| 279 `memfd_create`, and `fcntl`'s seals and `F_DUPFD_QUERY` | A file in the kernel's memory with no name (`kernel/vfs/anonymous.ts`) |
| 62, 71, 75 to 77, 285 | `lseek` to data and holes (no file has holes), `sendfile`, `vmsplice`, `splice`, `tee`, `copy_file_range` |
| 81, 84, 213, 267 | `sync`, `sync_file_range`, `readahead`, `syncfs`: what the family has open is written through |
| 39 to 41, 51, 60, 89, 224, 225, 264, 265 | `mount` and its kind, `chroot`, `swapon`, `acct`, the handle calls: refused as to an ordinary user |
| 160 `uname`, 179 `sysinfo` | What the computer is, from what a page may read (`kernel/vfs/made/machine.ts`) |
| 29 `ioctl` | What the open file answers, then for every file `FIONBIO`, `FIOCLEX`, `FIONCLEX`, `FIOASYNC` (the flag is kept) and, for files, pipes, sockets and terminals, `FIONREAD`. A terminal answers `termios`, window size and job control (`kernel/pty/`, `kernel/jobs/tty.ts`). Any other request is `ENOTTY` |
| 90, 91, 143 to 152, 155, 156, 158, 159, 166, 174 to 177 | The ids, groups, mask and capabilities: the user of `os.userInfo()`, with no supplementary groups; a change to an id it has not got is EPERM |
| 48, 52 to 55, 79, 80, 88, 291, 439, 452, 10160 | `stat`, `statx`, `chmod`, `chown`, `access`, times, and the mode of what is about to be made (`kernel/meta/`). A mode other than 0644, or 0755 of a folder, is kept with the file. On Windows, whose disk says 0666 of every file and 0777 of every folder, those two mean that no mode is known: a file the person put there with the system's usual mode reads 0644. Any other mode the disk says stands |
| 5 to 16, the extended attribute calls | `user.*`, kept with the file; the other namespaces as ext4 answers an ordinary user |
| 95, 154 to 157, 260, 434, 424 `waitid`, `setpgid`, `getpgid`, `getsid`, `setsid`, `wait4`, pidfds | `kernel/jobs/`: sessions and groups as POSIX has them, stopping (no call is answered until SIGCONT), and reports of stops and continues |
| 92 to 293, `prctl`, limits, priorities, scheduling, resource use | Kept per process and read back; `RLIMIT_NOFILE`, `RLIMIT_FSIZE` and `RLIMIT_CPU` act. What changes the machine answers as for an ordinary user |
| 10001 to 10006 | The C library's own: stop by a default action, which job signals are ignored, handled or blocked, thread names, and `posix_spawn` attributes |

## Code a program makes

A program that compiles as it goes (a JIT) writes the bytes of a module in its memory and puts the module's functions in its own
function table (`guest/local/code.ts`). An answer below zero is minus an errno, and code that is refused is named in one console line.

- `code_slots` adds slots to the table, at the same numbers in every thread, present and later. It goes through the record closures
  and libraries go through, and waits for no thread. A program reserves what it needs once.
  It is linked with `--growable-table`; without, the answer is ENOTSUP.
- `code_fill` puts one function of the program in many slots, and `code_install` compiles a module and puts its exports `"0"`,
  `"1"`, ... in the slots it is told. **Both act on the calling thread's table alone**, and ask the kernel nothing: a slot holds
  nothing in a thread until that thread fills it, and what a program fills it with is how it learns that this thread has yet to install.
  A thread's table gets reserved slots when `code_fill` or `code_install` names them: an engine takes some 20 bytes for each slot in
  every thread, and most threads of such a program use none. A module that writes to slots by itself (an element segment,
  `table.fill`) has the last of them named first, by a `code_fill`; else it is instantiated twice where the table is still short.
  A forked child, and an asyncify build whose first shared mapping starts it again, has the slots and none of what was in them, nor what was kept.
- From `"e"` the module imports `"m"` the memory, `"t"` the table, and `"0"`, `"1"`, ... what the thread's table holds at the
  slots listed. A refused module changes no slot.
- From `"x"` it imports by name what the program exports (functions, globals, tables, tags) and, exported or not, its `memory`,
  `__indirect_function_table` and `__stack_pointer`; and what kept modules export. The latest kept goes first, then the program.
  A name nobody exports is EINVAL, and the console line says which.
- `code_keep` compiles a module and keeps its exports under `"x"`, in the calling thread, for as long as it runs; it puts nothing in the
  function table. It makes what a compiler of C cannot declare: a table of one function type, whose calls the engine does not
  check, a global, a tag. Its own imports are as an installed module's, without the numbers. One that is refused keeps nothing.
- A module may put its functions in tables itself, by a segment or in its start function, and is then installed with no slots.
  The host does not look into tables a program or a kept module makes. A slot of the function table (`"t"`) is to be given a
  function of another type through `code_install` or `code_fill`, which tell the calls that convert (`call-casts.ts`).

A program exports a global, a table or a tag that its assembler declares when it is linked with `--export=<name>`. In a program that
loads libraries, an exported datum is its place from the program's own start, as its module has it, and not an address.

**A module may be rewritten before it is compiled**: its atomics, `memory.fill` and `memory.copy` become calls, so what follows
them in a function moves. Nothing a program can see depends on that: no index changes, and a position in the code is told to nobody but in the
text of an engine's stack. What a program knows of places in its code is about its own copy of the bytes. The sections `metadata.code.*`, which name
instructions by their place, are moved along; a program's own are left out where another rewriter (`call-casts.ts`, `preempt-checks.ts`,
`null-checks.ts`) moved its code.

What holds for made code, each by `tests/code-install.test.ts` or `tests/code-keep.test.ts`:

| | |
|---|---|
| A call into it, and from it into the program | WebAssembly calls WebAssembly, with no JavaScript between: a context may switch below it, be it, or be made in it, a `longjmp` in the exceptions builds passes through it, and it may be a signal handler |
| A signal | A handler may install. No signal is taken inside `code_fill`, `code_install` or `code_keep`. A loop in made code is not given the checks of `preempt-checks.ts`: it takes a signal where it calls the program |
| Calls through a pointer of another type | The program's calls of made code convert as its other calls do, and a slot that is given a function of another type is looked at again. A `call_indirect` in made code is run as written: rewriting it would cost each small module a cache of its own, and what writes the code knows the callee's type |
| Memory another thread grew; memory shared with other programs | Followed and reached, as in the program itself |
| A start function | Runs, below a JavaScript frame: a context switch in it answers ENOTSUP |
| `fork` and `setjmp` in the builds with asyncify | Not below made code, whose frames asyncify cannot save |

A page compiles it wherever it compiles the program: under a `script-src` with `'wasm-unsafe-eval'`, in the thread's Worker, where no size is refused.

One install, the middle of 5,000 (of 300 to 500 for the large), on 4 cores that others kept busy, and how much of it is the engine's
own `Module` and `Instance`. The larger ones have some 60 types, seven globals, three tables, a tag and branch hints.

| The module | Node 24 | of it the engine | Chromium 159 | of it the engine |
|---|---|---|---|---|
| 192 bytes | 0.08 ms | 0.06 ms | 0.08 ms | 0.07 ms |
| 191 bytes with an atomic, which is rewritten | 0.11 ms | 0.08 ms | 0.11 ms | 0.09 ms |
| 1.5 KB | 0.14 ms | 0.12 ms | 0.12 ms | 0.10 ms |
| 1.5 KB with an atomic | 0.19 ms | 0.14 ms | 0.23 ms | 0.18 ms |
| 20 KB | 0.15 ms | 0.12 ms | 0.30 ms | 0.26 ms |
| 20 KB with an atomic | 0.36 ms | 0.25 ms | 0.42 ms | 0.29 ms |
| 64 functions in 36 KB | 0.34 ms | 0.29 ms | 0.48 ms | 0.41 ms |
| 64 functions in 36 KB, an atomic in each | 0.55 ms | 0.34 ms | 0.71 ms | 0.47 ms |

An engine compiles a function when it is first called. Many functions in one module cost far less than a module for each. Code whose slots were
given to other code goes: 20,000 installs in 100 places left 1 MB. A module of 1.5 KB that stays takes 4 KB in Node and 6 KB in Chromium.

## Files the host makes up

`kernel/vfs/made/` answers `/proc` and `/sys`, which are the host's alone, and `/etc`, `/usr`, `/var` and `/run` behind
the site's own files: a file the site ships always comes first, and nothing made up is written to the site's store. A
made file's text is written when it is read. `cmdline` and `environ` are read from the program's memory, so one it wrote over is gone
from there too, and `io` counts what its reads and writes moved. A new name in `/sys`, mounted read-only, is `EROFS`, one in `/proc` `ENOENT`.
What a program brings of its own below `/usr` (`spawn`'s `inPage`, [`../child-process/`](../child-process/README.md)) stands there too, in front of
what is made up and behind the site's own (`made/brought.ts`), for its family alone. The one thing kept is `/etc/machine-id`, among the shim's own files.
`/dev/fd` and `/dev/stdin`, `stdout`, `stderr` are links into `/proc/self/fd`, as on Linux (`kernel/vfs/places.ts`).
The listing of `/` leaves out `orivon`, the folder above the site's files' other spelling, so a walk of the tree does
not meet itself.

## What the person picked

A path the page's `dialog` answered for a file or a folder (`/orivon/picked/<id>/...`) names the same thing for a program the
page starts, and for the programs that one starts: as `cwd`, as an argument, and for a pick made while the program runs. The
pick's handle lives in the page, so each call crosses to it over the child's message channel
(`../worker/picked-client.ts`, `../child-process/picked-serve.ts`). A pick given back, or a page gone, is `ENOENT` for a
path and `EIO` for an open file. A program started from a forked child or a thread sees no picks, nor does a preview1 or
0.2 program.

Each pick is a disk of its own, which holds bytes and names and answers for the rest as Linux's `vfat` does
(`kernel/picked/place.ts`): `statfs` says `vfat`, a rename or link across its edge is `EXDEV`, a symbolic or hard link, a
FIFO and a socket file are `EPERM`, `chmod` to anything but the mode shown (0644, folders 0755) is `EPERM`, extended
attributes and `O_TMPFILE` are `EOPNOTSUPP`, and no program file runs from it by its path (`sh script.sh` does). Dates a
program sets hold for its family and are written nowhere. Nothing of the host's own is made in the folder. The list
`/orivon/picked` shows this page's picks, and nothing is made in it. A link kept among the app's files that leads into a pick is
not followed (`EACCES`), as for the Node side's `fs`: a program names the picked path itself.

A site with no files permission gets an empty folder in its programs (`../worker/ungranted-fs.ts`): looking up a name in it is
`ENOENT`, as on Linux, and making, renaming or removing one is `EACCES`, so nothing is written. The console says so once. This is the
WASIX host; a WASI preview1 program and the Node side's `fs` answer `EACCES` to both.

A picked file stands alone in a folder of its own, as in Linux's document portal, so that a program that saves safely does
(`../fs/picked-beside.ts`). Other files made there, and second names (`link`), live in the page's memory and never on the
person's disk; they are listed, and go when the last program of the page that used the folder ends. A file renamed onto the
picked name is written through the pick's handle, whole or not at all: room past the old end is taken first, and a later
failure writes the old content back. A refused save answers `EACCES`, `ENOSPC`, or `EIO` for a pick taken back, and leaves
the file. The picked file renamed away leaves the name free and the file untouched until something is renamed onto it, or a
file made under that name is synced or closed. Limits: 256 names, 1 GiB of such files in a page. A file of more than 100 MB
is never held twice: it gets no second name (`EPERM`), a backup of it is gone once it is saved over, and a failure after
the room was taken is not undone. An already open descriptor of the replaced file reads the new content.

## File locks

`kernel/locks.ts` keeps them as Linux does, by the file and not the path typed. A record lock of a process goes when
it closes any descriptor of the file; an `F_OFD_*` or `flock` lock with the last descriptor of its open file; all with
the program, however it ends. `flock` and `fcntl` locks do not see each other. A wait ends with EINTR at a signal, and
`F_SETLKW` answers EDEADLK for a cycle of processes of one family.

**Between programs that share no kernel** (two Workers, two ordinary tabs) a lock is coarser. A kernel holds a Web Lock,
`orivon.wasix.lock:<the file's path in the site's files>`, exclusive, while it has any lock on the file
(`kernel/lock-holds.ts`), so one file is locked by one kernel at a time: another kernel's lock waits, or fails with
EAGAIN, even for bytes that do not overlap and for two readers, and its `F_GETLK` reports a write lock of a description
over all it asked about. So two of them never both hold one database, and two readers of one database take turns. A cycle
of waits across kernels is not found; a signal ends the wait. Where the browser has no Web Locks (an insecure context,
Node before 24.5 unless the kernel is given `locks`), a lock on a file of the site fails with ENOLCK. A file renamed
while locked keeps the lock under its old name, so another kernel can lock it by the new one; SQLite and RocksDB do not
rename what they lock. Files of `/dev/shm`, pipes and sockets are the family's own and take no Web Lock. Provisional:
shared Web Locks for readers would need an upgrade that keeps what a reader holds, which the Web Locks API has not.

**A Web Lock ends at the browser's session partition, and the site's files do not.** What a page spawns runs in the site's child host, a
partition of its own; a program started with `inPage`, or by a Worker of the page, runs in the page's. The two meet in the host's
([`../worker/far-locks.ts`](../worker/far-locks.ts)): a kernel there holds its own Web Lock alone, and one in the page's partition holds the
page's and then the host's, which it asks for through the page. So whoever asks, one kernel holds a file. The page's connection to
the host is made at the first lock of a program in its partition, which starts the host where the site has none yet. A lock goes when its program or its page ends;
one held while the host is lost is asked for again of the next. A lock
given back is kept by the page for 0.1 s, held for nobody, so that a program that locks a thousand times a second asks the host once, and is
yielded as soon as another asks. Uncontended, a lock and its unlock take a program in the page about twice as long as one in the host. A browser whose host does not answer such a request, one older than
this, leaves the two apart as they were.

`node:sqlite` cannot wait for the browser's locks, so it keeps its own in a folder beside the database, `<database>.lock`. A lock of the bytes SQLite locks (512 from 1 GiB on,
or 120 to 128 of a file whose name ends in `-shm`) is taken there too (`kernel/database/`; [`../sqlite/README.md`](../sqlite/README.md), "Programs"), so a program with SQLite of its
own and `node:sqlite` may have one database open at once. The folder is there while a program has such a file open; no program is shown it, and one that removes the folder the database was in is not kept from it.

A file that several programs of a family map each in a memory of its own holds what each stored there at every lock and unlock of it: SQLite's index is such a file.

Two tabs whose pages leave by different network routes (one given a tunnel of its own) have a child host each, and those
share no lock: a database is opened from tabs of one route.

## Threads that yield, and short waits

A Worker cannot give its processor to whoever is ready, and the browser loads a new thread's Worker and answers a file's call from
processes of its own, which a system may give a lower priority; Windows gives a lower priority nothing while every processor
is held by a higher one. So a thread that has done nothing but `sched_yield` for a millisecond asks the kernel, which holds it, a
millisecond at most, while a Worker has yet to begin its thread or a call waits for the site
(`guest/local/yields.ts`). Threads that hand over to one another by yielding, or that compute between two yields, are never held. A loop
that makes no call (an atomic, `pthread_spin_lock`) or only reads the clock is not seen: as many of those as there are processors can
keep new threads from starting where the browser's priority is the lower one.

Windows ends a wait at a step of its clock, one each 15.6 ms, unless something in the process has a timer due within two of them. What waits
in the kernel has one; a wait on a futex (`pthread_cond_timedwait`, `sem_timedwait`, `pthread_mutex_timedlock`) is the thread's own. The
first that ends late has the kernel hold such a timer until a second has passed without another (`kernel/fine-clock.ts`): a wait for
1 ms, which took 16, takes 1.1, and one for 16 ms takes 16.3 rather than 32. In Node on Windows, which asks for no finer clock, they
stay at 16.

## Unix sockets beyond one family

**The app's parts have one table of servers by path, and a kernel is in it** (`kernel/sockets/site-names.ts`). It is the one
`net.Server#listen(path)` keeps ([`../net/local/`](../net/local/)), which the page, its Workers, its forked children and the site's other tabs
ask. A stream listener with a path or an abstract name registers there; a `connect` that finds none in its own family asks there,
and `kernel/sockets/carry.ts` moves the bytes between the socket's queues and the connection, each side waiting for the other's
room. So `net.connect` reaches a program, a program reaches a `net.Server`, and two kernels reach each other. The path is the
file's place in the site's files; one written from `/` (`/tmp/x.sock`) is found as written too, which is how the app's Node code
has it. The file at the path holds the mark `net` leaves for its own, so `stat` says a socket on every side, in the next run too.

| When | The other end sees |
|---|---|
| The program closes, exits or is ended by a signal | What was written, then the end; a write after it fails with EPIPE |
| Its Worker is terminated, or its tab closed | The same, once the browser gives back the Web Lock the connection held |
| The app's `net.Socket` is destroyed | A read of 0, a hang-up, EPIPE |
| A listener is gone and its file is not | ECONNREFUSED; ENOENT once it is unlinked |

What such a connection does not do: carry a descriptor (`SCM_RIGHTS` fails with EOPNOTSUPP), datagrams or `SOCK_SEQPACKET`, or
say who is there beyond the user: `SO_PEERCRED` answers this user and the process 0, as Linux says of a process of another
namespace. A second listener on a path that lives elsewhere in the app fails at `listen`, not at `bind`.

## Unix socket paths the page serves

`inPage.sockets` names paths whose server is the page (`kernel/sockets/page-server.ts`): a program of the family that
connects to one has its bytes carried over the path's `MessagePort`, in the messages `kernel/sockets/page-protocol.ts`
types. The kernel knows no protocol. Under `/run/user` each path is a socket file in memory, in folders of mode 0700; a
path elsewhere is connected to and is no file. A program that binds a path takes it over.

- A `sendmsg` with files is one message. The server says `taken` for what it has used; at 256 KiB not taken a writer
  waits, or has `EAGAIN`. What the server sends and the program does not read is bounded at 8 MiB.
- A passed memfd (or any file in memory) is told of as `memory`: its size, and where its bytes lie in the program's
  memory or the arena, so the server reads them there with no copy. `mapped` and `resized` follow each change. A pipe end
  comes with a port of its own, on which the reader answers with the number of bytes it has taken (false: nobody reads).
  A program that writes waits at 1 MiB not taken. What is posted to a program and not yet read is bounded at 16 MiB a
  pipe and 64 MiB a family.
- A file the server sends arrives as a sealed memfd (its bytes) or a pipe end over a port.
- A memory file that was never mapped has no view: the server asks with `read` and gets `bytes`, at most 16 MiB a time.

With `ORIVON_MEMFD_OWN=1` in a program's environment, the C library maps a memfd into the program's own memory and never
takes the arena for it, and says where (10030, 10031; `kernel/shared/own-memory.ts`). `read`, `write` and `ftruncate` see
the same bytes. After `fork` the child has a copy.

As on Linux, what was drawn stays in the file after the program unmaps it or ends. While the server holds the file, the
kernel copies the part that goes into memory of its own and sends that as the view; `munmap` then waits, up to 100 ms,
until the server has taken what was sent before, so the program cannot write over what the server has yet to read. A
mapped part costs nothing.

Two mappings of one range are one, a longer one of them too: the C library gives them one address, or refuses the second. A
program linked with a C library before `orivon/core/bottom/pages.c` may still map a longer one elsewhere, which then
replaces the first. What is kept of unmapped files lies in one memory for all of them (`kernel/shared/kept-pages.ts`).

## Input devices the page serves

`inPage.devices` names evdev devices whose driver is the page (`kernel/input/`): each a node `/dev/input/eventN`, and
`/dev/input/jsN` beside it where asked, fed over a `MessagePort` in the messages `kernel/input/protocol.ts` types. The
kernel knows nothing of what feeds them. `/dev/input` is a folder in memory, so it is listed, and inotify tells a device
that comes (`add`) or goes (`remove`); an open file of a device that went reads what was reported before, then `ENODEV`. A program is answered
`EVIOCGVERSION`, `GID`, `GNAME`, `GPROP`, `GKEY`, `GBIT`, `GABS`, `SFF` (rumble), `RMFF`, `GEFFECTS`, `GRAB` and
`SCLOCKID`, and for a joystick `JSIOCGVERSION`, `GAXES`, `GBUTTONS`, `GNAME`, `GAXMAP` and `GBTNMAP`; corrections are
not applied. The page hears `open` while a program holds the device, and reports only what changed. At most 1024 records
wait unread in one open file, then the oldest are dropped, with `SYN_DROPPED`.

## Sockets that share a port

Sockets of one family on one port share what orivon.net opened only where they ask for the same place: a socket bound to
another address gets a listener or a datagram socket of its own (`kernel/sockets/outside.ts`). Where the computer opens
only one of the two, they share it, and each still receives what its address is sent: a connection goes by the address it
reached, and a socket bound to the loopback, or kept to it with `SO_BINDTODEVICE` or `SO_BINDTOIFINDEX`, hears this
computer alone, and one kept to it by either option sends to this computer alone (`ENETUNREACH` to any other). A browser may open every address for the one asked: a TCP server is then given only the connections made to
the address it bound, the others are closed as they arrive, and the console says the port is open on every address.

## `localhost`

It is 127.0.0.1 and, where the computer has IPv6, `::1`. Asked for both, the C library answers 127.0.0.1 first, so a
server told to listen on `localhost` listens where a browser connects. Its `getaddrinfo` sorts by connecting a fresh
datagram socket to each address at port 65535 and reading its source: `::1` is answered as from `::`
(`kernel/sockets/udp.ts`), which puts it after IPv4. So `::1` comes second also where no name is given and for names under
`localhost`, and a program that connects such a socket itself reads `::`. Where the browser says the computer has no IPv6,
`::1` is on no card, in `/proc/net/if_inet6` or behind `localhost` in `/etc/hosts`; `/etc/hosts` keeps its
`ip6-localhost` line, as Linux does.

## What the site's page adds

Each member below is asked for in `kernel/browser-members.ts` or `kernel/family-resources.ts` alone, which finds out what the browser has; without it
the kernel does what it did before. Their names are provisional.

| What a program does | What is asked of the browser |
|---|---|
| Listens or binds on `::` or `::1` | `family` (`'both'`, `'ipv6'`) on `listen` and `udpBind`; without it, IPv4 under any address, and UDP over IPv6 stays in the family |
| Names an IPv4 address on an IPv6 socket (`::ffff:a.b.c.d`) | The IPv4 address, always: a site may reach it, and is refused it, exactly as when it is written short, and no IPv6 is needed |
| Sets a TTL or hop limit and sends a datagram | `ttl` on that datagram, as it was at the send, applied where the socket says `datagramTtl` |
| Sends a datagram on a connected socket | `UdpSocket.connect` with the first one, where the socket has its port to itself and is in no group, so that a closed port is told: the next call answers `ECONNREFUSED`. Without the member, on Windows, and through a tunnel or a proxy, the socket hears nothing of it |
| `getifaddrs`, netlink, `/proc/net` | `net.localAddresses()`; loopback alone where the page lacks it or the site may not ask (`::1` only where the computer has IPv6), and one stand-in private address beside it where the page tells none though the computer is online (a tunnel, a proxy), so that a program does not take itself for offline (a datagram socket on the stand-in opens on every address; where the family holds the port on loopback, one socket then serves both). It gives no card names or prefix lengths, so every other address is on `eth0`, alone (32 or 128). Netlink also tells a default route on `eth0` for each version it has: without one libtorrent takes a private IPv4 card beside a global IPv6 address for a local network, and keeps its DHT off it |
| Lists a folder | `readdir` with `kinds: true`, which spares a look at each entry for its type |
| `rmdir` | `fs.rmdir`, one call for three |
| Asks DNS for any record (`res_query`, its own resolver at 127.0.0.53) | `net.resolve({ hostname, type })`; its records are written into a DNS message that holds the answer section alone. Without it no name server answers |
| Sends to a group while its own programs listen | Heard inside as on Linux: by the sockets of the port, once one of them joined the group on the card it was sent by (`lo`, or the one that reaches others) |
| Binds a port under 1024 | Taken inside the family, as `/proc/sys/net/ipv4/ip_unprivileged_port_start` (0) says; the browser opens none outside |
| Joins an IPv6 group | `joinGroup` on a socket opened with `family` `'ipv6'` or `'both'`; datagrams to a group leave by the default card |
| Holds more than 64 programs, 512 threads or 256 MiB of shared memory | the `resources` grant, above the values of `app.undeclaredResources`, which also says the browser knows the declaration; without it a site keeps 1 GiB of shared memory |

## What no page can do

| What a program does | What it hears, and why |
|---|---|
| Sends urgent data: `send` with `MSG_OOB` | `EOPNOTSUPP`, and `recv` with it `EINVAL` as when none has come: `orivon.net` carries no urgent byte, and a connection inside the family is made the same way |
| Sends a datagram where the site may not, or where no route goes | The send answers its length, since the browser says so only afterwards. The next send there within a second fails, `EACCES` or `ENETUNREACH`; so does any next call on a socket connected there, or on one that was never bound and sent nowhere else. A server hears of it by no other call. While the computer is on no network the send waits up to 200 ms for the browser's word and fails itself, and `connect` fails at once where the site may ask for the computer's addresses |
| Reads why a datagram failed from the error queue: `recvmsg` with `MSG_ERRQUEUE` | The queue is always empty: `orivon.net` tells of a closed port, but hands over no ICMP message |

## Depends on, never imports

Within the shim the kernel uses `../wasi/` (descriptor tables, memory views, errno and times), `../fs/` (links
and the root of the site's files), `../net/local/` (the app's table of local servers), `../wasi-p2/` (name resolution and socket
release) and a few helpers of
`../` (`bind-scope.ts`, `limit-retry.ts`, `virtual-root.ts`, `user.ts`, `port-releases.ts`, `warn-once.ts`); `guest/`
uses only `../wasi/`'s memory views and errno. The kernel reaches files and sockets only through the `orivon.*` calls its options hand it, and the files the
site serves; a test hands it fakes. `guest/` imports nothing of `kernel/` and nothing that needs a polyfill.
Neither imports `../child-process/`, `../worker/` (the Worker that starts a kernel imports this, never the
other way) or a `node:` module outside `tests/`.

## How it works

- **A thread is a Worker.** The program's memory is shared between its threads and the kernel. A call writes
  its number and arguments in the thread's channel, adds to a word there that the kernel waits on with
  `Atomics.waitAsync` (where there is none, it posts a message too), and blocks in `Atomics.wait`. The kernel reads the arguments, works, writes the program's memory, and stores the errno.
  It never blocks, so many calls are open at once.
  Falling asleep and being woken take each side about 5 us, as long as most calls take to answer, so each first looks for the
  other's next word for 20 us, where that has paid lately (`Looks` in `channel.ts`): one that waits long takes no processor time.
  The kernel does not while another call waits for the site, whose answer it would hold up, and serves at most 16 calls of a thread before everything else has had a turn.
- **An epoll** asks a TCP socket, a pipe or an event counter whether it is ready once that has said that it changed, not at every
  wait (`tellsAll`, `kernel/waiting/epoll.ts`), so a wait costs what is ready and not how many connections there are. Where nothing
  has changed since the last wait, one with no timeout is answered by the thread itself (`shared-reads.ts`): an
  event loop that has work asks so at every turn.
- **Workers wait ready** (`kernel/workers.ts`), since one takes some 15 ms to load and about 3 MB while it waits:
  none for a program that starts neither a thread nor a program, one for a program that starts programs, and five
  once a program imports `thread_spawn`. They are made one after another while the program goes on; where many threads
  run, up to four are made at once. A Worker a thread has left is used again, and up to 64 of them wait some seconds
  for the next; 20 s after the last start one alone is kept. Five threads started at once run in 40 to 90 ms (Chromium 159, four busy cores), against 180 to 230
  with one waiting. Each thread still pays its own instance of the module, some 10 ms for a module of 3 MB.
- **Starting a thread** instantiates the program in its Worker, so what a thread is sent and asks is kept small: its types go as
  bytes, its functions by name only to a program that loads libraries, its exports by name to such a program and to one that calls
  `dlsym` (`infoForThread` in `module-info.ts`), and what the table holds is read from the module once (`casts-table.ts`), not
  tried in each thread. What other threads did to the table comes with the start. A program starts its threads faster the
  fewer functions it exports: an engine makes an object for each, in every thread (`-Wl,--no-export-dynamic`).
- **A program with a memory of its own** (an ordinary `wasm32-wasip1` build a shell starts) is rewritten as it is
  compiled, so that it imports that memory, shared (`kernel/programs/own-memory.ts`). The older `wasi_unstable`
  snapshot is translated to preview 1 in the guest (`guest/local/unstable.ts`).
- **Shared memory** is one more memory for the family, the arena, seen by every program at the addresses from 3 GiB
  up (`arena/layout.ts`), so an address means the same bytes in all of them, and atomics and futexes there work between
  programs. A program that has it is compiled with every memory instruction asking which of the two its address is in
  (`arena/rewrite.ts`); no other program is touched. In the build with fork, a first shared mapping or `shmat`
  unwinds the stack and the thread goes on in the rewritten module over the same memory; a program that names `shmat`,
  `shm_open` or `sem_open` does the same before its first thread, since running threads cannot be moved. Without fork,
  such a program has it from the start (`arena/marked.ts`), as does any that exports a function
  `__orivon_shared_always`, and one with fork that cannot unwind its stack. A file mapped shared is one region for all who map it (`kernel/shared/files.ts`). Cost against the unchanged
  module, Chromium 159: SQLite's speedtest 1.5 to 1.8 times, zstd 1.1 to 1.3, a hash map loop 1.11, a byte-by-byte copy 3.
- **A file mapped shared without the arena** (the build with exceptions, unless it is marked) is a copy in the program's own
  memory, which its C library tells the kernel of (`kernel/shared/followed.ts`; bit 32 of number 1000000 says the kernel listens).
  What the program stored is in the file for every read and before every change by the family, once a second for the page and
  other tabs, and once the program has ended, however it did. What the family writes to the file is in the copy when the write
  answers. Two programs that map one file, or two mappings of it in one program linked with an earlier C library (a later one
  gives them one address, or refuses the second with `ENOMEM`), are two copies, and what is stored in one is in the other at those moments, and when a program takes or gives back a lock of the file (`fcntl`, `flock`), not at once: programs that take turns by a lock lose nothing. Where both are stored in before
  that (on Linux they are one memory), the later exchange wins, byte by byte. A byte that nobody else stored in, by memory or by a
  call, keeps what was stored in it, whenever that was: bytes reach memory by atomic exchange (`kernel/shared/exchange.ts`), and no
  thread of the program waits for it. A store of what the byte already holds is not seen as one. A program that maps no file pays
  nothing; one that does, the comparison of what is read with the copy.
- **The same, by an earlier library**, which says nothing and writes a copy to the file at `msync` and `munmap`: the kernel
  recognises the copy by the calls (`kernel/shared/copies.ts`). A page is followed until the library first writes it back, which it
  does for `msync` and before it gives the page to something else, and does not say which: from then on what is stored there
  reaches the file at the next `msync` or `munmap` alone, as for both mappings once the program maps the same file a second time.
- **Memory another thread grew.** An engine tells a thread of a shared memory's new size only when it next gets to it,
  so for a moment its atomic and bulk instructions, on ARM its plain stores too, and the length of `memory.buffer` in
  JavaScript are out of date. Every module is compiled with each atomic and bulk instruction turned into a call that brings
  the size up to date (`memory-bounds.ts`): before it where its own address is past the size the thread knows, and after an
  atomic one that may have read what another thread wrote, a pointer into the new part among it. For that whoever grows the
  memory writes its size to a word (`memory-size.ts`) in a page of the host's behind the program's first ones: `memory.size`
  does not tell of that page until the memory grows, and is one more from then on. `GuestMemory` brings the size up to date
  before it says a pointer is bad.
- **Memory grown in steps.** That word is the program's size, which its `memory.size` and `memory.grow` answer by. The engine's memory is
  grown ahead of it by about an eighth of what it has, 1 MiB at the least and 32 MiB at the most, and by what was asked where that is more or
  no step fits: on Windows and macOS an engine gives the whole memory its rights again at each growth, so 64 KiB at a time would cost the
  square of the size. `/proc`, `getrusage`, a fork's copy and what a page counts of a program go by the word; the bounds of a call's pointers, and of a
  load or a store, are the engine's. So one just past the program's size reads zeros where it trapped or answered `EFAULT`; what it writes
  there is found by the next growth, which a program takes to be zeros. The memories of the host's own (`kernel/shared/arena.ts`, `kept-pages.ts`,
  `kernel/vfs/thread-copies.ts`) grow ahead too; the one a family shares is cleared as it is handed out.
- **Which memory is grown ahead.** An engine's own `memory.grow` starts where the engine's memory ends, past what was ahead, and what it takes
  would be given out again. So a memory is grown ahead only where all that grows it goes by the word. A rewritten program says so in its
  section `orivon.size`, and the host then sets a second word beside the first (`stepsAhead`), which the program's `memory.grow`, that of every
  library and module it loads, and the host's (`growMemory`) look at each time. Where it is not set each growth is what was asked and starts at
  the engine's end, and the word follows it. It is not set for a program an older host rewrote that is compiled as it arrives, and it is taken
  back (`stepsNoMore`) when code is loaded that the rewriter cannot read. One thread at a time has the engine take a step, never past what the
  host allows.
- **A program rewritten ahead by an older host** (`wasix-runnable.mjs`) has its two functions made anew (`growAhead`) where the host compiles it
  from its bytes: run from a file, or started by another program. A page that starts one with `inPage` compiles it as it arrives, which is not
  done a second time: that one grows its memory as it asks until it is published again with this version's `wasix-runnable.mjs`. One without the
  word (it has no atomic instruction that reads and loads no library) always does.
- **Memory cleared again.** A `memory.fill` of 1 MiB or more with zeros writes only the pages that hold something else
  (`memory-bounds.ts`): a program that reserves half a gigabyte twice, which its C library clears the second time, takes none of the
  computer's memory for it on Linux (Windows and macOS take a page that is only read as well). Clearing zeros takes no longer than writing them, and clearing what was used a little longer.
- **What a thread's own JavaScript leaves** (its instance's making, code it installed) stays until its engine collects, which it does as
  it allocates and so not while the thread waits. Nothing here asks for it: an ordinary collection gives next to nothing back of a thread, the
  engine's last resort (`collectNow` in `collect.ts`) drops the code not yet optimised of the whole process with it, and buffers large enough for
  one in between are counted as used on Windows, by every thread at once. In Node a smaller young generation for each Worker
  (`resourceLimits.maxYoungGenerationSizeMb`) saves a megabyte or more of each, and costs a program with many threads some 5% more
  processor time to start, so it is not set.
- **The site's files** that `spawn`'s `inPage` names are held once, in shared memory, for the page and every program it starts, and the
  program's own bytes with them.
- **The starting folders** are at 3, 4 and 5 when a program begins. A C library that asks `fd_prestat_get` for
  `HIDDEN_FOLDERS` first has them moved there, out of the program's sight, and 3 is its first file's number; `exec` and
  `posix_spawn` put them back for the next program. Where they stay, the number stays the folder's for paths when the
  program puts a file of its own there (`exec 3<file`), and closing that file puts the folder back
  (`kernel/descriptors.ts`).
- **One computer for a visit.** The steady clocks, `/proc/uptime`, `sysinfo`, `btime` and the start times of processes count from one moment, a second before
  the first page of the visit that ran a program ([`../worker/computer-start.ts`](../worker/computer-start.ts)): the same for every program of the site that runs at once,
  whichever page or child started it. The time a computer sleeps is not in it.
- **Answered in the guest**: clocks, randomness, futexes. A function nobody answers fails with ENOSYS and one
  console line; one a module imports that is not WASIX's ends the program, naming it, only when called.
- **What the host has to say** goes to the page's console and never to a descriptor of the program's: where a program crashed, a call
  nobody answers, what is done otherwise than on Linux. The C library says its own lines there too, by the number of an unheard
  `syslog` line (`kernel/calls/linux-names.ts`), once for each program of a family. A program linked with a library older than that
  writes them on its stderr itself. The kernel's Worker and its threads' have consoles nobody
  may see, in a hidden page of the browser: their lines go to the page that started the program (`worker/notes.ts`). `ORIVON_WASIX_STALL`'s report goes to the console as well. On stderr are only the words glibc's
  loader has there.
- **Contexts, closures, calls of unknown type** are the guest's too (`guest/local/contexts.ts`,
  `closures.ts`, `dynamic-call.ts`). A switch suspends the stack with `WebAssembly.Suspending`; each context
  but the first keeps its C stack in pages the guest grows, 1 MiB for the first 32 and 128 KiB after. A closure
  and the loading of a call's arguments are small modules the guest writes (`guest/trampoline.ts`), so no
  JavaScript frame stands between them and the program. A closure slot freed by a thread that did not reserve it
  goes back to the one that did, through the record of libraries. From a signal handler a switch answers ENOTSUP.
- **An ended program's memory** is given back by making a large ordinary buffer, given back at once, in the kernel and in each guest
  that ran it (`kernel/reclaim.ts`), at once for a large memory and after four small ones: shared memory brings on no
  collection of its own, and a page holds only some hundred, however small. A program that
  sleeps keeps its Worker from collecting, so from 48 memories on, running and ended ones together, a Worker drops what it
  holds before it runs the next program. A memory that cannot be had is asked for again for about a second while they
  are collected. A kernel's Worker lingers 100 ms after its family has ended, since
  one that closes at once leaves its guests' Workers running.
- **`dlsym` in a static program** finds what it exports (`--export-dynamic`): every thread puts those functions in the table in one order
  before it runs (`guest/local/static-symbols.ts`).
- **`dlopen` in a static program** loads the same libraries as any other (built `-shared`, with position independent code), by the same
  linker (`guest/local/static-libraries.ts`). The program is linked with `--growable-table` and exports its table, `__stack_pointer`,
  `__tls_base` and, if it uses `longjmp` or C++ exceptions, `__c_longjmp` and `__cpp_exception`; the C library of the `eh` build has no
  `dlopen`, so it calls `wasix_32v1.dlopen` and `dlsym` itself. A library finds what the program exports, then what its datum `__orivon_symbols` lists:
  `struct { unsigned functions, data; struct { const char *name; const void *address; } entries[]; }`, the functions and then the data, each
  part sorted by name as `strcmp` has it; an address of 0 is a name the program has not. A list costs a thread nothing until it opens a library,
  where each export costs every thread an object. A library's slots come after all the program had reserved (`code_slots`), and a thread that
  starts has the libraries, and storage of its own for each, before it runs anything of the program.
- **Libraries** (`dlopen`, and a program linked with shared libraries) are linked in each thread, over the shared
  memory and its own table (`guest/dynamic/`). The kernel finds and reads the files and keeps a record of what was
  placed where; every thread repeats it in order, so all agree. No thread waits for another to do so:
  one that computes may make no call for hours. A thread that calls through a slot it has nothing in asks the host first
  (`call-casts.ts`), which repeats the record then, so an address one thread was given is good in all of them at once; what a closed library
  or a freed closure had goes to nobody until every thread has let go of it. Two kinds of program are different: one started with
  `ORIVON_CALL_CASTS=0` waits for its other threads, and one that writes code, whose calls are run as written, waits 200 ms at the most
  for threads that compute, and its code reaches an address another thread has just found only once its own thread has made a call of the host. A library that nothing holds any more is let go of
  (`orivon_32v1.dl_close`): the thread that closes it has the C library run its destructors, every thread drops its instance and empties its table
  slots, and its memory and slots go to the next libraries. What another library needs, or found a name in, stays with that one; one with
  `thread_local` destructors stays for good. The record forgets what is gone, so a thread that starts later never hears of it. A guest also answers what a program asks about its modules
  (`orivon_32v1.dl_modules`, `dl_address`, `dl_next`: `dladdr`, `dl_iterate_phdr`, `RTLD_NEXT`), and what `LD_PRELOAD`
  names is placed first and answers before the program. A library finds names as Linux's loader has it (`guest/dynamic/scopes.ts`): the program, what
  came with it and what was opened with `RTLD_GLOBAL`, then the library opened and all it needs; the first definition wins, for a library's own
  calls too, which are rewritten for it where another module defines the function before (`interposed.ts`). A library linked with `-Bsymbolic` keeps
  its own. `RTLD_NOW` refuses a library with a function nothing defines; with `RTLD_LAZY` the call of it ends the program.
  A program with both libraries and `fork` (the C library's forkpic build) keeps asyncify's state in one pair of
  globals the program exports and each library imports, so a stack is saved through any module's frames; a library
  built without it is refused. A forked child, and a program compiled again for shared memory, loads what its parent
  had at the same places, initialising nothing: its memory has the data, and each module is pointed at its
  thread-local storage where it is (`guest/dynamic/`). `fork` while a library runs its constructors is ENOTSUP,
  since the host calls those and could not be rewound into them.
- **Waiting** in the kernel is one primitive, `call.wait`: a condition variable over `Waitable`s. A signal ends
  any wait with INTR, and the end of the process ends every wait.
- **Work that goes on after an `await`** must not reach a program that came after: a `Call` holds the memory and the
  descriptor table its program had (`exec` makes new ones, and a closed table releases what is added to it), and a
  call asks `live()` before it starts a process, replaces a program or moves a folder.
- **Output to the site** (`kernel/site-output.ts`) is a pipe of 128 KiB: a write is done once its bytes are held, and waits (or
  fails with EAGAIN, where the descriptor may not wait) only while there is no room. The first bytes leave at once, and what is
  written until the site has taken them leaves after as one piece of at most 64 KiB, so a program of many small writes
  costs the page a turn for all of them. What stdout holds leaves before stderr takes more, and the other way round, so the site
  sees both in the order they were written. All of it leaves when the last descriptor closes and when the first program
  ends. A site that closes its end is told to the program by ECONNRESET or EPIPE, as at the socket pair Node gives one.
- **The family goes on** past its first program for as long as another runs, in its session or out of it. The site hears that
  program's end at once, the end of stdout and stderr each when nobody holds it, and that all is over (`gone`).
- **Ending** a thread is a wasm trap, never a JavaScript exception: a program's `catch_all` catches the latter.
  A thread that only computes is terminated; one that waits in a futex is woken until it has left.
- **C++ exceptions with fork**: asyncify takes no function that holds a catch, so such a program imports
  `invoke_<types>` for each call inside a `try`. `guest/exceptions.ts` answers them with WebAssembly written at run
  time, which catches the program's tag; a throw nothing catches ends in the program's `std::terminate`.
- **Stacks** (the builds with `fork`, `vfork`, `setjmp` by asyncify): asyncify's frames go in the free part of
  the thread's stack. `fork` copies the memory with the saved stack in it; a `jmp_buf` holds only the number of
  a snapshot the thread keeps while that number is anywhere in memory; a signal handler's frames are rebuilt by
  calling it again. A `vfork` child has no thread: its parent's answers for it until it execs or calls `_exit`. It may
  `fork`, and `vfork` in its turn: each parent has the thread back in order, and its own signals wait until then.
- **Programs** are found through the same files a program sees (links, `/tmp`, `/dev/fd/N`). What the site serves in a
  folder of PATH also looks like a file there to `stat`, `access`, `open` and a listing, which can only name
  the served programs already looked up. The program a page starts is found by its `argv0` too, wherever the site keeps it: a
  bare name is a file of `/usr/bin`, as where a shell found it by PATH, and one with a slash is that path. So it starts itself again by `argv[0]`,
  by PATH and by `/proc/self/exe`, which names the file itself: the path in `argv0`, where the start brings the program there or no other file is,
  whatever address the site serves it at (`startedAs`). `$ORIGIN` is that file's folder, then the one of the address.
- **What a site serves is, to its programs, a file of root's** that everyone may read, wherever it lies: below `/orivon/app`, below `/usr`, or beside the
  pages. Its owner is 0, its mode 0644, or 0755 for a program and a script, and what is told before a write (`access(W_OK)`, the mode) is what the write is
  told: EACCES to open it for writing, cut, remove, rename or rename over it, EPERM for its mode, owner and dates, EEXIST to make something at its name.
  **A folder that has such files in it is the program's own**: it is there from the start, new files and folders go in it, to the site's storage,
  and a listing has both. It is not removed (ENOTEMPTY) and not renamed (EACCES). The root alone is listed without the programs found beside the pages.
- **A shell and the utilities** stand at `/bin/sh`, `/bin/<name>`, `/usr/bin/<name>` and `/usr/bin/env` where the site
  ships none (`kernel/programs/packaged.ts`), so `system`, `popen`, `wordexp` and a `#!` script run. They come last:
  after what programs wrote, after what the site serves at that path, and after a program it serves at its root under
  that name. Each file is fetched from the site's `/orivon-programs/` (or the folder `spawn`'s `programs` option
  names) when a program first asks; the bundler plugins lay them there for a site that holds `child_process`. A
  site that serves none is told what to add, once, in the console. DejaVu Sans is at
  `/usr/share/fonts/truetype/dejavu/` by the same route, with `/etc/fonts/fonts.conf`; the computer's own fonts are
  out of reach.
- **A regular file** read on from where the last read ended is asked for 64 KiB at once, and its stat is kept
  (`kernel/vfs/fresh.ts`): both until the kernel writes the file, until anything from outside reaches the family (a
  message, a path looked up, a signal), or for 20 ms. The first 16 KiB of a file opened to be read are asked for with the
  open, and good for its first read for 500 ms, unless something came from outside, a lock was taken or a name was made or
  taken away, which is how programs that write one file take turns. A file that was only read is closed behind the program (what removes or renames a file waits for that).
- **A name in a folder the site ships is looked up by the thread itself once it asked for two.** The kernel sends the rest of the folder's names beside
  its answer, with what `stat` says of the site's (`names-known.ts`, `kernel/meta/tell-names.ts`, `guest/local/names.ts`): a program that loads a hundred modules
  asks for a thousand names, most of them not there. All of it is good while one shared count stands still, which the kernel raises before and after every call that is
  not known to leave names alone (`namesStay` in `kernel/vfs/fresh.ts`: a new call is not, until it is listed there), when it hears of a change, and for 500 ms at most from when the store was asked.
  No folder is told of that holds a link, or that a kept mode closes, nor any while there are named pipes.
- **What lies below the app's files and ships in shared memory is looked up by the thread, without the kernel** (`shipped-names.ts`, `guest/local/shipped.ts`): `stat`, `access`, the open of a name that is not there, and a file read whole
  (10200). A shipped file never changes, so its answer always holds, but for one of which a mode, a date or a link is kept, which the kernel is asked about. That something is not there holds as long as the app has nothing of its own there: the kernel
  stamps the folders it has seen, one stamp being good for every folder below it that the app has not, until the family changes a name in a shipped folder, anything arrives from outside (`fs/outside.ts`: a message, a socket's bytes, a change another realm tells), the store shows
  that somebody else was at work (below), or 500 ms are over. A process whose PATH has a folder that goes with the working folder asks the kernel for every name that is not there. `tests/fixtures/names-model.c` is a random program that looks, changes and compares
  with Linux: `tests/names-model.test.ts` runs it on this computer, `scripts/wasix-names.mjs` in Chromium. A name of the app's own, one that differs from a shipped one by the case of a letter, and one with other characters than letters, digits and `_.@+-` are the kernel's to answer.
- **A file the site ships** that lies in shared memory (by itself from 32 KiB on, or in an archive of that size, however small it is), opened to be read by the first program (one that cannot fork), is read without
  the kernel: its bytes lie in shared memory, every thread is started with them, and `read`, `pread` and `lseek` copy and
  move by themselves (`shared-reads.ts`, `guest/local/reads.ts`). A block the kernel writes says which descriptors
  these are and holds each open file's position. Nobody watching such a file (inotify) hears of those reads.
- **A file the program made**, or one nobody has written for ten seconds where no other writer is known in the site, is read the same way once it was read three times (or asked three times what it
  is, up to 1 MiB): the kernel puts a copy of it, 8 MiB at most and 64 MiB for all, in memory the threads share (`kernel/vfs/thread-copies.ts`), and answers
  every program of the family, `fstat` and the end of the file from it too. What the family writes, appends or cuts goes into the copy once the store has it, or
  with the small writes that wait; so a file open to be read and written is read by the thread itself. The copy is given up when the family maps the
  file or a write fails, when another realm says it changed the file, and when something watches for reads. A change made by someone who tells nobody is
  noticed within 500 ms, by a look at the file while the copy is in use: at its date, and at every byte where the family wrote since the last look. It is
  seen at once by opening the file again. Each open file is held to the store's answer for its own before it is read from the copy, since another program may have put
  a new file at its name; and once another writer had its turn, a file opened before is copied no more, for that one may have moved it and it is then changed under two names. After either the file is read as any other. A browser whose shared memory does not grow has no copies.
- **Where an open file is read next is a thread's to move** (`PLACE_ONLY` in `shared-reads.ts`), also of a file whose bytes it does not have: `lseek`
  from the start or from where it is asks the kernel nothing, for 256 open files at once.
- **A small write there is room for** (16 KiB at most, to a TCP socket, a pipe or an event counter) is not
  waited for: the thread leaves the bytes in its channel and goes on (`post` in `channel.ts`), as a write on Linux is done once
  the kernel has them. The places in shared memory (`shared-reads.ts`, `kernel/placed.ts`) say how much each file takes. Nobody can
  tell the difference: the kernel does every posted write, in the order they were posted, before it begins any other call or ends a
  thread; a thread of any program that would answer by itself asks the kernel while one is under way; and none is posted while a file's
  bytes are still on their way to the store. Each program has places of its own, and the child that borrows its parent's thread none.
- **What there is to read of the connections an epoll names goes with its answer**, where it is 16 KiB at most, and the thread's next `read` of one takes it from
  there (`offer` and `takeAhead` in `shared-reads.ts`, `ahead` in `kernel/sockets/tcp.ts`). It leaves the kernel the number of bytes, which the socket looks at before anything is done
  with its input. Whatever is told of the socket meanwhile, a write under way, a read by anybody else and the end of the program end the offer: the kernel is asked then.
  `tests/ahead-reads.test.ts` compares a random program with Linux, and counts every byte where many read at once.
- **A write goes to the store before the call answers**, but for small ones that follow each other within 50 ms (1 KiB at
  most each, on a file that is not mapped, appended to or opened to be synced; `kernel/vfs/late-writes.ts`): the first
  goes as any other, and those after it are answered at once and go together, 5 ms later at most. They reach the store in
  the order the family wrote them, a run after the other, and every call that anybody else could notice (a message, a file
  made, moved, synced or closed, the program's end) waits until they are there. So a tab that is closed leaves the files as
  a program killed a moment earlier would have on Linux, never a later write without an earlier one, and nobody was told of
  a write that is not there. One the store refuses is written to the console, and is the error of the next call that writes,
  cuts, syncs or closes the file; those answered after it never reach the store.
- **A call that names a path** costs one of the site's calls, so what was seen is remembered for up to 500 ms
  (`kernel/vfs/seen.ts`, `remember.ts`): what is at a path, the names in a folder, and that nothing is there. It follows
  every change the family makes and every change told by the shim, and is forgotten when anything from outside reaches
  the family (input, a socket, a wait on the clock). An empty file, which may be a link, is kept 20 ms only.
  A change made by someone who tells nobody (a file manager, a page that writes with `orivon.fs` itself and sends no
  message) is seen within that time, and with it all that was changed before it as soon as the program can know of it: a
  look, a listing or a read that finds what this family did not make (`Seen.answered`, `RegularFile.fetch`) makes all else
  that was seen old, here and in every thread. So does a lock or a name that one alone gets to make or take away, where
  another part of the app is there to give it (`othersExist` in `fs/notices.ts`). What is left: new bytes of a file whose date was looked at a moment before them are no sign yet; nor is what the first listing of a folder shows, which has nothing to be compared with; a lock given back by the
  page's own `orivon.fs`, which no part of the app is told of, leaves what was seen up to 500 ms before it; and a mode or
  a date that another program sets is in no disk, so it is known once its message is here, a moment later.
  The store of links is asked once for each empty file, by its time.
- **A file the site ships** is in memory when the program runs, so a call that names one, reads it or closes it is answered in the
  turn it is asked in (`Vfs.glance`, `openShipped`): the thread that asked is still looking for its answer then, and
  need not be woken. A name that is missing in a folder that ships is known from the folder's list, without a call to the page.
- **Open files** of the site hold one of the browser's handles each. The kernel opens until the browser refuses
  (`limit`: 100,000 handles, or 64 or 1,024 in an older one), then gives back the one idle longest and opens its file
  again by its path when next used (`kernel/vfs/handles.ts`). A file removed or replaced while open keeps its handle;
  one another writer replaced while its handle was given back answers ESTALE; an `open` with nothing left to give back
  answers EMFILE.
- **A stream to the page at descriptor 3**, where the kernel is made with `ipc` (`kernel/ipc.ts`): a socket pair as
  `sock_pair` makes one, so it reads and writes both ways with back-pressure and `F_GETFL` says `O_RDWR`. It is put on
  number 3 after the folders are on theirs, so paths go on resolving in them. A program whose
  library shows it its folders gets that folder back with `close(3)`; one whose library hides them has nothing there then.
- **Links and the names of the top folder** are the ones `../fs/` keeps for the site's Node code: a symbolic link
  is followed by the kernel (`kernel/vfs/links.ts`), a hard link's names all lead to one file and one inode
  (`../fs/named-fs.ts`, `kernel/vfs/nodes.ts`), and every change to them goes through the store's one change at a time.
- **A file's mode, times and attributes** are the records `../fs/records.ts` keeps, so a Node program of the site reads
  what a WASIX program set, written up to 100 ms after the change so that several are one write, at the latest at `fsync`
  or the family's end. What a mode forbids is EACCES (`kernel/meta/`); a file the site's storage holds runs once
  it has the execute bit, and one the site serves runs as it is.
- **The working folder** follows a rename in the kernel, so `getcwd` and children see the new path. The C library
  keeps its own copy of the text for relative paths, which does not move.
- **Limits** are in `kernel/limits.ts`. A browser holds only so many shared memories at once, so a program
  that cannot be given one is refused with ENOMEM, and the family goes on.
- **Signals**: the C library keeps the handlers and masks; the kernel marks a signal pending, ends the wait with
  INTR and wakes a futex (`kernel/signals.ts`), and the guest runs the handler and decides what goes on
  (`guest/local/signals.ts`). One whose default action ends a program that does not handle it ends it at once, unless
  the thread it is for, or every thread of the program, blocks it or one waits for it. A library that says what it
  blocks has blocked signals queued here until a thread takes
  them; one that does not keeps them itself. A sleep over `thread_sleep` or a `poll_oneoff` of clocks alone runs the
  handler and sleeps on, as under Wasmer, since an older library cannot hear EINTR; one over the `syscall` import ends
  with it. A wait that also watches a file answers INTR. A child of a program that handles signals is not ready for
  them until its C library has registered its handlers again: the ones it catches wait for its next call, a vfork
  child's for its exec (`kernel/early-signals.ts`). A vfork parent takes nothing on the thread it lent until its library
  says it has its actions and mask back, which is after the exec or exit answers (`kernel/lend.ts`).
- **Crashes**: a trap is the signal Linux raises for the same fault; the program's handler runs once and the program
  ends by it (`guest/crash.ts`). Where that handler ends the program by the same signal, a line on the console says where
  the trap was, as the system's log does on Linux: the program itself then says nothing of it. A program's stack lies below its data (the toolchain's linker, and the host for one
  that loads libraries), so running out of it traps: the handler gets room at the bottom of the same stack, and in a
  build with fork may leave by `siglongjmp`. The stack of another thread lies in the heap and has no guard. The site sends a signal with `child.kill`. A thread
  takes a signal at its next call. In a family whose first program is started in a terminal, and with a library that has
  `__orivon_preempt`, also at the head of its next loop: the kernel sets a word of the thread's own
  (`preempt-checks.ts`). A program that links `setitimer`, `alarm`, `ualarm` or `timer_create` gets it wherever it runs (`preempt-marked.ts`; a timer armed only by a loaded library is not seen). `ORIVON_PREEMPT=1` asks for it for any program, `ORIVON_PREEMPT=0` refuses it. A loop that only counts is not
  asked (`counted-loops.ts`). Cost against the unchanged module, Chrome 159: SQLite's speedtest 1.05,
  zstd 1.00, a tight loop 1.00, deep recursion with no loop 1.45; Node 24 with branch hints: zstd 1.06, Lua 1.07. The library passes it by inside its
  own locks. In the build with fork such a handler forks and jumps
  as any other, but its child has no copy of the loop: it may `exec`, exit or jump out, and ends by SIGABRT with a line on the console if the handler returns (`guest/local/preempt.ts`). A function that calls
  `__orivon_jump_point` is left as it came: it holds a `setjmp`, and the compiler wrote its checks, as calls that a jump back into that function is caught round. Libraries loaded later are unchecked. Where a signal whose default action ends a program is still untaken after 3 seconds
  (provisional, `kernel/limits.ts`: what real programs compute without a call would settle it), the program is ended by
  it, handler or not. A signal from the program's
  own interval timer does not end it this way.
- **Process groups** are numbers the C library keeps: `setpgid` and `setsid` never reach the kernel. So `kill(0, s)`
  reaches the whole family, also from a program that left it; `kill(-1, s)` all of it but the caller; `kill(-n, s)` the
  family when `n` is its first program's number, else the living process `n` with what it started, whether or not `n`
  made a group; any other number is ESRCH.
- **A program started again** from the same file, by its number, size and times, is neither read nor hashed again, and its
  processes hold its bytes once (`kernel/programs/files.ts`); a file written in the last seconds always is.
- **Without a terminal** descriptors 0, 1 and 2 are pipes as Node's `child_process` makes them on Linux, one end of a
  socket pair each: `isatty` says no, `fstat` a socket, and libuv a named pipe.
- **The terminal** a site asks for (`spawn(..., { terminal })`) edits lines and echoes as a Unix one does
  (`kernel/terminal.ts`).
- **Run it in plain Node**: `node scripts/wasix-run.mjs program.wasm` (`ORIVON_WASIX_TRACE=1` prints each call, `ORIVON_WASIX_COUNT=1` says how many of each there were). `--dir <folder>` makes a folder the program's `/`; a symbolic link in it that leads out of it is refused.
  Files and devices at this script's descriptors 0, 1 and 2 are such to the program. `--tty` gives it a terminal with the modes of the one the script runs in.
  `--fd3` gives the program the two-way stream at descriptor 3 that a site's `stdio[3] = 'pipe'` does: it is descriptor 3 of the script.
- **Publish it rewritten**: `node scripts/wasix-runnable.mjs program.wasm` does this host's rewriting (`kernel/programs/prepare.ts`)
  once, calls of another type included, and marks the module, which a start then compiles as it is. A program of 16 MB starts 0.15 to 0.45 s sooner.
  A program run with `inPage` is compiled while it arrives, so one marked before that rewriting was part of it runs without it.
- **See where a start's time goes**: the Worker of the kernel and each guest mark its stages (`stamp.ts`), which the Performance
  panel shows on their timelines as `orivon program: ...`.
  `node scripts/program-start.mjs <site> <program.wasm>` starts a site's program many times in headless Chrome, or with `--node` in Node, and prints
  the middle and the spread of each stage, for one build of this package or several in turn.

## Measured

In headless Chromium 152 (Electron 44), as numbers to judge a design change against, not limits:

| What | Cost |
|---|---|
| A call to the kernel | 5 us with `Atomics.waitAsync`, 11 us by message; where it follows the last one closely 4 us with all a program does around it (`geteuid` in a loop, Chromium 151) |
| A context switch | 0.2 us |
| A first guest Worker; eight at once | 12 ms; 25 ms |
| A thread created and joined | 0.6 ms (Wasmer 7.6.0: 0.5 ms) |
| A thread that stays, one of a hundred started together | Chromium 5 to 9 ms, Node 11 to 15 ms on 4 cores, most of it the Worker itself |
| `posix_spawn` and `waitpid` | 1.5 ms (Wasmer: 1.5 to 1.8 ms) |
| `fork`, `_exit` and `waitpid` | 2 to 3 ms, 32 ms with 64 MiB of memory (Wasmer: 3 and 26 ms) |
| Ending a thread that only computes | up to 2 s, during which it still uses a core |
| Shared memories with a 4 GiB maximum in one process | at most 124, then NOMEM; dropped ones are given back |

## Limits

**What a page's renderer can hold is one budget for all its programs** (`tab-share.ts`), since past it the engine finds no memory for
itself and the tab is gone without a word. Chromium's sandbox gives a renderer 8 GiB of private memory, 16 on a computer with more
than that, and counts every page that is mapped, touched or not; Linux gives a process 65,530 mappings. The page makes a shared block
and gives each start a row of it, sent in `resources.tab`: a Worker counts 17 MB (8 of them its thread's own stack), a kernel's 35, the stack of a
waiting context 1.06 MB and three mappings, a program's memory what it has. Past 6 GiB (14) or 52,000 mappings a start and a copy fail with `ENOMEM`, a thread
with `EAGAIN`, a context with `ENOMEM`, `memory.grow` with -1, and the console says once which limit it was. The numbers are measured
in Electron 44 on Linux and hold for every system. Two tabs that share a renderer count each for itself.
A forked child and a thread of JavaScript count what they start in the block of the page or child host that made them: each has a row (106 MB, as a
kernel started by one has: they hold the whole runtime), and when it ends the rows of all it started go with it.

- A program is counted at 64 MB until a second after its first call, and a start holds that much from before its Worker is made, so that what is let
  begin can begin. A start that finds no room waits for the programs that end or settle, 12 s after the last of them and a minute at most, then
  fails with `ENOMEM`: of 200 small programs at once some 80 run on a computer of 16 GB (14), and the others are refused.
- A program's memory grows by an instruction no call of the host's sees. `kernel/holdings.ts` looks at the sizes each second, ten times one when half
  is taken, and writes beside the size's word how large each may be for now, which the rewritten `memory.grow` reads.
- The stack of a waiting call is the engine's, and when it goes its addresses stay taken: one mapping of the 65,530 for the life of the tab.
  Stacks take 85 of 100 parts of either at most, so that programs and threads still start. So a context's call is a loop that takes the next context (`guest/local/kept-stacks.ts`), across programs too. A context is dropped by
  an exception only that loop takes; in a program with a `catch_all` that does more than throw on, or with code loaded since, by a trap, which ends the stack.
- A stack keeps the memory of the deepest call that ran on it. So those a thread's contexts have left go back after ten seconds in which none came
  or went (four times as long each next time), all but 64, where the thread's event loop turns; one that sleeps in a call has no such turn, and a program that knows it has no more use for them says so
  first (`context_rest`). Each that goes leaves its mapping, so neither gives any back once a quarter of the tab's mappings are taken.
- A call that waited and ended keeps 32 bytes of the thread's own stack until the event loop has a turn: each 1,024 are given one.
- A Worker told to end is gone some time later, and never if the Worker that made it is gone first. Each holds a Web Lock while it runs (one whose script is still loading is told to end once it has asked for it),
  and the kernel's Worker is over when it has got them all, or after two minutes (`kernel/launch.ts`). It does not close itself, which in
  Chromium may leave it and its Workers for good: it says so, and its maker ends it (`../worker/end-later.ts`). A start that is stopped before its program runs
  goes the same way (`leave`), and one that never got a Worker gives its row back at once.
- What a Worker leaves mapped for good is little: it counts as a quarter of a mapping, a kernel's as half, so a tab has room for tens of thousands of starts.
- The renderer keeps some of the memory of Workers that are gone, for the next ones: 3 MB of a thread's, 12 of a kernel's, 56 of a forked child's. The most there
  ever were at once is counted from then on (`Cost.kept`): after 300 programs at once a tab has room for fewer threads.

`kernel/limits.ts` bounds what one family of programs may make the kernel hold. They are **provisional**: what real
programs use, measured, would settle each. The ones a program can meet:

| Limit | Value | What would settle it |
|---|---|---|
| Processes, threads | 64, 512, or what the site's `resources` grant says; never more than 800 threads, 361 on a computer of 16 GB or less and fewer where it is small (`kernel/family-resources.ts`) | Builds and servers that run the most at once; the 124 shared memories bound processes from above, and a tab of Chromium 159 crashes between 1,250 and 1,400 threads on a 15 GB computer |
| Descriptors | 1024, raised by `RLIMIT_NOFILE` to 524,288 | Linux's own |
| Bytes held by pipes and sockets together | 64 MiB, and past it 4 KiB of its own in each | A pipeline or server that keeps more in flight |
| Datagrams one UDP socket holds unread | its `SO_RCVBUF` in bytes (256 KiB, 4 MiB at most), each counted with 128 more | What a transfer over UDP leaves unread at its busiest |
| Descriptors in flight on Unix sockets; inotify instances; UDP_SEGMENT datagrams in one send | the sender's RLIMIT_NOFILE; 128; 64 | Linux's own |
| Byte ranges locked on one file | 4096 | What a database holds at once |
| A file's or folder's whole path, from the root of the site's files, also where a program comes to it a folder at a time | under 4,096 bytes on Linux with the browser's own folder in front, 1,024 on macOS; past it `ENAMETOOLONG` | The browser keeps a site's files as files of the computer, under their paths, and the computer refuses a longer one. Linux lets a program make such a tree in steps |
| Shared memory of a family (anonymous mappings and segments whole, a mapped file by what it holds); System V segments | 256 MiB, or what the grant says up to 1 GiB; 4096 | What a database server's buffers take |
| Arguments and environment; a program or library | 2 MiB; 512 MiB | Linux's ARG_MAX; the largest program a site ships |
| Signal grace before a program that only computes is ended | 3 s | What real programs compute without a call |

