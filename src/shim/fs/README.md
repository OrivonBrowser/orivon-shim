# `src/shim/fs/`: Node's `fs` over `orivon.fs`

**What lives here.** Callback `fs`, `fs.promises`, `FileHandle`, `Dir`, `glob` and the `fs` streams, all over
one shared async core (`core.ts`) so the two surfaces cannot drift. `handle.ts` rebuilds Node's
implicit file position (`cursor.ts` holds it), which `orivon.fs` deliberately lacks. `links.ts` keeps the symbolic links
`orivon.fs` has none of (`link-store.ts` reads and writes their entry files), and `paths.ts` follows them in the one step every path goes through.

**What it depends on.** [`../../contracts/`](../../contracts/), [`../errors.ts`](../errors.ts),
[`../encoding.ts`](../encoding.ts), [`../unimplemented.ts`](../unimplemented.ts),
[`../virtual-root.ts`](../virtual-root.ts) (`paths.ts`'s confinement), [`../uncaught.ts`](../uncaught.ts),
[`../../shim-electron/picked-paths.ts`](../../shim-electron/picked-paths.ts) (the table of stand-in paths:
`paths.ts`, `picked.ts`, `notices.ts`), [`picked-places.ts`](../../shim-electron/picked-places.ts) and
[`picked-sync.ts`](../../shim-electron/picked-sync.ts) (two picks of one place, and what the synchronous calls read), and
[`../worker/sync-channel.ts`](../worker/sync-channel.ts)'s `SYNCHRONOUS` symbol
(`sync-orivon.ts`, the one thing every `*Sync` export needs from `worker/` -- the reverse never
happens, `worker/` does not import `fs/`).

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README's "What it must never import".

## Design notes

**A failed call reads as Node's error, naming the app's own path.** The broker words every file failure
`the filesystem operation failed` on purpose, so the confined path never reaches a page, and passes the errno it
caught as `platformCode`. [`errors.ts`](errors.ts)'s `toFsError`, which `guarded` and `guardedSync` both map
through, puts Node's words back: where Node has a sentence for the errno, the error is Node's own for the call
(`ENOENT: no such file or directory, open 'data.json'`, `name` `Error`, with `errno`, `syscall`, `path` and, for
`rename` and `copyFile`, `dest`), and `orivonCode` keeps the broker's code. The path is the argument as the app
passed it (a string as written, a `Buffer`'s text, a `file:` URL's path), never the confined one. A code with no
sentence (`denied`, a `limit` with no errno) keeps the broker's words, is an `Error` with the broker's code as `code` and
`orivonCode`, and gains `syscall` and `path`. A call on a
descriptor names its syscall and no path, as Node does. Each call names the syscall Node names for it on a
missing path: `open` for `readFile` and `writeFile`, `scandir` for `readdir`, `lstat` for `rm` and `realpath`.
`realpath` quotes the path as passed, where Node quotes it resolved to an absolute one. Not yet: an error of a
picked path's handle keeps the broker's words.

**Picked paths: a path under `/orivon/picked` is answered by the pick's handle, never by `orivon.fs`.** `dialog` registers
what the person picked and returns a stand-in path (`shim-electron/picked-paths.ts`, ADR-0091); `picked.ts` is the one place that
turns an `fs` call on such a path into a call on the pick's `FileHandle` or `DirectoryHandle`. `core.ts` and `handle.ts` ask it first,
and a path outside the namespace takes the app-root route untouched. The table is read from `shim-electron/` because the dialog
that fills it lives there and that package may not import this one. A folder pick maps one to one onto `DirectoryHandle`
(its root is answered locally for `stat`, `readdir` and `mkdir -p`, refused for removal and rename). A file pick's stand-in
folder takes other files and renames as `picked-file.ts` says: they live in the page's memory, a rename onto the picked
name saves through the handle, and the person's file cannot be removed (`EACCES`). It holds no subfolders, and the
synchronous calls see the picked file alone. A rename between two picks, or between a pick and
the app's files, is `EXDEV`, but for two picked folders that are one place on the disk (a folder picked twice, or a
folder and one inside it): there it is a rename inside it. The browser gives no identity of a picked entry, so
`shim-electron/picked-places.ts` finds it out before a `rename`, or a `copyFile` or `cp` onto what is there: a file
with a name nobody can guess (`.orivon-probe-` and 32 hex digits, never listed to the app) is made in the folder to be
written, looked for through the other and removed. Once found, the two paths are one file: a copy onto itself answers
as Node's does and `stat` gives one `ino`. A pick that cannot be written, and a picked file, are not found out. A
synchronous call cannot wait for the look: where two files of one name and size leave it open, it is `EAGAIN` while the
look runs behind. Not yet: before any write between two picks, `stat` gives each path its own `ino`, so a library that
compares them first and then removes the destination (`fs-extra`'s `overwrite`) is not warned. An `fs.open` of a picked file shares the pick's one handle: closing it flushes (`sync`) when it was
opened to write and leaves the pick open, so the next call works; `'w'` empties the file first and `'wx'` is `EEXIST`. The flags hold for the
shared handle: an append goes in at the end as it is by then, one append at a time, and a descriptor opened only to read
refuses a write (`EBADF`), as one opened only to write refuses a read. `readFile` reads in
megabyte chunks and `writeFile` writes in them, over the handle's positional calls. The synchronous family has no wire to a
pick and needs none: `sync-target.ts` sends it to what the dialog read ahead (`shim-electron/picked-sync.ts`, whose limits that
package's README gives), through the same shape as the synchronous twin, so `core-sync.ts`, `copy-sync.ts` and the descriptor
calls of `handle.ts` work on a pick on the page and in a Worker alike. A write changes memory at once and is carried out behind;
`existsSync`, `stat` and `readdir` see it, and so does a later asynchronous call, which waits for it. A descriptor of `openSync`
on a pick carries out behind only the bytes it changed (an append at the file's end by then), so what another program wrote
to the rest of the file stays; the changes made before the write's turn comes share it, and they are bound to the file, so a
rename asked for afterwards finds them written. `rmdirSync` takes a folder only while the pick still finds it empty. The dialog reads contents ahead
for a program that names a call that reads, and every name and stat for one that names only a call that looks (`statSync`,
`existsSync`, `readdirSync`; `bundler/sync-agent.ts`). What is there and not held is
`EAGAIN` and is read behind; a file over the limit or a folder too large to list is `ENOSYS` naming the asynchronous call. `chmodSync`, `chownSync`, `linkSync`, `statfsSync`
and a sandbox preopen have no picked form and throw `ENOSYS` (`toConfinedPath`), and `symlinkSync` is `EPERM`. A write to a pick is
not announced to `fs.watch` (`notices.ts`). An id no pick answers (the page reloaded) is `ENOENT` and says to pick again, not another pick's file.

**In a Worker a picked path is the page's** ([`picked-elsewhere.ts`](picked-elsewhere.ts),
[`../worker/served-picks.ts`](../worker/served-picks.ts)). The dialog ran in the page, so a forked child's or a worker
thread's own table has no such id: the asynchronous calls, streams, open files and `fs.watch` cross to the page as the
Worker's other `orivon.*` calls do, through every Worker in between, and from a child the child host runs
([`../worker/picked-link.ts`](../worker/picked-link.ts)), where a watcher looks for itself. The `*Sync` forms there do not: they are `ENOENT`, as
`existsSync` answers false.

**The directories above the app's files are answered locally** ([`ancestors.ts`](ancestors.ts)). Provisional, AI recommendation: `/` and
`/orivon` (every parent of the virtual root) exist as read-only directories, because a program that makes a folder walks them
(`stat` each ancestor from `/`, `mkdir` the ones that are not directories) and a real process has them. `stat`, `lstat`, `access`,
`realpath` and `existsSync` say they are directories; `mkdir` is a no-op with `recursive` and `EEXIST` naming the path without it;
`readdir` lists exactly one entry, the next segment toward the root (`['orivon']`, then `['app']`), which keeps a real file, the
picked-path namespace and the temp folder out of the listing. Each of these is answered before `toConfinedPath` and never
reaches `orivon.fs`, so nothing outside the app's folder becomes readable or writable. Every other call on an ancestor, and every
absolute path beside the root (`/orivon/other`, `/etc`), still meets `toConfinedPath`'s `EACCES`; that includes `open` and
`readFile`, where Node would say `EISDIR` for a directory. The root's own answers stay in [`root.ts`](root.ts). `access` checks
existence for every mode, so `W_OK` on an ancestor succeeds where Node fails `EACCES`, as it does for the root. **Open:** whether
`readFile` of an ancestor should be `EISDIR`; nothing has asked.

**An asynchronous call the limiter refuses is asked again, in one line for the whole realm** (`../limit-retry.ts`'s
`retryLimitedInLine`, used by `paths.ts`'s `guarded`): the first ask is made at once, and a refused call then asks again
one at a time in the order the calls were refused, pausing 10 ms growing to 800 ms, thirteen retries, about five seconds.
Each calling on its own pauses would let the calls that have waited longest ask least often, while the ones just refused
take every call the budget admits, so a call could outlast its retries while the budget kept admitting others, and a
listing of thousands of entries would starve the app's own calls. A turn in the line ends when its ask is answered or
refused for good, or when the ask has run past 25 ms (the limiter refuses before anything runs, so one still running was
let in: a large read is one) and the line goes on to the next call. When a call has been refused through every pause
the limiter is stuck, and the calls refused before it ask once more and fail rather than each waiting out its own pauses.
A `limit` no wait ends (the storage quota, a full disk, a size no call may pass) is thrown at once.
What `guarded` runs must not call `guarded`: the inner call would wait in the line for the turn that waits for it, and
`guarded` throws when it is called as the outer one starts.

**Asynchronous calls queue in the shim, under half the broker's in-flight bound** (`../limit-retry.ts`'s `fsQueue`,
used by `guarded`). The broker holds an origin to `LIMITS.inFlightOperations` calls at once plus as many waiting
and refuses the rest, but Node never refuses a file call for being one too many: libuv queues it. So at most 128
calls of this realm are with the broker at once and the others wait here, in order, without limit. Half, so that
net calls and other realms of the origin keep room.

**A file that somebody else has open on Windows is asked for again** (`while-held.ts`), for up to a second: a database's (see
[`../sqlite/README.md`](../sqlite/README.md), Locks), the two of `fs.rename`, and what a WASIX program opens, makes or removes. Of the last two,
a file is waited for half a minute, since a scanner on a busy computer may have it for longer than a second; the console says how long it was. The
browser says `denied` for it with no errno, so it is told by the browser's words, which an error in Node's words is still known by (`asThrown`
in `errors.ts`); a site with no permission reads others.
The files the shim keeps for itself (a record, a mark of the root's index, the link store's own) are asked for again in the same way, for a second,
by calls that block and by others (`pastHeldRecord`): they are open for a moment in any realm of the site that reads them. After that second the
call fails with the refusal as it came. A program's own `unlink` and `rm` are not waited for, as Node's are not there.

**A synchronous call the broker's per-origin limiter refuses is asked again** (`sync-orivon.ts`'s
`guardedSync`): it backs off from 25 ms up to 200 ms for at most 40 attempts, then throws the error. The
limiter refuses before anything runs, so asking again cannot repeat an effect, and a synchronous caller
cannot wait and ask again itself -- a program that starts with a burst of file calls would otherwise fail
the first call past the bucket. `existsSync`'s own probe asks again the same way, so a refused stat is never read
as a missing file.

