# `src/shim/sqlite/`: Node's `node:sqlite`

**What lives here.** The `sqlite` module target ([`../module-map.ts`](../module-map.ts), a
`prefixOnly` row: only `node:sqlite` resolves here, the bare name is another npm package):
`DatabaseSync` and `StatementSync` over the SQLite WebAssembly build,
[`@sqlite.org/sqlite-wasm`](https://www.npmjs.com/package/@sqlite.org/sqlite-wasm), pinned to one
exact version ([`shim-dependency-review.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/planning/shim-dependency-review.md) section Later
additions says why this package). Durable: WebAssembly and the synchronous file calls, no Electron API.

| File | Holds |
|---|---|
| `engine.ts`, `ready.ts` | Loading the engine once; the module a bundle imports first |
| `engine-types.ts` | The part of the package's API used, typed by hand |
| `stack.ts` | The engine's C stack: what is left of it, checked where a call enters the engine |
| `vfs.ts`, `files.ts`, `tried.ts`, `buffered-file.ts` | The SQLite VFS over the app's files, the calls it makes, and which of them wait while somebody else has the file open |
| `page-database-files.ts` | The files of a page's main thread (section On the page) |
| `name-wanted.ts` | How a page that commits asks whoever has the database open for its name, on Windows |
| `held.ts`, `held-esm.ts` | The engine's load, put before a program by the plugin |
| `database-file.ts`, `lock-times.ts`, `lock-timing.ts` | One database's shared handle and lock states, and the lock folder's times |
| `lock-protocol.ts`, `lock-folder.ts`, `realm-lock.ts` | The lock folder between realms, written once for a realm whose file calls block and for the kernel of the site's programs; its use by the first; the names realms go by |
| `database.ts`, `statement.ts` | `DatabaseSync`, `StatementSync` |
| `errors.ts`, `constants.ts`, `index.ts` | Node's error shapes, `sqlite.constants`, the module |
| `functions.ts` | Scalar SQL functions written in JavaScript: how values cross, and how an exception fails the call |
| `aggregate.ts`, `tagstore.ts`, `authorizer.ts`, `shape.ts` | `aggregate` (aggregate and window functions), `createTagStore` and its `SQLTagStore`, `setAuthorizer`, and what makes the classes list and fail as Node's do |
| `session.ts` | `Session`, `createSession` and `applyChangeset`: the session extension of the engine, called through its WebAssembly exports |
| `backup.ts`, `backup-copy.ts` | The module's `backup`, and the copy it shares with `better-sqlite3`'s `backup` |
| `better-sqlite3.ts`, `better-sqlite3-statement.ts`, `better-sqlite3-binding.ts`, `better-sqlite3-errors.ts`, `better-sqlite3-backup.ts` | The `better-sqlite3` API over `DatabaseSync`: `Database`, `Statement`, how arguments bind, `SqliteError`, `backup` |

**What it depends on.** [`../errors.ts`](../errors.ts), [`../node-errors.ts`](../node-errors.ts),
[`../fs/paths.ts`](../fs/paths.ts) and [`../fs/sync-orivon.ts`](../fs/sync-orivon.ts) (the same
confinement and synchronous channel `fs.openSync` uses), [`../virtual-root.ts`](../virtual-root.ts),
[`../polyfills/module-proxy.ts`](../polyfills/module-proxy.ts), and `buffer` (what `serialize` returns). **What it must never import.**
`electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).

## What an app must do

- **Nothing, for the engine, in a bundle the package's plugin builds**, as an ES module or a classic script, for a
  page, a thread or a child. The engine starts asynchronously and `new DatabaseSync()` cannot wait, so the plugin puts
  its load before an entry whose program or packages name `DatabaseSync` or `better-sqlite3` ([`held.ts`](held.ts)).
  A classic script then starts after `load` has settled: a Worker's runtime waits for it
  ([`../worker/held-program.ts`](../worker/held-program.ts)) and says where the script is served, which the engine
  reads to fetch `sqlite3.wasm` ([`tests/sqlite-worker.test.ts`](../bundler/tests/sqlite-worker.test.ts)).
  Another build imports
  [`ready.ts`](ready.ts) before the code that requires `node:sqlite` (`orivon-shim/node/sqlite/ready`, the compiled
  module, which shares the engine with `orivon-shim/node/sqlite`): it is one top-level `await`, so the bundle is an
  ES module. `index.ts` never imports it, since a bundler refuses a `require()` of anything that contains a top-level
  `await`. Before the engine has loaded, `new DatabaseSync()` refuses by name and says this.
- **Ship `sqlite3.wasm` beside the bundle** (it is `@sqlite.org/sqlite-wasm/sqlite3.wasm`), or call
  `loadSqliteEngine({ wasmBinary })` from a ready module of the app's own.
- **Bundle the package with the `browser` or `import` condition.** Its `node` condition names a build
  that only Node can run; the unit suite aliases the browser build for the same reason.

## `better-sqlite3`

Code written for the npm package `better-sqlite3` (synchronous, v9 to v12) runs on
[`better-sqlite3.ts`](better-sqlite3.ts), which wraps `DatabaseSync` and `StatementSync`. **A bundle
points the name `better-sqlite3` at that file.** [`../bundler/`](../bundler/README.md)'s plugin does
it for a port; another build aliases `better-sqlite3` to the file itself, and for a CommonJS
`require('better-sqlite3')` exports the default. Everything in section What an app must do applies: the
engine is loaded first.

**Built:** `new Database(filename, options)` and `Database(filename, options)` (options `readonly`,
`fileMustExist`, `timeout`, `verbose`, `nativeBinding`, the last ignored); `name`, `open`,
`inTransaction`, `readonly`, `memory`; `prepare`, `exec` (returns the database), `pragma` (rows, or
`{ simple: true }`; a pragma that sets a value works), `transaction` (`BEGIN` and `COMMIT`, `ROLLBACK`
on a throw, a savepoint when nested, the `.deferred`, `.immediate` and `.exclusive` variants),
`close`, `defaultSafeIntegers`, `unsafeMode` (a no-op), `function`, `backup`, `serialize` and a `Buffer` as the first argument (below). `Statement`: `run`, `get`, `all`, `iterate`,
`pluck`, `raw`, `expand`, `columns`, `bind`, `safeIntegers`, `source`, `reader`, `readonly`, `database`.
`Database.SqliteError` is thrown for an engine failure, with `code` the extended result code's name
(`SQLITE_CONSTRAINT_UNIQUE`).

`db.function(name, [options], fn)` registers a scalar function with `better-sqlite3`'s options `deterministic`,
`varargs`, `directOnly` and `safeIntegers`, and its checks and messages. An INTEGER reaches `fn` as a number (a
bigint under `safeIntegers`, or `defaultSafeIntegers` when the option is absent, read at each call), REAL as a
number, TEXT as a string, BLOB as a `Buffer`, as a row does, NULL as `null`. `fn` returns a number (stored as REAL), a bigint
(INTEGER), a string, a `Uint8Array` (BLOB), `null` or `undefined` (NULL); anything else is a `TypeError`. An
exception in `fn` fails the statement that called it, and the call that ran the statement (`run`, `get`, `all`,
`iterate`, `exec`) throws that exception itself. `db.backup(destination, [options])` returns a Promise that
resolves with `{ totalPages, remainingPages: 0 }` (`totalPages` is the page count of the database copied) once a copy of the committed database is in `destination`,
a file of the app's files whose directory exists; the option `attached` names the database to copy and `progress`
is called once, when the copy is made and before it replaces the destination.

`new Database(buffer, [options])` takes the bytes of a database file (a `Buffer`, or any `Uint8Array`) and opens a
private database in the engine's memory that holds a copy of them: readable and writable, growing as needed, never
written to a file, and unchanged in the buffer given. `db.name` is `':memory:'` and `db.memory` is `true`. With the
option `readonly` the database refuses every write with `SQLITE_READONLY`. Bytes that are not a database open without
complaint, and the first statement fails with `file is not a database` (`SQLITE_NOTADB`), as it does for a file; an
empty buffer is an empty database. The copy is freed when the database closes. `db.serialize([options])` returns the
bytes of the database as its file would hold them, in a `Buffer`, and the
option `attached` names an attached database; the two are inverses, and a database from a path serializes to the bytes
of its file. A database from bytes takes `function` and `backup` like any other, so `await db.backup(path)` writes it to
a file of the app's files.

**Refused by name, `'not-built'`:** `aggregate`, `table`, `loadExtension`.

**Different from `better-sqlite3`:** a plain `Uint8Array` opens as a database, where the package accepts a `Buffer` only; `serialize` of a database that is not there is a `SqliteError` (`unknown database <name>`); `serialize` inside a function the database is running is `This database connection is busy executing a query`; `backup` cannot run inside a transaction or while a statement is half-read, and copies in one step, so `progress` is called once, before the copy replaces the destination; a function that closes the database or runs the statement it is in the middle of gets `This database connection is busy executing a query`; `verbose` receives each statement's SQL with its parameters
filled in, after the statement ran; `prepare` does not refuse a string of several statements (the
first is prepared); a missing directory is the engine's `SQLITE_CANTOPEN`, not a `TypeError`; a
statement refuses `run`, `get`, `all`, `iterate` and `bind` while an iterator of it is open, but other statements of the connection are not refused; the limits of section What works, and where apply.

## What works, and where

**`:memory:` (and an empty name) work everywhere** and make no file call: the engine's own in-memory storage. **A
database file works on the page (section On the page) and in a forked child or `worker_threads.Worker` of a
cross-origin isolated app**, over the synchronous file calls ([`ADR-0016`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0016-synchronous-file-reads-are-permitted.md)'s
amendment); anywhere else `new DatabaseSync('<path>')` throws a named `OrivonShimError` saying so. A path is
one of the app's files, relative or under `/orivon/app`. As in Node, the directory must exist.

**Built:** `DatabaseSync` (`open`, `close`, `exec`, `prepare`, `isOpen`, `isTransaction`, `location`,
`function`, `aggregate`, `createTagStore`, `createSession`, `applyChangeset`, `setAuthorizer`, `enableLoadExtension`,
`loadExtension`, `enableDefensive`, `Symbol.dispose`; options `open`, `readOnly`, `enableForeignKeyConstraints`,
`enableDoubleQuotedStringLiterals`, `timeout`, `readBigInts`, `returnArrays`, `allowBareNamedParameters`,
`allowUnknownNamedParameters`, `defensive`), `StatementSync` (`run`, `get`, `all`, `iterate`, `columns`,
`sourceSQL`, `expandedSQL`, and the four setters), `SQLTagStore`, `Session`, `backup`, `constants`. Values, errors, named and anonymous
parameters, and integer range checks are Node's, compared against Node's own `node:sqlite` in
[`tests/statements.test.ts`](tests/statements.test.ts) and [`tests/surface.test.ts`](tests/surface.test.ts), which also
holds the shape of both classes: Node's method names, enumerable on the prototype, `isOpen`, `isTransaction`,
`sourceSQL` and `expandedSQL` as own accessors, the `Symbol.for('sqlite-type')` marker, `TypeError: Illegal invocation`
for a call on anything else, and an iterator that ends with `null`. Only a statement's first argument may be an object of
named parameters; one anywhere else is a value that cannot be bound.

`function(name, [options], fn)` takes Node's options `useBigIntArguments`, `varargs`, `deterministic` and
`directOnly`, and Node's values and errors, compared against Node's own `node:sqlite` in
[`tests/functions.test.ts`](tests/functions.test.ts).

`aggregate(name, options)` registers an aggregate function, and a window function when `options.inverse` is given:
`start` (a value or a function), `step`, `inverse`, `result`, `varargs`, `directOnly` and `useBigIntArguments`, with
Node's checks, in Node's order, and its messages. The function takes as many arguments as the longer of `step` and
`inverse` has after the accumulator; `deterministic` is not read and a `result` that is not a function is ignored, as
Node does. An exception in any callback fails the statement and is thrown by the call that ran it. The callbacks are
called in the order Node calls them, window frames included
([`tests/aggregate.test.ts`](tests/aggregate.test.ts) compares each call).

`createTagStore([maxSize])` returns an `SQLTagStore` (`all`, `get`, `iterate`, `run`, `clear`, `size()`, `capacity`,
`db`): a cache of prepared statements by the text of a tagged template, 1000 by default, least recently used out first,
unbounded for a negative size and none kept for zero ([`tests/tagstore.test.ts`](tests/tagstore.test.ts)). Its values
bind as anonymous parameters only. `setAuthorizer(callback | null)` installs a callback that SQLite asks, while it
prepares a statement, whether each step is allowed: it answers `constants.SQLITE_OK`, `SQLITE_DENY` or `SQLITE_IGNORE`,
and a throw or a bad answer fails the call that prepared the statement with that error
([`tests/authorizer.test.ts`](tests/authorizer.test.ts)).

`allowExtension` is accepted, and `loadExtension` and `enableLoadExtension` check as Node's do. WebAssembly loads no
native library, so `loadExtension` then throws Node's `ERR_LOAD_SQLITE_EXTENSION` for a file that cannot be opened.

**Different from Node:** a killed thread's lock is cleared late (section Locks); the write-ahead
log's index is memory in the engine's heap: no `-shm` file is made, SQLite pads each commit in the log to a sector
with a copy of its last frame, as it does where a file system does not promise powersafe overwrite, and
`wal_checkpoint` copies nothing while another realm reads or writes; `location()` returns the path as given, not
resolved against a directory; a name is never a `file:` URI; the engine's defaults are its own (8 KiB pages, a 16 MiB page cache, and
temporary tables and sorts in memory unless `pragma temp_store = file`); the three constructors are bound
functions shaped as Node's are (own keys `length`, `name`, `arguments`, `caller`, `prototype`, `length` 0, Node's error
for a call or a construction, a subclass through `new.target`), but `String(DatabaseSync)` prints
`function () { [native code] }` where Node prints `function DatabaseSync() { [native code] }` (no function written in
JavaScript prints a name with `[native code]`), and `instanceof` reads the `prototype` the constructor had when the
module loaded (a bound function takes it from its target), so assigning `DatabaseSync.prototype` is not seen by it; a database has `enableDefensive` and the `defensive` option, which Node 24.11.1 lacks and
later Nodes have; `setAuthorizer` and `enableLoadExtension(false)` on a closed database are `ERR_INVALID_STATE`, where
Node 24.11.1 crashes.

