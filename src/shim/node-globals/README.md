# node-globals

What Node has on `globalThis` and a page lacks, for a program that never imports the module. Nothing here is loaded in a
bundle that does not name it: `bundler/named-features.ts` adds an import of one of these files to a source file of the
app, or of a package it installed, that names the member, and `bundler/global-bindings.ts` binds `CompressionStream`
and `DecompressionStream` in a file that names them and `brotli`.

| File | Adds |
|---|---|
| `ports.ts`, `port-members.ts` | `on`, `once`, `off`, `addListener`, `removeListener`, `removeAllListeners`, `emit`, `eventNames`, `listenerCount`, `setMaxListeners`, `getMaxListeners`, `ref`, `unref`, `hasRef` on `MessagePort`; `ref`, `unref` on `BroadcastChannel` |
| `stream-from.ts` | `ReadableStream.from` |
| `compression.ts` | a `CompressionStream` and a `DecompressionStream` that also take `'brotli'` |
| `timer-promises.ts` | `util.promisify.custom` on `setTimeout` and `setImmediate` |
| `performance.ts`, `console.ts` | the members `perf_hooks` and `console` put on the globals |

A member is added only where it is missing, not enumerable unless Node's is one a wrapper must copy, and no global
object is replaced. It may depend on `../polyfills/`, `../arg-errors.ts` and `../node-errors.ts`.

What Node has and these do not add:

- A port's own `close` event, and `close(callback)`, reach a port only once a `close` listener was added to it. The
  other end hears `close` only where the engine fires it (Chromium's MessagePortCloseEvent).
- A listener added with `addEventListener` does not start a port and `listenerCount` does not count it.
- A `'message'` listener runs in no async context.
