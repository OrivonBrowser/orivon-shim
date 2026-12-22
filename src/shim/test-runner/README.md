# `src/shim/test-runner/`: Node's `node:test`

**What lives here.** The `test` and `test/reporters` module targets ([`../module-map.ts`](../module-map.ts), `prefixOnly`
rows: only `node:test` and `node:test/reporters` resolve here, the bare names are other npm packages). It is a port of Node
24.11.1's `lib/internal/test_runner`: the tests, suites and hooks of an app's own test files, run in the page, reporting to
`process.stdout` through the `spec` reporter. Durable: plain JavaScript over the shim's `async_hooks`, `stream`, `timers`,
`util` and `assert`, no Electron API.

| File | Holds |
|---|---|
| `harness.ts` | The root test, `test`, `suite`, the four hooks, the build phase, and `createHarness()`: a fresh root per call |
| `test.ts` | `Test`, `Suite`, `TestHook`, `TestContext`, `SuiteContext` and `t.plan` |
| `tests-stream.ts` | The event stream (`test:start`, `test:pass`, `test:fail`, `test:plan`, `test:diagnostic`, ...) |
| `options.ts`, `flags.ts`, `load.ts` | What a run is configured with and how events reach a reporter and its destination; the `--test-*` flags read from `process.execArgv` and `NODE_OPTIONS`; loading a module an option names |
| `runner.ts`, `file-test.ts`, `file-child.ts`, `file-wire.ts` | `run()`: a `worker_threads` thread per file (or the files in the page under `isolation: 'none'`), the test that stands for a file, the thread's side, and errors across the thread |
| `mock-module.ts` | `mock.module`, over the shim's module loader |
| `utils.ts`, `constants.ts`, `errors.ts`, `validators.ts`, `caller-location.ts`, `colors.ts`, `coverage-report.ts` | The helpers Node keeps in `internal/*`: `once`, the failure types, `ERR_TEST_FAILURE`, argument checks worded as Node words them, where a test was declared, colour depth, the coverage text |
| `assert.ts` | `t.assert` and `assert.register` |
| `snapshot.ts`, `snapshot-file.ts` | `snapshot`: `t.assert.snapshot`, `t.assert.fileSnapshot`, `setDefaultSnapshotSerializers`, `setResolveSnapshotPath`, and the reader of a snapshot file |
| `mock.ts`, `mock-timers.ts`, `priority-queue.ts` | `mock`: the `MockTracker` of `node:test` (`fn`, `method`, `getter`, `setter`, `property`, `reset`, `restoreAll`, `timers`, and `module` when the module mocks flag is set), `MockTimers` and the heap it keeps its timers in |
| `real-timers.ts` | The page's `setTimeout` and `clearTimeout` as they were when the runner loaded, which the runner's own timers use |
| `reporters/` | `spec`, `dot`, `tap`, `junit`, `lcov` and the `node:test/reporters` module |

**What it depends on.** [`../polyfills/util.ts`](../polyfills/util.ts), [`../polyfills/assert.ts`](../polyfills/assert.ts),
[`../polyfills/async-hooks.ts`](../polyfills/async-hooks.ts), [`../polyfills/timers.ts`](../polyfills/timers.ts), [`../polyfills/timers-promises.ts`](../polyfills/timers-promises.ts), `stream`, `os`,
`url`, `path/posix` and [`../node-errors.ts`](../node-errors.ts), [`../arg-errors.ts`](../arg-errors.ts),
[`../errors.ts`](../errors.ts), [`../pin-names.ts`](../pin-names.ts). **What it must never import.** `child_process` (`run()` uses a
`worker_threads` thread per file, since a page has no processes), `electron`, or Orivon's [`src/broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).

## Design notes

**The root and every listener are made the first time a test is declared.** The shared runtime evaluates every module of a
build as the app starts, so evaluating `node:test` only defines functions, the `mock` tracker (empty until a mock is made) and the `snapshot` object, which `import { mock, snapshot }` takes by name. `harness.ts`'s `bootstrap` makes the root, the
reporters and the `process` listeners on the first call of `test()`, `describe()`, `it()` or a hook, as Node's `getGlobalRoot` does.
`createHarness(options)` builds the same machinery around a root of its own, which is how the unit tests run a suite without
touching the module's singleton or `process`.

**A run ends when nothing is left to wait for.** Node ends a run on `beforeExit`, when its event loop is empty. A page's never
is, so the root ends the run once every declared test has reported and no timer, immediate or handle that
`process.getActiveResourcesInfo()` lists has appeared since the first test (and on `beforeExit`, where the runtime emits it). On a
page a timer or immediate made outside every test is the app's own and does not hold the run, whenever it was made. A
`fetch` or a promise no test waits on does not hold the run. A test that waits on one that never settles holds it, where
Node cancels the test: a page cannot tell that nothing is left to settle it.