## Sessions and changesets

`db.createSession([options])` returns a `Session` that records the changes made to the connection's tables from then on,
as SQLite does: the option `table` names one table (every table when it is left out or empty) and `db` names an attached
database (`'main'`). `session.changeset()` and `session.patchset()` answer a `Uint8Array` in SQLite's changeset and
patchset formats, byte for byte what Node answers for the same statements; a table with no primary key records nothing,
and a change that is undone leaves no trace. `session.close()` and `Symbol.dispose` end the session; closing the database
ends its sessions, and a session nobody references is deleted when it is collected. A session is not constructible: `new
Session()` throws `ERR_ILLEGAL_CONSTRUCTOR`.

`db.applyChangeset(changeset, [options])` applies a changeset or a patchset, given as a `Uint8Array` (a `Buffer` or a
view into a larger buffer is one), and answers `true` when it applied and `false` when a conflict aborted it, with nothing
applied. `options.filter(table)` is called once for each table the changeset holds and says whether to apply it
(any truthy answer does). `options.onConflict(kind)` is called with one of `constants.SQLITE_CHANGESET_DATA`, `NOTFOUND`,
`CONFLICT`, `CONSTRAINT` and `FOREIGN_KEY`, and answers `SQLITE_CHANGESET_OMIT`, `REPLACE` or `ABORT`; with no handler a
conflict aborts, and an answer that is not one of the three is SQLite's misuse error, as in Node. Both callbacks are
called with no receiver and one argument. An exception thrown in either ends the apply, nothing runs again, and the call
throws that exception. Bytes that are not a changeset throw `ERR_SQLITE_ERROR` with the result code and no `errstr`, as Node's.