**A listing takes its kinds from the listing itself where the browser says them** ([`disk-entries.ts`](disk-entries.ts)).
`readdir(path, { kinds: true })` answers each entry's kind, so `readdir` with `withFileTypes`, `opendir`, `glob` and every
walk built on them cost one call a folder, the root included ('.'), on the app's own files and on a picked folder. Only what
a kind cannot tell is asked with a `stat`: an entry that is neither file nor folder, a name the link table holds (a link is
an empty file on the disk), and a file whose record says a local server made its socket entry there. The link store is
looked at once a listing, for a link another realm made. `rmdir` is one call too; over links the shim keeps, or on a site
with hard links, the folder is looked at and cleared first and then still removed with `rmdir`. Each member is asked of the browser once: a page
reads a missing one as `undefined`, a Worker's call fails `orivon has no method`, and a listing without the option answers
names, and the paragraph below is what happens then.
A listing that says kinds says no sizes: where the program names a synchronous call that needs the large-file helper and
it is not up, `readdir` looks with a `stat` at up to 32 of the files that no record and no write of the shim knows, before it
answers.

**Without them a listing's kinds wait for the origin's call budget** ([`entry-kinds.ts`](entry-kinds.ts)). `orivon.fs.readdir` answers
names, so `readdir` with `withFileTypes` (and `opendir`, `glob` and every walk built on them) makes one `stat` per entry,
and the broker's budget of control calls (a bucket of 200, refilled at 100 a second) is spent by a folder of a few hundred
entries. Only an entry that vanished since the listing (`ENOENT`) reads as neither a file nor a folder; a stat the limiter
refuses is asked again, and any other failure is thrown as Node's error for the stat, never turned into an entry of no kind.
At most 32 entries of one listing are stat-ed at a time, in order, each through `guarded`, so a refused stat joins the
line above with the app's other calls; it fails with the refusal (`code` `limit`) only when the limiter refuses it
through all of its pauses, about five seconds, and when one stat has failed the listing's others give their turns back
and the names not yet started are never asked. A listing of 6,000 entries therefore takes about a minute against a spent
budget and answers every kind, and listings running at once, or beside the app's own calls, share the budget in the order
the calls were refused. `readdirSync` with `withFileTypes` asks no kind when it lists: a `Dirent` asks on its first `isFile`, `isDirectory` or
`isSymbolicLink`, unless this realm already knows the path's kind (`kind-cache.ts`, which a removal or rename clears here and
in the other realms). A walk's synchronous calls (the listing, its stats, `globSync`'s) wait the budget out as every synchronous call does (`sync-orivon.ts`), a
page's main thread by spinning, and throw `limit` only after a minute of refusals.

**Every path-based `fs` `*Sync` export, including `realpathSync`, works on the page and in a Worker of a
cross-origin isolated app** ([`ADR-0016`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0016-synchronous-file-reads-are-permitted.md)'s
amendments), over a synchronous twin: the Worker's (`../worker/README.md`'s own note), or the page's, which the
preload serves over a blocking IPC call and which has no `open`. A call that holds a file handle (`openSync` and what
rides it, a non-`'w'` flag on `writeFileSync`, `appendFileSync`) works in a Worker only and refuses by name on the
page, as does every `*Sync` call in a Worker with no `SharedArrayBuffer`. `readFileSync`/`existsSync` work everywhere -- [`core-sync.ts`](core-sync.ts) is the
synchronous twin of [`core.ts`](core.ts)'s `do*()` functions, sharing confinement
([`paths.ts`](paths.ts)), root special-casing ([`root.ts`](root.ts)) and stats conversion
([`stats.ts`](stats.ts)) with them; only the "await or not" itself cannot be shared, so each
function is written twice, once per execution model. `realpathSync`/`realpath`/`fs.promises.realpath`
answer entirely locally, over a `stat` to confirm existence: `orivon.fs` never reports a symlink as
its own kind, and the shim's own links are already followed by `paths.ts`'s confinement step, so the real path
of anything this shim can stat is its confined path under the virtual root.
**One table of open files** ([`open-files.ts`](open-files.ts)). A descriptor means one open file, with one cursor, to the callback,
promise and `*Sync` calls. A file has a callback side (a `FileHandle`) and, where a blocking channel can hold one, a blocking side
(`SyncFileHandleWire`). Both are opened when the file is opened, never later by path, since a path can have been renamed or removed by
then: `fs.open` in a Worker with the twin opens the file twice (the second time without truncating), and `openSync` opens the
blocking side alone, which the callback calls then run as they are made and answer on the event loop. `blockingOpener` is the one
place that says what opens a blocking side. A `*Sync` call on a descriptor with no blocking side (a page, a picked file) is refused
by name; `fchmodSync` and `fchownSync` need only that the descriptor is open. A descriptor's blocking side that the browser refused
to open (a limit on open handles) keeps that error for the `*Sync` call that needs it.
`closeSync` closes a blocking side at once and the callback side behind every call already started on it (the handle's own `close`,
which waits for the claims below), which is how a write begun before the close is on disk when the handle goes. A close that fails
there cannot be thrown by a call that has returned, so it is the process's uncaught exception, as `fs.close` with no callback raises
it. Without a blocking side `closeSync` needs no synchronous channel, so it works on the page too.
**Calls at the cursor run in the order they were made** ([`cursor.ts`](cursor.ts)): a `write` claims its bytes when it is made and a
`read` waits for the calls before it, so unawaited calls on one descriptor land one after another. A file opened `a+` reads from its
start and writes at its end. **A descriptor stays with its file** ([`open-paths.ts`](open-paths.ts)): a `rename` made in this realm
moves the path its times and modes are kept under, and after an `unlink` or a `rename` over it they are kept for the descriptor alone.
A rename made by another realm is not followed.

**Descriptors 0, 1 and 2** ([`std-descriptors.ts`](std-descriptors.ts)) are `process.stdin`, `process.stdout` and `process.stderr`
on the same table, a character device each, on the page and in a Worker. A synchronous read of stdin that has nothing yet is
`EAGAIN`, a callback read waits, and `fsync` and `ftruncate` of the three are `EINVAL`.
Elsewhere -- the page, or a Worker with no `SharedArrayBuffer` -- every one of these calls throws
the same named refusal it always has ([`unsupported.ts`](unsupported.ts)).

**`fs.writev` is one `write` of the views joined** (`handle.ts`). The bytes of each view (a typed array or a `DataView` is its own
bytes, not its elements) are joined into one buffer and written by `NodeFileHandle#write`, the path `fs.write` takes, so a missing,
`null` or non-number `position` writes at the descriptor's cursor and moves it, and one positional write reaches the broker where Node
makes one `writev`. `FileHandle#writev` is that call resolving `{ bytesWritten, buffers }`, and `fs.writevSync` is the same bytes over
`writeSync`, so it works where `writeSync` works. Node's checks come first, in its words (a
descriptor that is a number, `buffers` an array of views, the callback named `cb`), and a descriptor that is not open is `EBADF`
naming `write`.

