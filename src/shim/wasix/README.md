# src/shim/wasix: a WASIX host

Runs a program compiled to WASIX (WASI plus processes, threads, sockets and signals) as
`child_process.spawn` runs it: a module that imports a shared memory, the WASIX calls or `wasi_unstable` is this host's, any other stays with
the preview1 host (`../wasi/`). It translates; it holds no authority.

## What is here

| Path | What it is |
|---|---|
| `abi.ts`, `channel.ts`, `messages.ts`, `module-info.ts` | What the kernel and a guest share: the calls a program imports, the shared block a thread asks over, the messages between Workers, and what a module's bytes say about it |
| `memory-bounds.ts` | A module rewritten so that a thread's atomic and bulk memory instructions see what another thread grew |
| `errno.ts`, `signal-names.ts` | The errno numbers, and the signal names `child_process` reports |
| `collect.ts` | The allocation that makes an isolate collect, which the kernel and a guest both use |
| `kernel/` | The kernel of one program and every program it starts: processes, threads, descriptors, waiting, signals. `calls/` answers the calls by area |
| `guest/` | The script of one thread's Worker: links the imports, calls the entry, and answers what needs nobody else (`local/`) |
| `guest.generated.json` | `guest/entry.ts`, bundled; `tests/guest-bundle.test.ts` keeps it current (`ORIVON_WRITE_WASIX_GUEST=1`) |
| `tests/` | Real programs (`fixtures/*.c`, built by `scripts/wasix-fixtures.mjs`) on the host |

## Depends on, never imports

Within the shim the kernel uses `../wasi/` (descriptor tables, memory views, errno and times), `../fs/` (links
and the root of the site's files), `../wasi-p2/` (name resolution and socket release) and a few helpers of
`../` (`bind-scope.ts`, `limit-retry.ts`, `virtual-root.ts`, `port-releases.ts`, `warn-once.ts`); `guest/`
uses only `../wasi/`'s memory views and errno. The kernel reaches files and sockets only through the `orivon.*` calls its options hand it, and the files the
site serves; a test hands it fakes. `guest/` imports nothing of `kernel/` and nothing that needs a polyfill.
Neither imports `../child-process/`, `../worker/` (the Worker that starts a kernel imports this, never the
other way) or a `node:` module outside `tests/`.

## How it works

- **A thread is a Worker.** The program's memory is shared between its threads and the kernel. A call writes
  its number and arguments in the thread's channel, adds to a word there that the kernel waits on with
  `Atomics.waitAsync` (where there is none, it posts a message too), and blocks in `Atomics.wait`. The kernel reads the arguments, works, writes the program's memory, and stores the errno.
  It never blocks, so many calls are open at once.
- **A program with a memory of its own** (an ordinary `wasm32-wasip1` build a shell starts) is rewritten as it is
  compiled, so that it imports that memory, shared (`kernel/programs/own-memory.ts`). The older `wasi_unstable`
  snapshot is translated to preview 1 in the guest (`guest/local/unstable.ts`).
- **Memory another thread grew.** An engine tells a thread of a shared memory's new size only when it next gets to it,
  so for a moment its atomic and bulk instructions, and the length of `memory.buffer` in JavaScript, are out of date
  while plain loads and stores work. Every module is compiled with each such instruction turned into a call that brings
  the size up to date first (`memory-bounds.ts`), and `GuestMemory` does the same before it says a pointer is bad.
  `memory.size` is left as it is, so it can answer the size from before.
- **A folder's number** stays the folder's for paths when a program puts a file of its own there (`exec 3<file`), and
  closing that file puts the folder back (`kernel/descriptors.ts`).
- **Answered in the guest**: clocks, randomness, futexes. A function nobody answers fails with ENOSYS and one
  console line; one a module imports that is not WASIX's ends the program, naming it, only when called.
- **Contexts, closures, calls of unknown type** are the guest's too (`guest/local/contexts.ts`,
  `closures.ts`, `dynamic-call.ts`). A switch suspends the stack with `WebAssembly.Suspending`; each context
  but the first keeps its C stack in pages the guest grows, 1 MiB for the first 32 and 128 KiB after. A closure
  and the loading of a call's arguments are small modules the guest writes (`guest/trampoline.ts`), so no
  JavaScript frame stands between them and the program. A closure slot freed by a thread that did not reserve it
  goes back to the one that did, through the record of libraries. From a signal handler a switch answers ENOTSUP.
- **An ended program's memory** is given back by dropping an ordinary buffer of its size in the kernel and in each
  guest that ran it (`kernel/reclaim.ts`): shared memory a program grew brings on no collection of its own.
- **Libraries** (`dlopen`, and a program linked with shared libraries) are linked in each thread, over the shared
  memory and its own table (`guest/dynamic/`). The kernel finds and reads the files and keeps a record of what was
  placed where; every thread repeats it in order, so all agree. A change to a table waits until every other thread
  that runs has repeated it, which a thread that only computes does at its next call. Nothing is ever unloaded.
- **Waiting** in the kernel is one primitive, `call.wait`: a condition variable over `Waitable`s. A signal ends
  any wait with INTR, and the end of the process ends every wait.