The checks and their order are Node's, including its odd ones: `createSession(undefined)` throws where
`createSession()` does not, and `table`, `db` and `filter` are checked when the object has one of its own, even when it is
`undefined`, and ignored when it only inherits one. The engine is SQLite 3.53.4 and Node's is 3.50.4, so a changeset cut
short, which makes Node's apply never return, is `SQLITE_CORRUPT` here. The connection cannot be closed from inside a
callback (`ERR_INVALID_STATE`, "database is busy"), where Node's closes it under the apply and fails with misuse.

## Design notes

**The engine cannot be brought up synchronously; the ready module is the route that works.** The
package's start-up is an `async` function: its WebAssembly instantiation, its bootstrap and its
post-initialisation all sit behind `await`, so even an `instantiateWasm` hook that instantiates with
`new WebAssembly.Instance` still returns a Promise before the API exists
([`tests/engine-surface.test.ts`](tests/engine-surface.test.ts) measures this and fails if a release
changes it, at which point `ready.ts` can go). A top-level `await` in a module the bundle imports first
finishes the start-up before app code runs. An explicit preload step in the fork runtime was not needed.

**A callback that enters the engine again is bounded by the engine's C stack, which nothing else guards.** SQLite calls
JavaScript (an authorizer, a function, an aggregate, a changeset callback) and the JavaScript can call the engine: an
authorizer that prepares a statement runs itself again, about 2 KiB of C stack a level. The stack is the first thing in
linear memory after SQLite's static data, so WebAssembly does not trap at its end: a recursion past it overwrites the
engine's own state, and every later statement of the realm fails. `prepare`, `step`, `exec`, `createSession` and
`applyChangeset` therefore read the stack pointer first ([`stack.ts`](stack.ts)) and throw `RangeError: Maximum call stack
size exceeded`, as Node does for the same recursion, with 64 KiB left. The stack's size is the pinned build's, measured
([`tests/engine-surface.test.ts`](tests/engine-surface.test.ts) fails when an upgrade moves it, and
[`tests/c-stack.test.ts`](tests/c-stack.test.ts) holds the recursions).