**`fs.readv` is one `read` split across the views** (`handle.ts`). The views' bytes are read as one `read` into a buffer as long as all of
them, through `NodeFileHandle#read`, so a `position` that is a safe integer reads there and leaves the cursor where it was, and anything else
(missing, `null`, a fraction, a string, a bigint, a number past the safe integers) reads at the cursor and moves it, as Node's does. The
bytes are then copied into the views in order, a short read filling the first ones and leaving the rest as they were, and the callback
hears `(error, bytesRead, buffers)` with the array it was given. An empty list is `EINVAL` naming `read` whatever the descriptor, and
checked before it, as Node does. `fs.readvSync` is the same over `readSync`, and `FileHandle#readv` is the same call resolving `{ bytesRead, buffers }`.

**`fs.glob`, `fs.globSync` and `fs.promises.glob` are one walk, driven twice** (`glob.ts`). Node's `lib/internal/fs/glob.js` is a
synchronous walk and an asynchronous walk that repeat each other. Here the walk is a generator that asks for a `stat`, a `readdir` or
reports a result, and a synchronous driver answers the asks with `lstatSync` and `readdirSync` while an asynchronous one answers
them with `lstat` and `readdir`, so the two cannot drift and `withFileTypes` entries are the shim's own `Dirent`. The patterns go
through `minimatch` with the options Node gives it (`nonegate`, `nocomment`, `optimizationLevel` 2, a POSIX platform, `nocaseMagicOnly`,
`windowsPathsNoEscape`), the walk's order, its cache of what was seen and its handling of `**/..` are Node's, and Node's own test table
(`tests/support/glob-cases.ts`) is run through all three calls. Where the walk differs: a folder it cannot list is skipped, as Node skips one,
and the root is listed as `readdir` lists it (below);
`globSync` walks a picked folder over what is held of it, as `glob` does over the pick; a pattern's results are the app's own
paths, never the confined ones.

**`fs.ReadStream` and `fs.WriteStream` are functions, not classes** (`streams.ts`). graceful-fs, and so fs-extra, takes `fs.ReadStream`,
makes `Object.create(ReadStream.prototype)` its own class, replaces `open()` and starts the base with `ReadStream.apply(this, arguments)`;
an ES `class` cannot be called that way, so each is a function that may be called with or without `new`, and an ES `class` may still
extend it. `FileReadStream` and `FileWriteStream` are the same objects, as in Node. The file is opened by `_construct` on the prototype,
which calls a replaced `open()` and waits for its `open` or `error` event. What a stream asks of a file is a table of calls, as in Node:
the `fs` option, or one over the descriptor or `FileHandle` itself. `tests/streams-fs-option.test.ts` holds each call, event and error of the
`fs` and `signal` options beside Node's.
`tests/streams-constructors.test.ts` runs the graceful-fs shape, an ES `class`, and the fields, events and
argument errors beside Node's.

**A `Dir` reads one listing per folder, and a recursive one walks as Node's does** (`dir.ts`). `orivon.fs` has no open directory, so `opendir`,
`fs.promises.opendir` and `opendirSync` list the folder through `doReaddir` and `doReaddirSync` with `withFileTypes` (the syscall they name is
`opendir`) and hand the `Dirent` objects out `bufferSize` entries at a time. A path that is missing, a file, the root, one above the root or
a pick therefore fails at open as `readdir` fails it, and the synchronous form works where `readdirSync` does. A change made to a folder after
it was listed is not seen. With `recursive`, a folder met while reading is listed when its entry is read, and its batches are taken in turn
with those of the folders opened before it, behind the entries already read: Node's order, which is not depth first and depends on
`bufferSize`, and `tests/dir-recursive.test.ts` compares it entry by entry beside Node's `opendir`. A folder that cannot be listed fails that
read and its entry is lost, as in Node. `encoding` is the one the names are read in (`buffer` gives a `Buffer`). A `bufferSize` that is not an
integer from 1 up to 2^32 - 1 is refused with Node's error, thrown by `opendirSync`; Node's `fs.promises.opendir` raises it as an uncaught
exception and its promise never settles, and here the promise rejects. A read or close after a close is `ERR_DIR_CLOSED`: the promise forms reject, the synchronous forms throw, and the
callback form of `read` throws where the callback form of `close` calls back, as Node's do. The async iterator closes the `Dir` when the loop
ends or breaks, so closing it inside the loop makes that close fail, as in Node. The listing is in memory, so a read takes its entry when it
is called, as Node's does from the entries it holds, and `readSync` and `closeSync` answer at once; the one asynchronous step is the listing
of a folder a recursive read met, and until it ends they throw `ERR_DIR_CONCURRENT_OPERATION` while reads and closes asked meanwhile wait
their turn. Once `close()` has been asked, a read made after it is rejected `ERR_DIR_CLOSED` (Node's queued read throws it from its queue
and the promise never settles). Node also refuses the synchronous calls while its handle fetches a batch from the folder, which this does not.

**A `FileHandle` is kept open by the calls and streams that use it** (`handle.ts`, `web-stream.ts`). As in Node, each call on a
handle holds a claim on it, and so does a stream made over it; `close()` gives up the handle's own claim and the file closes when the last one
goes, so a write begun before the close is on disk when it resolves. `fd` is `-1` from then on, and any later call fails `EBADF` with the name of
the call (`Error('file closed')`, as Node words it). `close` is an own property of the handle, as Node's is, so it works taken off the handle,
and a second `close` resolves. `createReadStream` and `createWriteStream` make the page's `ReadStream` and `WriteStream` over the handle
(`fd` is the handle, `autoClose` as the option says), `readableWebStream` is a byte `ReadableStream` that reads the handle's position in
16 KiB chunks, and `readLines` is `new Interface({ input: this.createReadStream(options), crlfDelay: Infinity })` of the class Node's internal readline module
names `Interface`, as Node's is: the readline module's own interface over the handle's read stream, with its prompt and events and no
`question`, which splits at `\n`, `\r\n` and a lone `\r` and ends the last line without a newline. `readv` is `fs.readv`'s one read split across the views; `chown` and `chmod`
check their arguments and set nothing, `utimes` keeps the times as `futimes` does, `datasync` is `sync`, and `getAsyncId` is a count of
handles, since there are no async hooks behind it. `tests/handle-members.test.ts`, `handle-closed.test.ts`, `handle-web-stream.test.ts`,
`handle-streams.test.ts` and `handle-read-lines.test.ts` run each member beside Node's.

**Without the `fs` option, `fs.createReadStream`/`fs.createWriteStream` run over the local cursor, not the handle's
`readable()`/`writable()`.** Provisional, AI recommendation: the page's streams are positional
reads and writes underneath too, and the cursor also works on an Orivon build whose handle has no
streams; `@seald-io/nedb` calls both on every load and compaction (`streams.ts`). The cost is one
64 KiB round trip per chunk. **Open:** whether this is permanent; once a port carries a file's
bytes to the page, `streams.ts` can move onto the handle's streams with no app-facing change.

**Symbolic links are kept by the shim, one entry file each, and followed where a path is confined** (`links.ts`, `link-store.ts`, `paths.ts`; provisional). The same folder is the store of set times and modes and of hard links (next sections). `orivon.fs`
has no `symlink`, `readlink` or link-aware `lstat`, and a library that makes a link and reads it back (a drive or sync library) needs
all three. Real links through new `orivon.fs` members would settle it, and are a change to `src/contracts/`; until then nothing
there changes, only the shim's `fs` sees a link, and a WASI program and the disk see an empty file.

- *A link is two things:* a zero-length regular file at its path, and an entry file of its own in the folder `.orivon-shim-links/` at the
  app's root, `{"version":1,"path":"<path from the root>","target":"<target as written>"}`. The entry's name is the 16 lowercase hex digits of
  the FNV-1a 64-bit hash of the path's UTF-8 bytes (`link-entry-name.ts`): safe on Windows and on a disk that ignores case, and as short as
  it is for a path of any depth. Where another path already holds a name, the next free `<name>-1`, `<name>-2`, ... is used, and the
  file's `path` says whose it is. The empty file keeps the parent's listing, a `rename` and a removal working through `orivon.fs`
  untouched. A path is a link while both exist: `lstat`, `readlink` and a listing check the file, and an entry whose file is missing or no
  longer empty is dropped (its file removed) with the next change. A listing of the root leaves the shim's own folders out
  (`shim-folders.ts`), and no path of the program's reaches into one, lexically or through a link: it is `ENOENT`, as for a WASI
  program.
