# `src/shim/inspector/`: Node's `inspector` and `inspector/promises`

**What lives here.** The `inspector` and `inspector/promises` module targets
([`../module-map.ts`](../module-map.ts)). A page has no debugger to attach to, so the module is an
emulation of the one thing an app calls it for: a `Session` that connects to the page itself and
answers a short list of protocol methods. Durable: no Electron API. Heavy: both modules register
with `registerBuiltin` and do nothing at evaluation.

| File | What it is |
|---|---|
| `session.ts` | `Session`, an `EventEmitter`: `connect`, `connectToMainThread` (`ERR_INSPECTOR_NOT_WORKER` on a main thread), `disconnect`, `post(method, params, callback)`. The callback runs synchronously, as Node's does, and parameters and results cross a JSON round trip. |
| `backend.ts` | What a connection answers: `Runtime.evaluate` (indirect eval, with `awaitPromise` and `returnByValue`), `Runtime.enable`, `Runtime.disable`, `Runtime.getHeapUsage`, `Network.enable`, `Network.disable`. Any other method fails `ERR_INSPECTOR_COMMAND` with `-32601`, as the engine does for an unknown one. Also delivers notifications to the connections that enabled a domain. |
| `remote-object.ts` | The `RemoteObject` shapes `Runtime.evaluate` returns, and `ProtocolError`. |
| `console.ts` | `inspector.console`: every call also reaches the `Runtime.consoleAPICalled` of a connected `Session` that enabled `Runtime`. |
| `index.ts` | The module: `open` (refused by name), `close`, `url`, `waitForDebugger`, `Network`, `NetworkResources`, `Session`, `console`. |
| `promises.ts` | `Session` with a promise-returning `post`, as `lib/inspector/promises.js`. |

**`open()` is refused.** A debugging port would hand the page to whoever connects to it. The
other names that Node answers with no inspector open answer the same here (`url()` is
`undefined`, `close()` does nothing, `waitForDebugger()` throws `ERR_INSPECTOR_NOT_ACTIVE`).

**`Runtime.evaluate` is indirect eval and nothing more.** No other module may use a `Session` to
implement anything.

**What it depends on.** `../node-errors.ts`, `../errors.ts`, `../arg-errors.ts`,
`../polyfills/cjs-builtins.ts`, `../polyfills/module-proxy.ts`, `../polyfills/worker-threads.ts`
(`isMainThread`), `events`, `util` (`promisify`).

**What it must never import.** `electron`, [`../../contracts/`](../../contracts/) beyond types,
anything under [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker),
or any other module that is not a polyfill of Node's own.