### Locks

**In one thread**, the connections to a database share one buffered file and hold SQLite's shared, reserved, pending
and exclusive states among themselves ([`database-file.ts`](database-file.ts)), so two `DatabaseSync`, `ATTACH` and
`VACUUM INTO` behave as in Node, `SQLITE_BUSY` and `timeout` included
([`tests/connections.test.ts`](tests/connections.test.ts)).

**Between realms** (the page, threads, forked children) the same states live in the folder `<database>.lock`
([`lock-protocol.ts`](lock-protocol.ts)). The protocol, for a page with or without the helper, a thread and a child alike:

1. Each realm has a mark there, which only it writes: a thread's or a child's is a byte (`s-<name>`), a page's a folder
   (`p-<name>`, holding `1` while it reads), since a page's whole-file write would make again a mark another realm cleared.
2. A reader writes its mark, then reads `state`; PENDING there sends it back. It clears its mark when the statement ends.
3. A writer first moves its own folder to `w`, which one realm can do at a time and which says whose it is. Only `w`'s
   holder writes `state`: RESERVED, PENDING, the writer's name, a sequence that each writer moves, a count of replaced files.
4. To commit it writes PENDING, then reads every mark. Calls are served in order, so of a reader and a writer one sees the other.
5. Only then does it write: its journal, waited for; the database, waited for; the journal's end; then `state`, then `w` back.
   A posted write (a page with the helper) is waited for before the journal ends and before any lock is let go.
6. A page without the helper commits by renaming a new file over the database. It moves the count of replaced files first,
   under PENDING, and every realm opens the database again when the count moved, and at its first lock.
7. A realm drops what it remembers of the files when the sequence moved. SQLite's change counter does the same for its pages.
8. A mark is written again within a quarter of 20 s while a lock is held. One 20 s old is a dead realm's: it is moved aside,
   and cleared only if its time has not moved, so one that woke up either finds its mark gone or is seen awake.
9. A realm that was silent for 5 s looks for its mark before each file call and after each read, and when it is gone fails
   until its transaction has ended: it never joins the folder again in the middle of one, with pages it read before.
10. Each change made under a lock carries the time it stops being good (15 s after the mark was written): the page and the
    helper refuse one that reaches them later ([`../worker/call-deadline.ts`](../worker/call-deadline.ts)).