- *Each realm* (the page, a Worker) lists the folder once, at its first path call, reads each entry and keeps the links in memory; a missing
  folder is no links and costs that one call, and a call on the root alone, or on a path outside the app's files, asks nothing. A realm
  with no link resolves a path with no broker call of its own. The links are changed one change at a time, and a realm learns of a link
  another made by asking (The link store, below): on the channel `fs.watch` uses (`notices.ts`) it hears that it is behind, and a `stat`,
  `lstat` or listing with file types that meets an empty file it holds no entry for, a read that finds no bytes and an `ENOTDIR` ask before
  they are answered, once for each such path until the links change. A file in the folder that is not named as an entry is never read.
  The synchronous family lists and reads over the synchronous twin. Without a twin the folder cannot be listed, so a realm follows the
  links an asynchronous call has loaded, and `readFileSync` and `existsSync`, the two calls that work without a twin, otherwise read the
  empty file.
- *Following* is one step in `confine` and `confineSync` (and `toLinkedConfinedPath`, for `readFileSync`), before the path is confined, never
  call by call. Each link in the path is replaced by its target from the links in memory, left to right: a relative target resolves
  against the link's folder, an absolute one is a guest path, a `..` is the folder the path has reached (after a link, its target's
  parent), and a path through more than 40 links is `ELOOP`. The result is then confined as any path is, so a link whose target leaves the
  app's files, or leads to a picked path (which only the pick's own handle answers), fails as such a path fails and nothing outside
  becomes reachable. Every call that takes a path follows every component, the last included, except `lstat`, `readlink`, `symlink`, `unlink`,
  `rm`, `rmdir` and `rename`, which leave the last alone: `unlink` and `rm` remove the link and never its target, and `rename` moves it.
- *The calls.* `symlink(target, path)` stores the target as written (a Buffer or URL as its text), is `EEXIST` when the path exists
  (a link included) and `ENOENT` when its folder does not, and is `EPERM` under `/orivon/picked`, since a pick holds no entry files; `type` changes
  nothing. `readlink`
  answers the target in the encoding asked, `EINVAL` for a path that is not a link and `ENOENT` for a missing one, in Node's shape. `lstat` of a link has
  `isSymbolicLink()`, the byte length of the target as `size` and mode `0o120777`; `Dirent`s say the same. `rm -r` and `rmdir -r` drop the entries
  under the folder, and `rename` moves a link's entry, those under a folder with it, and drops any at the destination. `copyFile` reads its
  source through the following calls, so a link copies as its target's content, and `cp` copies a link as a link (see Copying). `link`, `linkSync` and `fs.promises.link` make hard links (below).
- *Limits.* The entries are read and written by this shim only: a link made by a program outside it (the broker's own, which it follows inside the root
  and denies outside it) is not one here. `mkdir` of a dangling link makes its target where Node says `EEXIST`, and `open` with `wx` on a link
  follows it where Node says `EEXIST`.

**`readlink` of a path that is not a link answers as Node does** (`core.ts`'s `doReadlink`, `core-sync.ts`'s `doReadlinkSync`): a path that exists is
`EINVAL` and one that does not is `ENOENT`, both in Node's shape (`code`, `errno`, `syscall` `readlink`, `path` as written); a path beside the
files is the `EACCES` every call gives. Existence is the `stat` of the path's own file, and the directories above the root, the root and a
pick answer as for `access`, so the callback, promise and synchronous forms cannot drift. The async forms never throw: a
caller's `readlink(path).catch(() => null)` is how a write helper learns that a new file is not a link. On a pick the synchronous form answers from what is held: `EINVAL` for what is there, `ENOENT` for what is not.

**`FileHandle#readFile` reads over `read`, and `appendFile` is `writeFile`** (`handle.ts`). `readFile` is the handle's own positional
`read` in megabyte pieces from the local cursor until a read returns nothing, so it starts where the handle is, moves the position,
and works for an app file and a picked one alike, with no second read path. A short answer from the broker is not the end of the
file. The options are checked before the first read, as Node's are, so a bad encoding moves nothing, and an aborted `signal` fails the
call `AbortError` before the first read and after each one. `appendFile` is Node's alias of `writeFile`: the handle's flags already say
where a write lands. Both take a string, a view or an iterable of either (an async one too), checked as Node checks them, the strings in
`encoding`, and look at a `signal` after each piece of 512 KiB, or in one write when there is none.

**`FileHandle#read` and `#write` read their arguments by what each is** (`handle-arguments.ts`, over the checks of `io-arguments.ts`).
`read()`, `read(options)`, `read(buffer[, offset[, length[, position]]])` and `read(buffer, options)`, and `write(buffer[, offset[,
length[, position]]])`, `write(buffer, options)` and `write(string[, position[, encoding]])` take the forms Node 24's handle takes, which
differ from `fs.read` and `fs.write` in places: a handle goes by what an argument is where those go by how many were given, a string
written with an encoding it does not know is written as UTF-8, and a view of no bytes is answered 0 before anything else is looked at.
A view is its bytes, so a `Uint16Array` or a `DataView` counts in bytes. The answer has no prototype, as Node's has.

**`fs.access`'s mode.** `R_OK`, `W_OK` and `X_OK` are answered from the owner bits of the mode the shim keeps
([`modes.ts`](modes.ts)), as Node answers a normal user that owns the file, so a program that looks for an executable
finds only one. Nothing enforces the mode the shim answers: a read of a file `access` refuses still succeeds. A pick keeps no mode.

**The app's root is answered locally.** Provisional, AI recommendation: the broker refuses the root
itself (`deny('is-root')`) by design, yet dependencies ask for it (`nedb` creates and fsyncs `'.'`),
so [`root.ts`](root.ts) answers every call on it with Node's errors, checked against real Node on
Linux. `readdir` of the root is the disk's listing or, in an older browser, an index, below. A directory fsync of the
root is a no-op: a rename is only as durable as the broker's own `rename()` makes it.

**`fs.Stats` carries Node's whole field set**, because libraries read it whole (`etag` checks
for `ctime` and `ino`, and `express.static` throws without them). `orivon.fs` reports size, kind
and mtime, so every other field is a fixed answer: `ino` is a 53-bit FNV-style hash of the
confined path (stable for one path, different across paths); `dev` 1, `nlink` 1, `uid` and `gid`
0, `rdev` 0; `mode` is what the store keeps, else what the disk says, else `0o644` for a file and `0o755` for a folder, and the owner and group are 1000; `blksize` 4096 and
`blocks` counts 512-byte units of whole 4096-byte blocks; `atime`, `ctime` and `birthtime`
follow `mtime` unless `utimes` set them (below). The `is*` device predicates are false.

**`Stats`, `BigIntStats` and `Dirent` are built as Node 24 builds them** ([`stats.ts`](stats.ts)). `fs.Stats` is a function over
Node's own prototype chain, so `new fs.Stats(...)`, `fs.Stats.call(this, ...)` and `class extends fs.Stats` work, every `stat`, `lstat`
and `fstat` answers an `instanceof fs.Stats`, and the four dates are the lazy accessors Node has: made from the millisecond field
on first read, rounded, and then an own value that does not enumerate. A `new fs.Stats` warns once (DEP0180), as Node's does; the
shim's own answers never do. `{ bigint: true }` gives Node's `BigIntStats` (not an `instanceof fs.Stats`, as in Node), from every
form of `stat`, `lstat` and `fstat` and from `FileHandle#stat`; its nanoseconds come from the float `mtimeMs`, so they carry the
millisecond figure and not more. `fs.Dirent` has `name`, `parentPath` and the type under a symbol, and no `path`, which Node 24
removed. `fs._toUnixTimestamp` ([`timestamp.ts`](timestamp.ts)) is Node's conversion of a time given to `utimes`.

**One store holds what `orivon.fs` does not keep** (`link-store.ts`, `records.ts`; provisional). Beside the link entries, the folder
`.orivon-shim-links/` holds a record file per path that has a set time or mode, `m` and the hex of the path's hash, and the hidden data
files of hard links, `h` and an id. The listing made at a realm's first path call names the records there are, so a path with none costs
no call and a site that never uses `chmod` or `utimes` pays nothing; a record is read at the first `stat` of its path. A change is written
after it is made in memory and told to the site's other realms (`notices.ts`), whether or not anyone watches. A WASIX
program's kernel holds its writes back for a moment (`holdingWrites`): one that goes again in that time costs no call.

**The disk and the store share the times and modes** ([`times.ts`](times.ts), [`modes.ts`](modes.ts),
[`disk-entries.ts`](disk-entries.ts)). A browser with `utimes` and `chmod` is given what the disk can hold: the
modification and access dates, and permission bits that leave the owner able to read and write (and search a folder). The
record keeps the rest (owner bits the browser refuses, set-id and sticky bits, the access date, which the disk does not
report, a date it refuses, the birth and change times, everything of a link) and, when it is read, a field in the record
wins over the disk's, so a record written by an older browser means what it meant. A record that only repeats the disk is
removed. Windows answers no permission bits of its own, so its disk mode is not read and every other mode is kept.
`FileHandle#utimes` and `futimes` follow, except a `futimesSync` on the page, whose open file answers its `stat` from
memory and so keeps the date in the record. A record holds the `atime`, the `mtime` and the size and `mtimeMs` the disk
reported once it was written: the first stat that meets another size or `mtimeMs` forgets the times, so a later write
gives back the disk's, as in Node. `rename` moves the records, those inside a folder too, and `rm`, `unlink` and `rmdir`
drop them. Without `utimes` a time within 2 s of now still moves a folder's time on the disk ([`touch.ts`](touch.ts)), so a
lock folder refreshed with `utimes` is seen to move by another program. That makes a file in the folder for a moment; `rmdir` of a folder holding nothing but such files removes them with it. A time is cut to whole microseconds as libuv cuts
it; `NaN` leaves it as it is; a magnitude from 2^63 seconds is `EINVAL`. A picked path and the folders above the app's files keep their times in this realm only.
A record file another realm has not yet been told of (a thread blocked in a synchronous call) is read the next time the store is read.

