# http2

Node's `http2` over the shim's sockets. The module itself is `../polyfills/http2.ts`.

| File | What it is |
|---|---|
| `core.js`, `compat.js`, `util.js` | Node 24.11.1's `lib/internal/http2`, with the module plumbing replaced |
| `binding.ts` | The `Http2Session` and `Http2Stream` handles those files drive (what `src/node_http2.cc` is in Node) |
| `turns.ts` | The callbacks of one read, delivered one to a turn of the loop, as `MakeCallback` separates them in Node |
| `header-text.ts` | The strings of header fields, one for each field of the HPACK table a peer refers to again |
| `frames-out.ts` | How each frame is written to the socket: in parts, or one buffer for a socket of `net`'s |
| `resources.ts` | The `async_hooks` resources of `http2`, under Node's names |
| `internals.ts`, `errors.ts` | The internals of Node the three files require |
| `engine.ts`, `engine-wasm.generated.ts`, `glue.c` | nghttp2 1.66.0, the version Node embeds, compiled to WebAssembly |

A session reads and writes its socket (`net.Socket`, `tls.TLSSocket`, or any `Duplex` given to `createConnection`), so what
reaches the network is what those sockets may reach. Nothing here imports the browser or its broker.

A page cannot run its microtasks between two callbacks of one call, so `binding.ts` queues them (`turns.ts`): the socket is
not read, and nothing is written, until the queue is delivered. A stream's callbacks run in the context it was made in.
A session nghttp2 ends on its own (a frame over the size limit, a header block that does not decompress) closes its
socket, which Node 24 leaves open.

A session records Node's `http2` performance entries
(`../polyfills/perf-entries.ts`).

The three `.js` files are not type-checked. A change to them follows Node's source: what differs from it is said at the top of
`core.js`.

After a change to `glue.c` or `scripts/build-nghttp2-engine.ts`, rebuild the engine:

    ORIVON_WRITE_NGHTTP2_ENGINE=1 WASI_SDK_PATH=<wasi-sdk> npx vitest run src/shim/http2/tests/engine-wasm.test.ts