So many threads read at once, a thread reads beside another's `BEGIN IMMEDIATE`, a commit waits for the readers to finish
while PENDING keeps new ones out, and nothing is held after a statement ends.
[`tests/lock-interleave.test.ts`](tests/lock-interleave.test.ts) has one realm overtaken by another before each file call
it makes, asleep there for a minute, and killed there. [`tests/restart.test.ts`](tests/restart.test.ts) has every realm dropped with a transaction open, and the
program started again. [`tests/realm-stress.test.ts`](tests/realm-stress.test.ts) has a page,
two threads and two child processes write and read one database, killed at random, and
[`tests/lock-stress.test.ts`](tests/lock-stress.test.ts) four reading threads and a writing one, on this module and on Node's
(`STRESS_MS` sets the length of both).

**Programs.** A program with SQLite of its own (a WASIX one, [`../wasix/`](../wasix/README.md)) locks bytes of the database file and
of its `-shm`. The kernel it runs on follows the same protocol, one realm for all the programs it holds
([`../wasix/kernel/database/`](../wasix/kernel/database/)), so either side keeps out what it keeps out on Linux, and sees
what the other committed:

- A lock of the shared bytes is the realm's mark, of the reserved byte `w` with RESERVED, of the pending byte `w`, and of all
  the shared bytes for writing PENDING with no mark left. The folder has it before the program is granted the lock, and has
  let it go before the unlock is answered.
- In write-ahead mode the bytes of `-shm` stand for it: a read mark for the realm's mark, the writer's and the checkpointer's
  for `w`, the first read mark for writing, or all the others, for PENDING. The index in `-shm` is the programs' own. Where
  another realm wrote the log since, it is made void before the read lock is granted: SQLite compares it then, and reads the
  log again. A program that starts the log anew has its file emptied before other realms may read.
- The mark and `w` stay for up to 20 ms after they were last looked at or taken, so that a program that reads or commits without pause
  asks the folder fifty times a second. A realm that finds `w` held with nothing written waits for it, 0.1 s at most.
- A kernel that ended is known by a lock of its name, which another kernel asks for; a realm of `node:sqlite` in another
  partition of the browser goes by the mark's age.
- A program that locks any other bytes, or the file with `flock`, meets other programs only.

What differs from Node:

- **A commit waits up to 0.1 s** for the statements being read elsewhere, and a statement as long for a commit, before
  `SQLITE_BUSY`, whatever `timeout` says: a statement is several round trips here, so without it a program with no
  `timeout` would meet `database is locked` far more often than in Node.
- **A failed file call is the error's `cause`**, which Node's errors do not have: SQLite says "disk I/O error" and no more.
- **A lock call the browser did not carry out**, for want of calls left or of time, is `SQLITE_BUSY` too: nothing is known of the lock then.
- **On Windows a file somebody else has open** (another realm, a virus scanner) is refused for a moment: the call is made again
  for up to a second, as SQLite's own Windows files do ([`../fs/while-held.ts`](../fs/while-held.ts)). After that a lock is
  `SQLITE_BUSY`, which `timeout` waits out, and any other call fails. [`tests/held-files.test.ts`](tests/held-files.test.ts)
  refuses each file call of a page's transaction in turn.
- **A page without the helper needs the database's name to commit**, since it renames a new file over it, which Windows refuses
  while anybody has the database open. It gives back what it holds for its own threads
  ([`../worker/named-files.ts`](../worker/named-files.ts)) and asks the site's other realms, programs' kernels among them
  ([`name-wanted.ts`](name-wanted.ts)): each closes the file at its next turn, and opens the one that has the name when it next
  uses it. A realm kept out by the page's lock closes it before it waits, and one that saw the count of replaced files move
  has it open under its lock only, so it need not hear anything. A realm that is in no transaction, has not learnt that yet and
  does not return to its event loop, or another program of the computer, keeps the name for as long as it has the file open:
  the page waits for a second, whatever `timeout` says, and the commit is then `SQLITE_BUSY`. The file is as it was; a `COMMIT`
  leaves its transaction open, to be asked for again or rolled back, and a statement by itself is undone
  ([`tests/page-commit-open.test.ts`](tests/page-commit-open.test.ts)). Nothing of this is done on Linux and macOS.
- **A realm killed while it holds a lock** keeps out those that were there with it until it is cleared. That happens on a
  turn of another realm's event loop after the dead one's Web Lock is seen to have come free, where both share a lock
  manager and the dead one had been met before; otherwise once its mark is 20 s old. A thread waiting in `timeout` gets no
  turn, so it waits for the 20 s. The dead realm's journal is then played back.
- **A program started again after it was killed** does not wait: a realm that begins learns which realms are there before its
  program runs ([`realm-presence.ts`](realm-presence.ts)), and one that began earlier and is not among them has ended. It
  still waits for the 20 s where it can ask nobody: where there are no Web Locks, and where the dead one was a page's (or
  a page's thread) and it is a child whose page does not use `node:sqlite`.
- **A holder silent for more than 20 s** in the middle of a transaction (a long synchronous computation, a computer that
  slept) may have its lock taken. It writes nothing after that: its statements fail with a disk I/O error, and the
  transaction is rolled back.