**A file made with a `mode` keeps it in the store** ([`modes.ts`](modes.ts), [`permissions.ts`](permissions.ts)). A file
with no record and no disk mode reads `0o644`, a folder `0o755`, owned by 1000, and only another creation mode is kept, less
the `umask`; nothing enforces a mode.
A `birthtime` is kept from the first record of a path, and a file with none reads its `mtime` as its birth, since keeping it for every
new file would cost a call for each. `copyFile` gives the copy the source's mode.

**Hard links are two names for one hidden file** ([`hard-links.ts`](hard-links.ts), [`link-changes.ts`](link-changes.ts)). An entry with
`hard` is one name: an empty file whose entry leads to `h<id>` (or, with `soft`, to a symbolic link's own target). `lstat` answers the data
file's `stat`, with the number of names as `nlink` and one `ino`; `readlink` is `EINVAL`; `unlink` drops one name; `rename` moves a name, and
onto its own other name does nothing. A removal that leaves one name renames `h<id>` back over it and drops its entry, so the usual atomic
publish (`link`, then `unlink` of the temporary name) ends in an ordinary file. The bytes stay hidden, not under the first name, while there
are two: a realm that has not yet heard of the link would destroy them by removing or replacing that name. Until one name is left, a reader
that does not come through this package's `fs` or its WASI host (a child on an older browser, the disk) sees each name empty.

**The link store: one change at a time, by whoever holds its token** ([`link-lock.ts`](link-lock.ts), [`link-changes.ts`](link-changes.ts),
[`links.ts`](links.ts), [`names.ts`](names.ts); provisional). `orivon.fs` has no lock, no exchange of two files and no second name for one, and
a change to a file's names is several of its calls; its `rename` is atomic and has one winner. Everything below rests on that.
Windows can grant two renames of one file made at the same moment, the later one taking it from the name the first gave it, so a
realm holds the token once it has read it under its own name, and one that finds nothing there waits again.

- *The token* is one file, `.orivon-shim-links/lock/free`. Taking it is a rename to `held-<holder>-<n>`, giving it back is a rename back. A
  `link`, a `symlink`, and a removal or rename of a name of one run while it is held, from the first look to the last call, so of any number of
  claims to one new name one is made and the others look afterwards and answer `EEXIST`. Where a realm has a synchronous channel the change is
  one uninterrupted stretch of its thread. A Worker has its page make the change (`STORE_CHANGE`), so a page's blocking call never waits for a
  thread whose calls need that page.
- *A dead holder is taken over.* A holder gives the token its next name at least once a second while it works; one whose name eight looks over 3 s
  find unchanged is dead, and one waiter's rename of that name wins. Before each call the holder checks that it proved itself within the last
  second, and a Worker's call carries that time to the page that makes it (`CALL_BY`), so a tab that was suspended does not finish a change
  that was taken from it. A call waits for as long as the token goes from holder to holder,
  however busy the computer; one that is nobody's for 30 s fails it `EBUSY`.
- *A program's changes come one after the other*, so the realm that makes them for its kernel goes on holding the token for 50 ms after each
  (`linger`), at most half a second in all, and gives it back at once to a realm that says it waits (the `wanted` notice) or when its page
  goes. The next change is then made without taking it, and the realm's own looks at the state cost no call.
- *A link a program makes is written out only once it is to stay.* Most are made of a file that has one name, and the first name goes a moment
  later (git gives every object its name so). The token's content says that the link is made, for whoever looks, and the new name is taken by its
  empty file: another realm meets that or a missing token, and waits for the token. If the first name is removed next, the file is renamed, and what the
  token says of it follows without anybody waiting; anything else done with the store, or giving the token back, first writes both entries and moves the
  bytes to the hidden file. A holder that dies in between leaves what it had answered: the next one makes the link whole from the token's content. Two
  files that stand in for the entries (`t<id>`) keep room for them on the disk, so a full disk refuses the `link` itself. An empty file, and a site's first hard link, are written out at once.
  The first name holds the bytes until then, so nothing in the file tells another realm of the link: a program that is given a lock (`fcntl`, `flock`) asks the store before its next path.
- *What Windows refuses for a file somebody else has open* is waited for without the token: the first step of a removal or a rename on the app's own file
  is made once (`atOnce`), and who asked for the change makes it again (`rename-over-open.ts`, `../wasix/kernel/vfs/past-held.ts`), so others change the
  store in between and a realm that ends then leaves nothing half done. The steps after it, and the store's own files, are asked for again with the
  token in hand and proven, for a second at most. *Not covered:* where one of those stays refused for longer, the change answers an error though its first step is
  made, and the next holder finishes the rest.
- *The token's content is the store's state*: a number that goes up with every change, the last 64 changes, whether the site ever made a hard
  link, and what the holder is about to do, written before it does it. At every step the bytes are under a name or in the hidden file, and the
  next holder finishes or undoes what is half done from what the files are: an entry whose file is missing or holds bytes is dropped, a hidden
  file with one name goes back under it, and only the source of a `link` that was being made is made again.
- *A realm asks before it trusts its memory.* The state is one read; the same number says that what it holds is true, a missing token that a change
  is being made, which the realm waits for. A path that leads to a hidden file asks before the call. Any other call goes first and asks after,
  only when it listed a folder, or found nothing or no bytes: then a file that went elsewhere is found. A removal, a rename and a whole-file
  write ask by taking the token, so no link of a file is made while it is written (`writeFile` is four calls there, where it is one on a
  site with no hard link). An open file is one file whatever its names do, so appends, patches, `truncate` and `copyFile` go through one.
- *A site that never made a hard link pays nothing for this*: its calls are the ones it always made, and only a change to a symbolic link takes the
  token. What a realm of it wrote, removed or renamed by path is remembered in memory, and put right when another realm says that it had made
  the site's first hard link of that path before. A Worker in synchronous code hears no such notice, so each answer from its page says whether
  names share bytes (`STORE_SHARED`; the page has it from its own `fs`, from the Worker that made the link, or from the other tab's notice, which goes
  out before a byte moves), and it looks again at what that very call met. From then on every realm asks. *Not covered:* a page that is
  itself in synchronous code while another tab makes the first one can meet a name of it as an empty file until that code ends.
- *A WASI program and an addon* reach the files through [`named-fs.ts`](named-fs.ts): the same removals, renames and checks, so a name leads them to
  its bytes. A symbolic link stays an empty file to them, since following one could lead out of the folder the program was given.
- *Not covered:* a `writeFile` of more than 8 MiB is not made under the token, which it could outlast: it asks after, and moves its bytes to the
  file a name made meanwhile leads to, but a third realm's change between the two leaves the other name the bytes from before. A program
  that reaches the files another way writes past the names, and a removal or rename it makes is found at the next
  change. The page's synchronous channel has no exclusive create, so there a name is looked at and then written.

**Ownership, hard links, truncation, durability, `exists`, `statfs` and disposable folders.** Each call
checks its arguments in Node's order and words ([`argument-checks.ts`](argument-checks.ts)), so an argument error equals the
one Node 24 throws.

- *`chown`, `lchown`, `fchown`, their `*Sync` forms and `fs.promises.chown` and `lchown`* ([`ownership.ts`](ownership.ts)): the
  path or descriptor must exist and nothing is set, since the app's files belong to the one user the app
  runs as. `uid` and `gid` are integers from -1 up to 2^32 - 1. `lchownSync` and `chownSync` check with `existsSync`, so they work
  on a page; `fchown` and `fchownSync` look the descriptor up in the table, so they take any open one.
- *`link`, `linkSync` and `fs.promises.link`* ([`hard-links.ts`](hard-links.ts)): Node's checks in Node's order (the source exists, the
  destination is free and its folder exists, a folder is `EPERM`), made while the store's token is held; a picked path is `EXDEV`.
- *`truncate`, `truncateSync`, `ftruncateSync` and `fs.promises.truncate`* ([`truncate.ts`](truncate.ts)): `truncate` opens the file for
  writing, truncates the handle and closes it. `truncateSync` in a Worker does the same over the twin's handle; on a page, which has no
  `open`, it reads the file and writes it again, and a file or a length over the 2 MiB a page's synchronous call may carry fails
  with the error every call over the synchronous channel's cap gets. `ftruncateSync`, `fsyncSync`, `fdatasyncSync` ([`durability.ts`](durability.ts)) work on a descriptor with a
  blocking side, so only in a Worker (and `fsyncSync` of 0, 1 or 2 is `EINVAL`); `fdatasync` asks the async handle to sync.
- *`exists`* ([`exists.ts`](exists.ts)) is Node's deprecated callback form over `access`: the callback gets one argument, the answer,
  and an argument that is no path answers `false`. It carries `util.promisify.custom`, so `promisify(fs.exists)` resolves the answer.
- *`statfs`, `statfsSync` and `fs.promises.statfs`* ([`statfs.ts`](statfs.ts)) answer fixed figures for any path that exists: a block size
  of 4096 and 2^30 blocks, free, available, files and free files, type 0. `bigint: true` answers `bigint`s. They are not the
  disk's figures, which `orivon.fs` does not report.
- *`mkdtempDisposableSync` and `fs.promises.mkdtempDisposable`* ([`disposable.ts`](disposable.ts)) make the folder as `mkdtemp` does and answer
  `{ path, remove, [Symbol.dispose] }` (`[Symbol.asyncDispose]` for the promise form), where `remove` deletes the folder and what is in it.

**`fs.watch` hears only the writes made through this shim** ([`watch.ts`](watch.ts),
[`notices.ts`](notices.ts)). `orivon.fs` has no change feed, so every mutating call here
(`core.ts`, `core-sync.ts`, `handle.ts`, and the streams over it) announces the confined path
it changed: directly to the watchers of its own context, and on a channel of the app
([`../origin-channel.ts`](../origin-channel.ts)) to every other, a forked child's or its page's too (a channel never crosses
an origin). A watcher filters by
path: a watched file sees its own name; a watched directory sees its direct children by name, or
every descendant by relative path with `recursive`. Created, removed, renamed and made things are
`'rename'`; a content write is `'change'`. A file with several names (`link`) is watched under the name given: a write
through any of them is told to the watchers of each, under its own name, and to a folder's watcher under the name written
(every name of it, where a descriptor's name has since moved), as inotify tells Node. **What it does not see:** a write made outside the
shim, a write by another app, and a change made before the watcher existed. `fs.watch` on a
missing path throws `ENOENT`, checked with `existsSync`'s semantics (a path the app may not open
reads as missing).

A write that creates its file reads `'rename'` then `'change'`, as inotify's create and modify do;
telling it from a rewrite costs a `stat`, which a writer pays only while some context is known to
be watching. Contexts learn that from a count each posts on the same channel and repeats every ten
seconds while it holds a watcher; a count not repeated for thirty seconds lapses, so a context that died
without saying so is forgotten. A context's first announcement, made before it has heard from the
others, reads `'change'` alone; a forked child, which starts knowing what its page has open, asks from its first. Once a context has had one beat's time to hear from every watcher and
none is known, it stops posting its notices; a watcher that subscribes later announces itself and the
posting resumes. A persistent
watcher (the default) keeps a forked child alive until `close()` or `unref()`, as it keeps a Node
process; `persistent: false` does not. `fs.promises.watch` is an async iterator over the same
events, and `signal` closes either form. A picked folder is watched otherwise (below). `watchFile` and `unwatchFile` poll, so they
see writes from outside the shim too. Provisional: whether `orivon.fs` should carry a real change feed,
which would settle the outside-the-shim gap for `fs.watch`.

**Copying and temp folders: every copy is made of the stat, read, write, unlink and mkdir calls the app could make itself, so a copy reaches nothing those calls could not.**
Neither `orivon.fs` nor a pick has a copy or a temp-folder primitive, and a new one would be a `src/contracts/` change for a
convenience. Each call goes through `core.ts` (or `core-sync.ts`), so a stand-in path is answered by its pick and any other path
is confined to the app's files, and a copy may cross between the two. The files: [`copy.ts`](copy.ts) (`copyFile`, `mkdtemp`),
[`copy-sync.ts`](copy-sync.ts) (`copyFileSync`), [`cp.ts`](cp.ts) and [`cp-sync.ts`](cp-sync.ts) (`cp`, `cpSync`),
[`cp-options.ts`](cp-options.ts) and [`copy-arguments.ts`](copy-arguments.ts) (what both take and how they fail).

- *`copyFile` and `copyFileSync` stream.* The source and the destination are opened as handles and the bytes go across in
  chunks of `READ_CHUNK` (1 MiB), so a file is never held whole and one larger than memory copies. The steps and the order
  are libuv's: the source is stat-ed (`ENOENT`), the destination is looked at (`EEXIST` under `COPYFILE_EXCL`, `EISDIR` for a
  folder, nothing done when both are the same file), the destination is opened (made, or emptied), and only then is a source
  that is a folder (`EISDIR`) or `COPYFILE_FICLONE_FORCE` (`ENOTSUP`: nothing here can clone, as on a volume with no reflinks)
  refused, which removes the destination the call opened, the one that was there before included, as libuv does. `COPYFILE_FICLONE`
  copies. An error is worded as the `copyfile` call words it, naming both paths. `mode` is read as Node's binding reads it (a
  number is cut to a whole number, then must be 0 to 7). A copy from a folder above the app's files is `EISDIR` before the
  destination is looked at. Not atomic, as in Node. In a Worker the twin has `open`, so `copyFileSync` streams too; on the page it
  has none, so the file is read whole and written whole, and one over 2 MiB is refused there, as every synchronous call is.
