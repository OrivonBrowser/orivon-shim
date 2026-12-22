# `src/shim/tls-engine/`: Node's TLS over OpenSSL in WebAssembly

**What lives here.** The TLS the shim runs itself: OpenSSL's `libssl` and `libcrypto`, the release Node 24.11.1
embeds, with [`glue.c`](glue.c), built by [`../../../scripts/build-openssl-engine.ts`](../../../scripts/build-openssl-engine.ts)
into `engine-wasm.generated.ts`; and the JavaScript over it. `engine.ts` loads the module and holds its memory,
`context.ts` configures an `SSL_CTX` from a `SecureContext`, `connection.ts` drives one connection over a
`transport.ts` (an `orivon.net` handle or any Node duplex), `dial.ts` makes Node's checks around the handshake,
`listener.ts` holds a server's contexts and `route.ts` says which connections come here.

**What it depends on.** [`../net/`](../net/) (the contexts, the identity check, the trust anchors, the error words),
[`../../contracts/`](../../contracts/) and the shim's error and retry helpers. `net/tls.ts` and `http/https-server.ts`
use it.

**What it must never import.** `electron`, or anything of the browser: it reaches the network only through
`orivon.net.connect` and `listen`, or through the stream it is handed.

## Design notes

**Two routes.** `tls.connect` and `tls.createServer` use the browser's TLS (`connectSecure`, `listenSecure`) for
what it honours exactly, and this engine for the rest: it is slower, and a client on it needs `net.tcp.connect` for
the host, a server `net.tcp.listen` for the port. The engine never checks less than Node: it verifies the chain
against Node's root certificates or the caller's `ca`, the name with `checkServerIdentity`, and
`rejectUnauthorized` is true unless the caller says otherwise.

**The engine loads when the first such connection is made**, always asynchronously. The module is carried in the
bundle of any app that imports `tls` or `https`.

**Callbacks OpenSSL cannot wait for** (`SNICallback`, `resumeSession`, `OCSPRequest`) run while the handshake is
stopped at the client's hello.

Rebuild after a change to `glue.c` or the build script:
`ORIVON_WRITE_OPENSSL_ENGINE=1 WASI_SDK_PATH=... npx vitest run src/shim/tls-engine/tests/engine-wasm.test.ts`.
OpenSSL is Apache-2.0: [`LICENSE.openssl`](LICENSE.openssl).