- **A page that waits in `timeout` for one of its own threads** answers the thread's file calls from inside the wait
  ([`tests/page-wait.test.ts`](tests/page-wait.test.ts)). A write of the thread's that was on its way when the page began
  to wait is the exception: its answer needs the page's event loop, so the page then waits its `timeout` out.
- **A page that waits in `timeout` for a program it runs itself** (`spawn` with `inPage`) waits for nothing: the page makes the
  program's file calls on turns of its event loop, the wait holds that, and most often a call of the program is on its way when
  it begins. The page gets `database is locked` once `timeout` is over; nothing is lost, and the program goes on then. The page's
  console says so after half a second of such waiting. Such a page opens the database in a `worker_threads.Worker`, starts the program without
  `inPage`, or sets no `timeout` and tries again from a timer.
- The folder is visible beside the database while a realm has it open.

**The write-ahead log** is a real file (`-wal`), and its index is regions of the engine's heap that the connections
to one database share, with SQLite's slot locks between them ([`wal-index.ts`](wal-index.ts)). A commit frame (a frame
header that gives the database's size) ends the commit, so the write that follows it flushes every open file, and a
lock released on the index flushes them again, at the end of a checkpoint: a commit is in the files when it returns
whatever `synchronous` says, and a crash at any file call leaves the commits before it
([`tests/wal.test.ts`](tests/wal.test.ts) cuts the log at every point of many commits and of a checkpoint). A database
a page holds whole has no write-ahead log: `journal_mode = wal` answers the mode it was in, and one that another program
keeps in that mode is refused by name.

SQLite wants the index in memory that every connection shares, which realms do not have here. Each realm has one of its
own, and the lock folder says when it is out of date:

1. A read transaction holds the realm's mark from its start to its end, and a write transaction holds `w`. Neither keeps the
   other out.
2. A realm that finds the sequence moved makes its index's header void, and SQLite then reads the log and makes the index
   again, as it does after a crash. A commit cut short fails the log's checksums: nobody reads it, and the next writer
   goes over it. A write begun on what is not the last commit any more is refused as in Node (`SQLITE_BUSY_SNAPSHOT`).
   The first write after a writer that was killed is told `SQLITE_BUSY` once, since the log is read again under the lock:
   with a `timeout` SQLite tries again by itself, and a program that sets none has to.
3. The log is copied into the database, or emptied, only by `w`'s holder, with PENDING written and no other realm reading.
   A checkpoint that meets a reader gives up without an error, as SQLite's does. SQLite asks for the same before it writes
   the log from its start again, and the log is emptied there, so the readers are let in at once.
   The file is emptied only where the index says so next. `wal_checkpoint(restart)` leaves the index counting every frame,
   so the file stays as it is: a commit after an emptied file would start past its end, where no other realm finds it.
4. A log of 32 frames or more that other realms have open is copied and emptied between two statements, where nobody
   reads it: each of them reads the whole log after a commit that is not its own.
5. The last connection removes the log only when no other realm has a mark in the folder. One that sleeps has one, however
   old, and comes back to the log it knew. So has one that was killed, until its mark is cleared: the last close then leaves
   the `-wal` file, as a crash does. The next opener reads it, and a copy of the database file alone lacks what is in it.

**The journal is durable before the database is touched.** The journal is a real file beside the database, so a crash
leaves a hot journal that the next open plays back; the tests replay a crash at every file call of a large commit and
check the result is the old state or the new one. Whatever `synchronous` says,
a journal's pending bytes are written before any byte of its database, and the database's before the journal stops
protecting them ([`tests/lock-threads.test.ts`](tests/lock-threads.test.ts) stops a thread in mid-commit). A file SQLite may create is opened `wx+` and
falls back to `r+`; a temporary file (a `VACUUM` copy or a sort that spills, under `pragma temp_store = file`) is a file in `os.tmpdir()`, removed on
close.

**A call the host refuses is not an answer.** A site's calls that name a path have a budget, and one refused for it is asked
again: for about 7 seconds in a thread or a child, for a minute on a page. After that it is an I/O error to SQLite, never
"no such file", which would leave a killed program's journal unread. Where the call only clears what a dead realm left, the
answer is `database is locked`.