- *`cp` is Node's own algorithm* over those calls: the options are checked in Node's order and words (`cp-options.ts`), then each
  path is checked as `checkPaths` checks it (the same file, a folder over a file or a file over a folder, a folder into its own
  subfolder), `filter` is asked for every entry, and a refused copy raises Node's `SystemError` (`ERR_FS_CP_*`, with `info`).
  With `force` (the default) a file that is there is unlinked first, so a link there is replaced and never written through;
  `errorOnExist` and `force: false` leave it. `dereference` follows links and copies what they lead to, and otherwise a link is
  copied as a link the shim keeps, its target resolved against the folder of the link it was read from (kept as written under
  `verbatimSymlinks`). `preserveTimestamps` gives each copied file the source's `atime` and `mtime` through the times table
  (`times.ts`, with the limits its section lists), and a folder none. `cpSync` is the same walk over the synchronous calls.
- *What differs.* The access date a copy keeps is the store's. A copy of a file takes the source's mode; the shim keeps
  none). Entries are copied in the order `readdir` lists a folder, so a copy that fails part way may stop with other files done
  than Node's. `cpSync` of a picked path works on what is held of the pick, and on the page a file over 2 MiB
  is refused. Node 24.11.1's own `cpSync` has two answers the shim does not copy: with `dereference` it refuses a link to a file
  and copies the links of a folder as links, and under `force: false` it sets the times of a file it kept.
  [`tests/copy-against-node.test.ts`](tests/copy-against-node.test.ts) runs the same scenarios (about 250) by Node's `fs` and by the
  shim over a real folder and holds them to one answer; the five that differ are named in it.

`mkdtemp` is a `mkdir` without `recursive`, the one exclusive-create the broker has: a name already taken fails `EEXIST` and a
fresh one is drawn. Its suffix is six letters and digits drawn evenly, as Node's is and as `mkdtempSync`'s (`core-sync.ts`), and an
error of the callback and promise forms names the folder it tried where the synchronous form names the template, as Node's do.

**Arguments: `arguments.ts` and `io-arguments.ts` hold Node's checks, so no call reads them its own way.** A call that takes options, a
mode, a descriptor or a buffer checks them before it asks for anything, in Node's order and words (`ERR_INVALID_ARG_TYPE`,
`ERR_INVALID_ARG_VALUE`, `ERR_OUT_OF_RANGE`, an `AbortError` for an aborted signal). `io-arguments.ts` reads the forms of `read`, `readSync`,
`write` and `writeSync` as Node does, by how many arguments were given (an options object in place of `offset`, `length` and
`position`, the buffer left out, a string to write, a bigint position), so the callback and the synchronous calls cannot read them
differently. A `mode` is checked as Node checks it and kept by the store (above). `encoding: 'buffer'` is accepted as an option and then
refused as an unknown encoding, which is what Node 24 does. `mkdir` with `recursive` answers the first folder it made, found by
asking which of the path's own spellings, cut at each separator, is missing: one `stat` per level before the folder is made, which
`orivon.fs.mkdir` has no way to report itself. `rm` and `rmdir` look at the path first, as Node does, so a missing path and a folder
without `recursive` fail with Node's errors. `flags.ts` takes the `O_*` bits it can honour (`O_SYNC` and `O_DSYNC` sync after every write,
`O_DIRECTORY` wants a folder, four more change nothing here), answers `O_DIRECT` with `EINVAL` from the open, as a file system without direct I/O does, and
refuses the others by name.