**What a page's `process` is, for a run.** `process.argv` and `process.execArgv` are empty, so the root has no location and no entry
file, `spec` lists the failed tests with the summary, and a snapshot file needs `setResolveSnapshotPath`. `process.stdout` is a stream
over the console: every write is one console line (the `dot` reporter's dots arrive one per line), it has no `columns` or
`getColorDepth`, and a reporter colours its output only when `FORCE_COLOR` is set in `process.env`. The page's `process` emits neither
`exit` nor `beforeExit`, and `os.hostname()` answers the page's host, which `junit` writes as `hostname`. These are what a page is,
not gaps the runner waits on to close.

**Following an `await`.** Node finds the test a call belongs to by the async id of the code that made it. A build through the
plugin rewrites an app's async functions when the app imports `node:test`, so a `test()` made after an `await` belongs to its
test, as in Node. A file loaded at run time gets the same rewrite (`../polyfills/module-carry.ts`). `t.test(...)` and
`t.before(...)` name their test and are not affected. An error is first looked up in the context the carrier recorded for it
(`$oc$.inFailureFrame`), then by the rule below.

**An error a running test leaves behind fails the test.** Node finds the test an `uncaughtException` or `unhandledRejection`
belongs to by the async id it was raised under. A page raises neither on `process`: what a timer throws and what a promise
leaves unhandled are its `error` and `unhandledrejection` events, so `harness.ts` listens to both from the first test to the end
of the run (`pageEvents` of `createHarness` names another target, or `false` for none; a throw from `process.nextTick` or
`setImmediate` reaches the `process` listener the shim calls, and is charged by the same rule). The page reports a timer's throw once
its callback has returned, so the harness's async hook keeps the test that callback belongs to until the next microtask:
the error fails that test with `uncaughtException`, or is a diagnostic of the run when the test has ended, as in Node. An error with
no such callback behind it, and every rejection (a native promise reports no async id), is charged to the test that is running when
the event comes: the innermost one, and a diagnostic naming none when several run at once. The handlers never cancel or stop an event: the console and the app's own
handlers still see the error. The listeners come off when the run ends, so an error that comes after it reaches the page alone.

**The command line is `process.execArgv` and `NODE_OPTIONS`.** `flags.ts` reads the `--test-*` flags there, so an app or a
build sets them; `createHarness()` takes the same as options and reads none. `run()` refuses `watch` and `coverage` by name. Its
thread's output comes back as `test:stdout` and `test:stderr`; of its `execArgv`, the `--test-*` flags and `--import` act. `mock.module`
replaces what the run-time loader serves (`require`, `import()` of a file), not an `import` a bundle already linked. Source maps
and rerunning failures are not built.

**A snapshot file is read as data, over the shim's `fs`.** Node runs the file as a script in a second realm and takes what it
assigned to `exports`. A page has no second realm, and running a file from disk in the page itself would need `'unsafe-eval'` and
give the file the page's authority, so `snapshot-file.ts` reads the file as text: assignments of text to `exports[<text>]`
with every JavaScript escape and comment, and `exports = <value>` (which Node calls malformed). Another statement is a
`SyntaxError`, the `cause` of the read error. `snapshot.ts` keeps one map of assertions for every run, as Node does
(`assert.register` adds to it), so the two snapshot assertions find their run's manager by the test context they are called
on, and a harness made by `createHarness` has a manager of its own. `process.argv[1]` names the test file, so with the page's
empty `argv` a snapshot file needs `setResolveSnapshotPath`; a run writes snapshots when `updateSnapshots` is set or
`process.execArgv` holds `--test-update-snapshots` as the run starts.

**Names are pinned as strings.** A bundler renames a top-level binding that collides with another module's (`test` becomes
`test2`) and a minifier renames every one, so `utils.ts`'s `pinName` gives each function and class an app can reach (`test`
and its aliases, `run`, `register`, the mock classes, the two `snapshot` functions, the reporters, the contexts) Node's `.name`
as the value of the property, which neither touches. `tests/bundled-names.test.ts` bundles both modules plain and minified
through the plugin and holds every name to Node's.

**`getCallerLocation` reads the stack text.** Node reads the call stack in C++; here the frame text of an `Error` is parsed, so a
test's `file`, `line` and `column` are those of the engine's own frames (a bundle's URL in a page). A frame of code made by
`eval` or `new Function` has no file, and the test has no location, as in Node. A report prints a path relative to the working
directory and a URL as it stands (`utils.ts`'s `reportedFile`): `path/posix.relative` of a URL loses a slash of its scheme.

**`mock.timers` replaces members of the page and of two modules, and the runner keeps real time.** `enable()` assigns the mock
functions to `globalThis` (`setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`, `setImmediate`, `clearImmediate`, `Date`)
and to the members of `timers` and `timers/promises` that carry the same names, and remembers what each held, so `reset()`
puts the members back by assignment, and removes one that did not exist before. The runner's own timers (a test's timeout,
`t.waitFor`, the tick that ends a run) call `real-timers.ts`, never the page's current functions, so a test that mocks time does
not stop its own timeout. `scheduler.wait` and `timers/promises.setInterval` are replaced only where `timers/promises` has them.

**The module's `mock` is reset when the run ends.** A test's `t.mock` is reset when the test ends. `node:test`'s own `mock` is not,
in Node, since the process exits where the run does; a page keeps running, and a test that throws before its `mock.timers.reset()`
would leave `setTimeout` mocked for the page's life. `index.ts` registers a reset with the default harness (`onDefaultRunEnd`), which
calls it from the root's end (`afterRun` of `createHarness`), before the async hook's timer wrappers come off so they go with it.