**Three things cut round trips**, each safe because a file is written only under its database's lock:
[`buffered-file.ts`](buffered-file.ts) merges writes that continue where the last ended (SQLite writes a journal
record as three small writes) and flushes before any read, size, truncate, sync or close, and where a transaction
ends (SQLite unlocks the file, or announces the commit's second phase when it keeps its lock), so a commit is in
the file when it returns even with `pragma synchronous = off`. Its bytes stay pending until a write has
succeeded, and a failed flush is reported as a write error. It asks a file's size once;
and `vfs.ts` remembers what `xAccess` said about a path (a journal and a WAL are asked after before every
read transaction) while some file is open, forgetting it when the last one closes.

**Cost, in synchronous file calls** (each is a round trip to the page; [`tests/cost.test.ts`](tests/cost.test.ts)
holds the numbers):

| Statement | Calls on open handles | Calls that name a path |
|---|---|---|
| A `SELECT` on a warm cache | 4: the thread's byte (twice), `state`, the change counter | 0 |
| A `SELECT` on a cold cache | 7 | 0 |
| One committed `INSERT` (autocommit, default settings) | 18 | 5: `w` taken and given back, `readdir`, open and `rm` of the journal |
| The same in write-ahead mode | 10 | 2: `w` taken and given back |
| A `SELECT` on a warm cache in write-ahead mode | 3, and after another realm's commit the log, 256 KiB at a time | 0 |

Calls that name a path draw on a much smaller budget of the host's (100 a second after a burst of 200), so a thread
committing one row at a time without pause settles near 20 commits a second, or 50 in write-ahead mode. There the two
calls are the renames that take `w` and give it back: no call on an open handle can be won by one realm only, and `w`
kept between commits would refuse another realm's write while nobody writes. A transaction of many statements pays all
of this once, so batch inserts in `BEGIN` ... `COMMIT`. Opening a database also makes the lock folder, and closing its
last connection removes it.
`locking_mode = exclusive` skips the change check and keeps other connections out until this one closes, as in Node.

**`better-sqlite3` is reached by a bundler's alias, and not by a row of [`module-map.ts`](../module-map.ts).**
That table is the Node builtins: `module.builtinModules`, `isBuiltin`, a run-time `require` of a builtin and
the frozen list of Node's exports are all read from it, and a row for an npm package would make each of them
call that package a builtin. The bundler plugin names the package in a table of its own
(`PACKAGE_REPLACEMENTS` in [`../bundler/esbuild-plugin.ts`](../bundler/esbuild-plugin.ts)), so a port's
`import Database from 'better-sqlite3'` and `require('better-sqlite3')` both reach the adapter, and a
build of another tool writes one alias.

**The adapter shapes every row and binds every value itself**, because `better-sqlite3` and `node:sqlite` differ
where an app would notice. The inner statement always reads integers as bigints and rows as arrays; the adapter
returns a number for an integer beyond 2^53 with the precision loss `better-sqlite3` has, and a bigint only
under `safeIntegers`. A JavaScript integer that fits 32 bits binds as INTEGER and every other number as REAL
(`node:sqlite` binds every number as REAL, which changes `typeof(?)` and a `LIMIT ?` over an untyped value), a
boolean is a `TypeError`, and `undefined` is NULL. A parameter is found by its declared name, read through
`statementTraits` in [`statement.ts`](statement.ts): a bare `?` takes the next positional value, `?NNN` the
value at that number, and `@name`, `:name` and `$name` the object's bare key, with `better-sqlite3`'s
`RangeError` for too few, too many or a missing one. A `PRAGMA` statement counts as returning data even when
it has no columns, so `pragma('user_version = 3')` returns `[]` as it does there.

**The package's own `sqlite3_bind_text` wrapper is not used**: in this release it throws for every string (it
reads an undefined variable), so [`statement.ts`](statement.ts) allocates and binds through the engine's raw exports.
The same file binds a JavaScript number as REAL and a `bigint` as INTEGER, as Node does.

**A statement and a database are closed when they are collected**, through a `FinalizationRegistry` over state held
apart from the object, so an app that prepares a statement per call (a chat store inserts one per message)
does not leak engine memory. Closing a database finalizes its statements, and one used afterwards says so with
Node's `ERR_INVALID_STATE`.

**A function is registered through the package's `sqlite3_create_function_v2`, with no change to the engine.** The
package's WebAssembly already exports it, the `sqlite3_value_*` readers and the `sqlite3_result_*` writers, and
installs a JavaScript callback in the module's function table, removing it when SQLite destroys the function.
[`functions.ts`](functions.ts) calls the raw exports, as `statement.ts` does for binding, so a value's mapping is
ours and not the package's. A callback must never throw into WebAssembly, so it catches the exception, keeps it on
the connection and fails the SQL call with a generic error; the statement call that sees that failure
(`failureOf` in [`statement.ts`](statement.ts)) throws the kept exception instead of the engine's error, which is
what Node and `better-sqlite3` do. Node and `better-sqlite3` differ in what they do with a result SQLite cannot
store (a SQL error, a `TypeError`) and in how an INTEGER argument arrives, so the two entry points pass `functions.ts`
their own rule for each. An empty buffer is an empty BLOB in both: Node stores NULL or an empty BLOB for it, depending on
where the engine put the buffer.