**A watcher in a picked folder hears the browser** ([`watch-heard.ts`](watch-heard.ts), over `DirectoryHandle.watch`), since
other programs write there and no notice of the shim carries it. A change names a path to look at again, never what happened:
a name that came, went or moved is `rename`; new content is `change`, or `rename` where a look finds the path gone. A new
file therefore says `rename` alone, where Node on Linux adds a `change`. The app's own writes are heard from the browser
alone, so once. When the browser lost track of a part, every name below it is listed (at most 200 listings) and told as
`rename`. A watched file is its folder watched, filtered to its name. The watched folder going away says `rename` with its
name and then nothing, as Node does; a lost pick ends the watcher with `'error'`. A call refused `limit` is asked again as the
shim's other calls are, and one still refused, or a recursive watch grown past the browser's number of folders, goes on by
looking (below). `watchFile` of a
file there makes its `stat` when the watch says so, and once a minute besides.

**Where the browser has no watch, and in a picked file, a watcher looks for itself** ([`watch-picked.ts`](watch-picked.ts)):
every two seconds it lists what it watches and reads size and time, at most 200 entries a look, and tells what changed as
`rename` or `change`. The first look only records. A look at the watched path itself refused `denied` or `closed` (the pick
was taken back) ends the watcher with `'error'`; any other failed look is tried again at the next.

**`fs.watchFile` polls with `stat`, as Node's does** ([`watch-file.ts`](watch-file.ts)). It is libuv's `uv_fs_poll` told in
JavaScript: the first `stat` is made at once, the next an `interval` after it began (5007 ms unless given, less the time the
`stat` took), and the listener hears `(curr, prev)` when the answer differs from the last good one in `ctime`, `mtime`,
`birthtime`, `size`, `mode`, `ino`, `uid`, `gid` or `dev`, or when the `stat` starts or stops failing with another error. A path
with no file answers an all-zero `Stats` (`BigIntStats` with `bigint`) for `curr` and `prev` alike, once at the start. One
`StatWatcher` serves a path under any spelling of it, and the options of a second call change nothing; `unwatchFile(path,
listener)` takes one listener, `unwatchFile(path)` every one, and the poll stops with the last. `persistent: false`, `ref` and
`unref` count as Node's do, a watcher shared by two calls being held by each, and an unreferenced one leaves its pending timer
unreferenced, so a forked child may end. Each poll is one `orivon.fs.stat`, which a hidden page's slowed timers delay. The `Stats`
are this shim's (`ino` of the path, `dev` 1, the times `utimes` set or else the `mtime`), so a `utimes` is heard, and what Node hears of an owner or permission change is not
heard, and a file whose size and time stay as they were is not a change.

**`fs.openAsBlob` reads the file when it is called, and checks it when the `Blob` is read** ([`blob.ts`](blob.ts)). The
arguments are checked as Node checks them, before anything is read. `orivon.fs` has no file-backed Blob, so the bytes are read
in pieces of 8 MiB, each made a `Blob` the engine keeps outside the page's heap, and the answer's `arrayBuffer`, `text`,
`bytes`, `slice` and `stream` stat the file first: a changed size or modification time is `NotReadableError`. The platform
reads the held bytes where a `Blob` is handed to it, without that check.

**`fs.Utf8Stream` is Node 24.11.1's class** ([`utf8-stream.ts`](utf8-stream.ts)), written out line for line, over the `fs` members
it calls (`open`, `openSync`, `write`, `writeSync`, `fsync`, `fsyncSync`, `close`, `mkdir`, `mkdirSync`), taken from this package's
`fs` when a stream is made and replaceable by `options.fs`. A `dest` is opened with `open`, or with `openSync` when `sync` is true,
and descriptors 1 and 2 are `process.stdout` and `process.stderr` (closing them is skipped, as Node skips it). `sync: true` therefore works in a Worker of a cross-origin isolated site only, as `openSync` and `writeSync` do. `fsync: true` and a synchronous `flushSync` call `fs.fsyncSync`. What Node 24.11.1 does wrong is kept:
`contentMode: 'buffer'` loses its first chunk and then stops with a `TypeError`, and `periodicFlush` flushes with a null callback,
which throws on every beat; both are the version's own, and the tests run Node's class beside this one to hold them equal.

**A relative path is normalised as an absolute one is** (`./a`, `d/../a` and `a` are `a`; a trailing slash stays), so one file
has one inode, one open file and one name for watchers, however the program spells it.

**A path that ends in `/` names a folder.** The browser drops the slash before it opens anything, so `confine` and `confineSync`
look at what is there first and answer `ENOTDIR` for a file, as Linux does: one more `stat` for such a path, and none for any
other. A write to one is `ENOTDIR` too, where Linux says `EISDIR`, and a new file named so is made without the slash.

