# `src/shim/cluster/`: Node's `cluster`

**What lives here.** The `cluster` module target ([`../module-map.ts`](../module-map.ts)), a port of
Node's `internal/cluster/*` over [`../child-process/`](../child-process/)'s `fork`. Durable: no
Electron API. Heavy: `index.ts` registers the module with `registerBuiltin`, so it is built only
when an app imports it, and evaluating it does nothing in a page.

| File | What it is |
|---|---|
| `cluster.ts` | Picks the role as Node's `lib/cluster.js` does: a process whose `env` holds `NODE_UNIQUE_ID` is a worker, any other the primary. |
| `primary.ts` | `fork`, `setupPrimary`, `disconnect`, `workers`, `settings`, `schedulingPolicy`, the worker table and the `NODE_CLUSTER` messages a worker sends (`online`, `queryServer`, `listening`, `close`, `exitedAfterDisconnect`). |
| `child.ts` | A worker's half: `_setupWorker`, the `Worker` that stands for the worker itself, and the function it registers on [`../net/cluster-hook.ts`](../net/cluster-hook.ts) so `net.Server#listen` asks the primary for the port. |
| `worker.ts` | The `Worker` class, as Node's: `id`, `process`, `state`, `send`, `kill`, `disconnect`, `isConnected`, `isDead`. |
| `utils.ts` | The intercom both sides share: internal messages (`cmd: 'NODE_CLUSTER'`), sequence numbers and acknowledgements. |
| `relay.ts`, `relay-link.ts`, `relay-socket.ts` | Sharing a listening port without handles. |

**Sharing a port.** A page has no handles to pass, and `fork`'s IPC does not transfer a
`MessagePort`. The primary listens for real, through the shim's `net`; each accepted connection
gets a link of its own, a channel of the app ([`../origin-channel.ts`](../origin-channel.ts), which reaches a worker the browser runs apart from the
page) named with random bytes and the connection's number (every context of the origin that opens a name hears its frames, so only the two ends may
know it), with a credit window so a slow reader holds the sender back (an end, and a close without a reset, go behind the bytes still waiting for room); a worker's `net.Server` emits `connection` with a `net.Socket`
whose bytes ride that link. The worker is picked round robin (`SCHED_RR`) or by fewest open
connections (`SCHED_NONE`: the system's own choice has no counterpart here). A relayed socket has no
`_handle`, and the primary holds the connection's descriptor, not the worker. A worker that closes a
connection without a reset leaves the primary's socket to send what the worker wrote first, then release the descriptor. A
client that takes none of it for 30 s (`linger.ts`) loses what is unsent, and the connection is released. A datagram or a
unix-socket listener is not shared.

**A worker sets itself up when its `cluster` module is evaluated.** Node does it at start-up, whatever the program imports; a
forked Worker has no start-up of the cluster's own, so a worker module imports `cluster` before it listens (its entry file does, when the
primary and the worker are one file). A `net.Server#listen` in a process that has `NODE_UNIQUE_ID` and no cluster module refuses by name and
says so; `{ exclusive: true }` listens for the worker alone, as in Node.

**`exec`.** `fork()` starts `settings.exec`, by default `process.argv[1]`, as a Worker of the
app's own origin. A page's `process.argv` is empty until the host or the app sets it, so a default
`exec` that is missing refuses by name with the one line that fixes it,
`setupPrimary({ exec: '/worker.js' })`.

**What it depends on.** [`../child-process/`](../child-process/) (`fork`, `ChildProcess`),
[`../net/`](../net/) (`Server`, `Socket`, the hook), `../node-errors.ts`, `../errors.ts`,
`../arg-errors.ts`, `../polyfills/cjs-builtins.ts`, `../polyfills/module-proxy.ts`, `events`.

**What it must never import.** `electron`, [`../../contracts/`](../../contracts/) beyond types, or
anything under [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).
[`../net/`](../net/) and [`../child-process/`](../child-process/) never import this folder: the
seams are `net/cluster-hook.ts` and `child-process`'s `internalMessage` event, which a `NODE_`
message takes instead of `message`, as in Node.