**`backup` writes a copy beside the destination and renames it over, because the engine has no online backup API.** The
same copy serves `better-sqlite3`'s `Database#backup` and the module's `backup(sourceDb, path, options)`
([`backup-copy.ts`](backup-copy.ts) holds it; each entry point keeps its own checks and errors). The module's `backup`
checks its arguments at the call, in Node's order, and answers a Promise of the pages written: the page count of the copy,
which is compacted, so it can be smaller than the source's and than Node's (the engine's pages are 8 KiB where Node's are
4 KiB, so counts past a few pages differ anyway). Nothing runs inside the call. The copy is made when the code that
called `backup` has run to its end, so a write made right after the call is in it, as in Node (a connection closed first
makes its copy as it closes); `progress` runs in a later task, and the copy replaces the destination in a task after that,
so the Promise settles after the call has returned. `progress` is called only when the source has more pages than `rate`
(100 when none is given; a `rate` below 1 copies all at once), and then once, with the counts of Node's first call,
`{ totalPages, remainingPages: totalPages - rate }`, where Node calls it after every step of `rate` pages; a callback
that throws leaves the destination as it was. A destination of `:memory:`, the empty name or the `temp` schema is a database that vanishes, so nothing is
written and the source's page count is answered. A destination that is a file is opened as a database through the VFS
before anything is written, so SQLite plays back a hot journal it left, replays and checkpoints a log it left, and refuses
bytes that are not a database with `file is not a database` (error 26) as Node does, leaving the file as it was; the copy
then replaces it whole, with no journal or log left beside it to play onto the copy. `rate` is checked and read only for
`progress` (Node never finishes with a `rate` of 0; this module does). The copy of a file database needs the
synchronous file calls: on the page, `backup` to a file rejects with the refusal `new DatabaseSync('<path>')` gives.
The package's build exports none of `sqlite3_backup_init`, `_step` and `_finish`. For a database in a file the copy is
`VACUUM INTO`, which gives the guarantee a database the app holds open needs: a consistent snapshot of what was
committed when it ran, written through the VFS of the open database, so a destination outside the app's files is
refused as any other path is. A database in memory, which that VFS does not serve, is written from the engine's export
of it. The copy goes to a file beside `destination` and is renamed over it, so a failure leaves `destination` as it
was and a reader never sees half a file. It differs from SQLite's backup in three ways: it does not start inside a
transaction, it runs to the end in one step with no chance for other work between pages (a write made while Node's copy
runs is carried into it, and one made here after the copy step is not), and a file's copy is compacted
(free pages are not carried over) while keeping the page size, `user_version` and `application_id`. It refuses a
destination that is a database any connection of the app has open (the main one and every attached one) or its journal,
and the `-wal` or `-shm` of one with `file is not a database`, as Node does for a log that exists (Node writes the copy
there when no such file exists: a stray log that SQLite then reads as the database's).

**A database from bytes is `sqlite3_deserialize` into the `main` schema of an in-memory connection, and `serialize` is
the export that `backup` already used for a database in memory.** The bytes are copied into memory the engine allocates
with `sqlite3_malloc` and the engine owns that copy (`SQLITE_DESERIALIZE_FREEONCLOSE`: it frees it when the connection
closes, and also when it refuses it), so nothing outlives the database and the caller's buffer is neither kept nor
written through. A writable database is `RESIZEABLE`, so it can grow past the bytes it was given; a `readonly` one is
`READONLY` instead. The engine's in-memory storage is the only place the database lives: opening from bytes calls no
file function of the app's files, which [`tests/better-sqlite3-image.test.ts`](tests/better-sqlite3-image.test.ts)
checks by recording every call. SQLite does not validate the bytes when it takes them, which is why a non-database
fails at the first statement. The package's export carries the 64-bit sizes as numbers, so an image beyond 2^53 bytes
cannot be named; the engine's own limit on a database in memory (1 GiB) is reached first.

## On the page

A page's synchronous channel has only calls by path, so the database's files there are the page's open files
([`../fs/README.md`](../fs/README.md), "Descriptors on the page"), wrapped by
[`page-database-files.ts`](page-database-files.ts). A forked child or a thread does not use this.

- **With the synchronous helper** a database and its rollback journal are open files. Each write is posted to the
  helper at once, in order; a sync waits, and so does a journal before it stops protecting its database, whatever
  `synchronous` says, so a write that failed stops the commit. A page killed in mid-commit leaves a prefix of what it
  posted, which the next open rolls back.
- **Without the helper** (none is running yet, or the page has no child host) a database of 2 MiB or less is held
  whole and its journal stays in memory. Each commit is written to `<database>.orivon-shim-commit` and renamed over
  the database, so a crash leaves the old file or the new one; on Windows section Locks says what it needs for that. A journal left on disk is read and rolled back. Growing
  past 2 MiB is SQLite's "database or disk is full"; opening a larger database is refused by name.
- **A commit that spans attached databases** is atomic with the helper, and each file on its own without it.
- **Temporary files** (a `VACUUM` copy, a sort that spills) stay in the page's memory.
- **A thread opens its file again after such a commit**, since its handle is then on the file that was replaced (section
  Locks, 6).
- **A reload or a closed tab** lets the page's lock folder go after its posted writes are settled. A page that is
  killed leaves the folder: the next start takes it over at once, a realm that was there with it once its beat is 20 s old.
- **The helper dying** in the middle of a commit is noticed after a minute, during which the page does not respond.
  The commit then fails, since its lock may be another realm's by then, and the journal is played back.

**Cost on a page**, 100-byte rows, in the unit harness (a real folder, the helper in a thread), not in a browser:

| | 1000 inserts, each its own transaction | 10 000 rows in one transaction | Channel calls a transaction |
|---|---|---|---|
| With the helper | 19 s | 0.14 s | 11 |
| Without the helper | 0.4 s | 0.08 s | 3 |

The page's budget of 200 calls in a burst and 100 a second is what a browser adds: with it, 100 such inserts took 9 s
with the helper and 1.3 s without. A program that writes many rows on a page batches them in `BEGIN` ... `COMMIT`.