**A relative path is read from the working directory `process.chdir` set** (`paths.ts`'s `againstWorkingDirectory`), made absolute
and confined as any other path, so `..` after a `chdir('sub')` can never leave the app's files. The directory is `process.cwd()`
when that names a folder below the root; at the root, or outside it (a `process` that is not the shim's, as under Node's own test
runner), a relative path is read from the root. `watch-file.ts` takes the directory from `paths.ts`'s `workingDirectory`, so `watchFile` and `unwatchFile` follow a `chdir` as `path.resolve` does in Node. `glob.ts` and `cp-options.ts` resolve a relative path from the root themselves, so a `glob` pattern and `cp`'s check of a folder copied into itself do not follow a `chdir`.

**`rm` and a recursive `rmdir` retry as Node does** (`core.ts`): `EBUSY`, `EMFILE`, `ENFILE`, `ENOTEMPTY` and `EPERM` are asked again
`maxRetries` times, `retryDelay` milliseconds longer each time. A tree is one broker call, so the retries are of the whole removal.

**Linux's rules hold where the browser's system has others** ([`host-system.ts`](host-system.ts), which the WASIX kernel reads
too). macOS writes at the position given on a file opened to append, so there each append asks for the file's size first, and
asynchronous ones, a WASIX program's included, take turns by a web lock named after the file; a synchronous one cannot wait
its turn, so another realm's append between its two calls is written over. Windows puts a folder renamed onto a file in the
file's place, so there both are looked at first and the answer is `ENOTDIR`.

**Every name Linux takes** ([`disk-names.ts`](disk-names.ts)). `orivon.fs` refuses, on every system, a name that is a Windows
device with any extension (`aux.c`, `con`), a backslash, a leading `C:` and a name of blanks only, and a Windows disk refuses
`<>:"|?*`, control characters and a trailing dot or blank besides. Such a name is kept under another, made without a table: the
offending character moves to U+F000 plus its code (for a device name its last letter), a byte that is not UTF-8 to U+F080 to
U+F0FF, and U+F000 before a character says it is itself. Listings read it back. Only the names that need it change, so a file the
page wrote itself keeps its name (one with a character of that range goes down unchanged too, once listed or looked for), and a
page that reads the store directly sees the moved characters. `appFs()` and `diskNames()`
are the only way the shim reaches `orivon.fs` with a program's path, the synchronous twin included; the keys of the link store and
what watchers hear are the program's names. A moved character takes three bytes of the disk's 255. A name that would
not fit has two bytes that follow each other and are no text in one character: 166 of them in a row fit, and a longer name of
such bytes is `ENAMETOOLONG` where Linux takes 255.

**Names that differ by case only are two files** ([`cased-fs.ts`](cased-fs.ts), [`name-lists.ts`](name-lists.ts),
[`case-names.ts`](case-names.ts)), though the disks of Windows and macOS take them for one, and macOS a letter written whole (U+00E9)
and in parts (`e` and U+0301) too.

- *On the disk* the first of them has its own name, whatever its case, so the page reads what a program wrote under the plain name. Only
  one that would meet another there is kept apart: its capitals, and the bytes of what is not ASCII, at U+F000 plus their code, and
  U+F000 at its end (`readme` beside `Readme` is `readme` and U+F000). No table says so: a listing reads it back. It stays under that name
  when the other is removed. `meetingKey` takes more names together than any one disk does, which only keeps one apart for nothing.
- *A name is there where its folder lists exactly it.* The disk cannot be asked by name, for it answers for the other file. So each
  folder on the way is listed once and remembered: `readme` is `ENOENT` where only `Readme` is.
- *When a list is old.* A name made, moved or removed is written down as changed in the memory of every other realm of the page before the
  call that did it answers ([`name-clock.ts`](../worker/name-clock.ts)): shared memory, so a thread in synchronous code sees it at its next
  call. A list made before that is old for that name and for the folder of that name, and good for every other, so programs that write in one large
  folder do not have it listed at each file. The site's other tabs and its forked children are told on a channel, and what is remembered is
  doubted when a child ends. What goes past the shim (the page's own `orivon.fs`, another program) shows where the disk's answer does not fit the
  list, which is then read again; a list older than two seconds is used only while its folder has the date asked just before it was listed, and is
  made again where none was. *Not covered:* where a program outside the site gives a file another case of its name, the old one still finds it until then.
- *A folder that cannot be listed* for now, or that may not be, fails the call: the disk would answer for another's file. One with more names than
  the browser lists in one blocking call (100,000) keeps its disk's rules in a page's synchronous calls.
- *Making a file* is a call that fails where the disk has something it takes for the name (`wx`, `mkdir`), so nothing another program made a
  moment ago is written over: `open` costs nothing more, a new `writeFile` two calls more. A `rename` onto a new name looks first, and those of
  one page take turns by a web lock; a page's synchronous `writeFile`, whose channel opens no file, looks first too. Between that
  look and the call another realm can still make the file. Where a folder on the way is not listed, the folder is asked for first: the disk might
  lead into one of another case.
- *By the system's name* and not by a test of the disk (`mayFoldNames`): a file made to find out could be left behind, and on a disk of
  Windows or macOS that does tell cases apart the same rule gives the same answers. On Linux none of this runs, a folder there that
  ignores case included.
- *A picked folder* keeps its disk's rules, but a write or a rename that would change the file of another case is `EEXIST` and names it, and to
  remove or move a file under another case of its name is `ENOENT` ([`picked-case.ts`](../../shim-electron/picked-case.ts)).
- *Two files of one name*, a plain one that another program made beside the one kept apart: the plain one is shown, and a removal takes both.
- *Limits:* a browser that does not list the site's root keeps the names in it as the disk does, and those of every folder below apart. A folder the site ships over one of another case that the
  app has on the disk shows what is in both. A disk
  of HFS+, which writes every letter in parts, lists a composed name as another. A name kept apart is longer, so one near 255 can be `ENAMETOOLONG`.

`git` finds a disk that tells cases apart at `init` (`core.ignorecase` is false), as on Linux.

**Windows will not move what is open**, so `fs.rename` there gets past it ([`rename-over-open.ts`](rename-over-open.ts),
which the WASI hosts share; [`open-moves.ts`](open-moves.ts)): an open file in the way is moved aside, its name taken, and
then removed, and the open files of a renamed folder are closed and opened again by their new names, their calls waiting
meanwhile. This covers files this realm opened with `fs.open` or `fs.promises.open`, in the app's files or a picked folder.
`renameSync` moves a file in the way aside too, `openSync`'s included, in the app's files. A file another Worker, page or
program holds open in the way of `fs.rename`, or one opened by `openSync` alone, is waited for, and moved aside after some 60 ms;
`renameSync` does the same, blocking its thread or, on the page, spinning. What cannot even be moved aside is waited for half a minute by
`fs.rename` and a second by `renameSync`. A folder with a file in it that somebody has open
all along is refused after a second, and `renameSync` of a folder with one this realm has open too, with the browser's `code`
`denied` and no errno. The renames of `fs.rename` take turns.

The file in the way is moved only once the file to be renamed is known to be free, by a rename of it to its own name: as long as a
virus scanner has the new file of a save, the old one stays at its name. Where the system refuses even to put a file moved aside back
under its name, or the tab ends between the two moves, it stays whole beside it as `<name>.replaced-<id>`. Nothing puts it back at the
next visit: one left after its name was taken looks the same, and the name may be free because the program removed the file since.

## Large files on the page

The page's synchronous channel is seven calls by path, refuses over 2 MiB and draws on the origin's call budget, and the
page cannot wait. Three routes get past it, all while the page does not return to its event loop:

- **Waiting out the budget** (`sync-orivon.ts`): a Worker sleeps with `Atomics.wait`, the page spins, for up to a minute.
  Only the refusal that says the origin calls too frequently is waited for; a size or quota refusal is thrown at once.
- **The helper** (`sync-agent.ts`, `sync-agent-worker.js`): a child forked in the app's child host. The page posts a
  request over the child's message channel and polls the helper's reply file, whose first four bytes, written last, say
  which request it answers. A reply is at most 2 MiB, so a longer file is asked in parts. The helper's file is plain
  JavaScript with no import, because it runs on the browser's own version of the shim, not the site's: it uses only the
  `orivon` and `process` a forked child has. A new request is a new `op` there and in `sync-agent.ts`. A synchronous
  child (`op` `run`) is the one that needs more than that: the helper loads it from `orivon-shim-sync-run.js` beside
  itself ([`../child-process/`](../child-process/)), and counts in the reply file while it runs.
- **A posted write**, before the helper is up: `orivon.fs.writeFile` of a temporary name, seen by `stat`, then renamed.
  The browser sends only a few large file calls of a page at once and holds the rest until the page runs again. A posted
  write that never shows while others are unanswered is therefore taken as not sent, not as refused: it fails
  `ERR_ORIVON_FS_SYNC_UNSUPPORTED`, the next ones of the turn fail at once, and what lands later is removed.

The helper is forked at the first call that could need it and ends on `pagehide`; one that has ended is replaced at the
next call that needs one, and what waits for one that cannot start goes on without it, after 15 s at the latest. A page whose program names no
large-file call and that never needs it forks nothing. Starting it takes a turn of the event loop, so the plugin holds a page's entry until it answers where a first
call would need it ([`sync-hold.ts`](sync-hold.ts), [`../bundler/README.md`](../bundler/README.md)): always for a
synchronous child or database, and for large-file calls where the empty file `.orivon-shim-sync/large` says the site
holds a file over 2 MiB. Any realm's read or write of one writes it, as does a write or truncation that takes a file past
2 MiB: a child's or a thread's synchronous one before the call returns. A bundle built without the
plugin imports `orivon-node-shim/sync-ready` (`sync-ready.ts`) for the same wait. It keeps its files in `.orivon-shim-sync/` in the site's folder, and removes the folders whose helper is gone.

**The first load, before the site is marked.** The page is not held, so three things cover what the hold would:

- An asynchronous call that meets a file over 2 MiB (a write, append, copy or stream that goes over it; `stat`, `open`,
  `readFile`, `readdir` with types or a rename of one) starts the helper where the program names a large-file call, and
  its promise, callback or `'finish'` waits until the helper answers, 15 s at most.
- A large write made before the helper is up keeps a copy of its bytes (`held-writes.ts`), and a synchronous read, copy,
  rename or descriptor of the file is answered from it, while `stat` still shows the file as written. The copy is held
  until the helper is up or has failed (15 s), or until the page's next turn where no helper can start; 64 MiB at most,
  the oldest dropped first.
- The first synchronous call of a program that names a large-file call starts the helper behind it, whatever the file's
  size: about 1.5 ms of the page's thread, and the helper answers some 650 ms later (measured in Orivon on Linux). What
  is left is a large file that was there before (another program's, or an earlier version's), read synchronously before
  the page has returned to its event loop that long: it is refused, saying the call works once the page has loaded.


**Where the browser does not list the root, it is listed from an index the shim keeps** (`root-index.ts`, `root-list.ts`).
Such a browser refuses the root itself, so every first-level name the shim sees made or read there gets an empty file of that name in `.orivon-shim-root/`,
one file a name so that two realms never lose each other's. A listing reads that folder, stats each name and drops the ones
whose file is gone. A name a removal or rename takes away is unmarked. A Worker writes a mark before its call returns (it
may never return to its event loop); a page writes it behind the call. What the index cannot know is a file another program
put at the root that nothing has read: it is listed from its first `stat` on.

## Descriptors on the page

The channel has no `open` and nothing positional, so `openSync` and its family work over [`page-files.ts`](page-files.ts),
a `SyncFileHandleWire` like a Worker's, with the helper holding the real handle.

- **Opening** checks by path (one `stat`, the empty file made or truncated by `writeFile`), then posts the open. `wx`, and
  `a` on a missing file, wait for the helper to open, because a `stat` followed by a write is not exclusive.
- **Reading** keeps blocks of 512 KiB, up to 64 MiB for the page. A file the channel carries is read whole, a larger one
  through the helper. Cached bytes are trusted within one task of the event loop; a read at the end always asks again.
- **Writing** patches the blocks and posts the bytes. The page keeps each posted write until the helper confirms it: if the
  helper dies, it writes them by path, or, for a file over 2 MiB or with no path left, the descriptor's next call throws
  `EIO`. It waits for the helper every 8 MiB, so the queue cannot grow without end.
- **Order with the other calls.** A call by path waits for the writes posted under that path (`page-hooks.ts`); a rename
  or a removal first makes the helper hold every open file, which then stays readable.
- **Leaving.** On `pagehide` the page waits for what it posted, then tells the helper to end once its queue is empty.
- **Without the helper** a file of 2 MiB or less is held whole and written back by path at the end of each microtask and
  before any other call that could see it. It moves to the helper once one is up.
- **The callback family** on the same descriptor keeps its own handle; `besidePageFile` waits for the posted writes before
  each of its calls and drops the cache after one that changes the file.
  `writeSync` at the cursor goes after the `write` calls still unanswered. Before the helper is up, on a descriptor of
  `fs.open`, a `write` still unanswered and a `writeSync` behind it reach the disk by two routes, and the whole-file
  write of the second can replace the bytes of the first; a program that awaits its writes is not affected.

## The programs the shim runs

`../system-programs.ts` lists them and where they are looked for (`/bin`, `/usr/bin`, `node` at `process.execPath`);
`system-bin.ts` is what `fs` answers there: executable, read only, no `orivon.fs` call, so the synchronous forms work
on a page without a channel. A name nothing is installed under in those folders is `ENOENT`; every path outside them
and the app's files stays `EACCES`. `/` still lists only the way to the app's files.