- **Work that goes on after an `await`** must not reach a program that came after: a `Call` holds the memory and the
  descriptor table its program had (`exec` makes new ones, and a closed table releases what is added to it), and a
  call asks `live()` before it starts a process, replaces a program or moves a folder.
- **Output to the site** (`kernel/site-output.ts`) goes a piece of at most 64 KiB at a time: a write waits for the
  site to take it, a signal or the end of the process ends the wait, and a program's end is told even when the site
  never reads.
- **Ending** a thread is a wasm trap, never a JavaScript exception: a program's `catch_all` catches the latter.
  A thread that only computes is terminated; one that waits in a futex is woken until it has left.
- **Stacks** (the build without exceptions: `fork`, `vfork`, `setjmp`): asyncify's frames go in the free part of
  the thread's stack. `fork` copies the memory with the saved stack in it; a `jmp_buf` holds only the number of
  a snapshot the thread keeps while that number is anywhere in memory; a signal handler's frames are rebuilt by
  calling it again. A `vfork` child has no thread: its parent's answers for it until it execs or calls `_exit`.
- **Programs** are found through the same files a program sees (links, `/tmp`, `/dev/fd/N`). What the site serves in a
  folder of PATH also looks like a read-only file there to `stat`, `access`, `open` and a listing, which can only name
  the served programs already looked up.
- **A regular file** read on from where the last read ended is asked for 64 KiB at once, and its stat is kept
  (`kernel/vfs/fresh.ts`): both until the kernel writes the file, until anything from outside reaches the family (a
  message, a path looked up, a signal), or for 20 ms. Writes go to the store before the call answers.
- **Open files** of the site hold one of the browser's 64 handles each, so a family keeps at most 40
  (`kernel/vfs/handles.ts`): past that the one idle longest is given back and its file opened again by its path when
  next used. A file removed or replaced while open keeps its handle; one another writer replaced while its handle was
  given back answers ESTALE; an `open` with nothing left to give back answers ENFILE.
- **Links and the names of the top folder** are the ones `../fs/` keeps for the site's Node code: a symbolic link
  is followed by the kernel (`kernel/vfs/links.ts`), a hard link's names all lead to one file and one inode
  (`../fs/named-fs.ts`, `kernel/vfs/nodes.ts`), and every change to them goes through the store's one change at a time.
  Times a program sets are the kernel's own, and last as long as it does.
- **The working folder** follows a rename in the kernel, so `getcwd` and children see the new path. The C library
  keeps its own copy of the text for relative paths, which does not move.
- **Limits** are in `kernel/limits.ts`. A browser holds only so many shared memories at once, so a program
  that cannot be given one is refused with ENOMEM, and the family goes on.
- **Signals**: the C library keeps the handlers and masks; the kernel marks a signal pending, ends the wait with
  INTR and wakes a futex (`kernel/signals.ts`), and the guest runs the handler and decides what goes on
  (`guest/local/signals.ts`). A sleep (`thread_sleep`, a `poll_oneoff` of clocks alone) runs the handler and sleeps on,
  as under Wasmer; a wait that also watches a file answers INTR. The site sends a signal with `child.kill`. A thread
  takes a signal at its next call; where a signal whose default action ends a program is still untaken after 3 seconds
  (provisional, `kernel/limits.ts`: what real programs compute without a call would settle it), the program is ended by
  it, handler or not. A signal from the program's
  own interval timer does not end it this way.
- **The terminal** a site asks for (`spawn(..., { terminal })`) edits lines and echoes as a Unix one does
  (`kernel/terminal.ts`).
- **Run it in plain Node**: `node scripts/wasix-run.mjs program.wasm` (`ORIVON_WASIX_TRACE=1` prints each call).

## Measured

In headless Chromium 152 (Electron 44), as numbers to judge a design change against, not limits:

| What | Cost |
|---|---|
| A call to the kernel | 5 us with `Atomics.waitAsync`, 11 us by message |
| A context switch | 0.2 us |
| A first guest Worker; eight at once | 12 ms; 25 ms |
| A thread created and joined | 0.6 ms (Wasmer 7.6.0: 0.5 ms) |
| `posix_spawn` and `waitpid` | 1.5 ms (Wasmer: 1.5 to 1.8 ms) |
| `fork`, `_exit` and `waitpid` | 2 to 3 ms, 32 ms with 64 MiB of memory (Wasmer: 3 and 26 ms) |
| Ending a thread that only computes | up to 2 s, during which it still uses a core |
| Shared memories with a 4 GiB maximum in one process | at most 124, then NOMEM; dropped ones are given back |

## Limits

`kernel/limits.ts` bounds what one family of programs may make the kernel hold. They are **provisional**: what real
programs use, measured, would settle each. The ones a program can meet:

| Limit | Value | What would settle it |
|---|---|---|
| Processes, threads, descriptors | 64, 512, 1024 | Builds and servers that run the most at once; the 124 shared memories bound processes from above |
| Site file handles held | 40 of the browser's 64 | How many the page itself holds while a program runs |
| Bytes held by pipes and sockets together | 64 MiB | A pipeline or server that keeps more in flight |
| Arguments and environment; a program or library | 2 MiB; 512 MiB | Linux's ARG_MAX; the largest program a site ships |
| Signal grace before a program that only computes is ended | 3 s | What real programs compute without a call |

