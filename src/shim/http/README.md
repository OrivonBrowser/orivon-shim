# `src/shim/http/`: `http` and `https` over a real `net.Socket`

**What lives here.** Node's `http` client and server.

- **Client** ([`client.ts`](client.ts) `ClientRequest` and the `request`/`get` factory, [`client-socket.ts`](client-socket.ts)
  what happens on its socket, [`agent.ts`](agent.ts) and [`https-agent.ts`](https-agent.ts) the pools,
  [`proxy.ts`](proxy.ts) the `proxyEnv` option, [`options.ts`](options.ts) the argument forms,
  [`https.ts`](https.ts)): Node's `_http_client`, `_http_agent` and `https.Agent` ported, over a `net.Socket` (a
  `TLSSocket` for `https`) and llhttp ([`../llhttp/`](../llhttp/)).
- **Server** ([`server.ts`](server.ts), [`server-connection.ts`](server-connection.ts),
  [`server-response.ts`](server-response.ts), [`outgoing-message.ts`](outgoing-message.ts)):
  `http.createServer` over `net.Server`, hence over `orivon.net.listen`. [`https-server.ts`](https-server.ts)
  is the same server over `../net/tls.ts`'s secure listener, hence over `orivon.net.listenSecure`.
- **WebSocket** ([`websocket.ts`](websocket.ts), with [`websocket-frames.ts`](websocket-frames.ts) the RFC 6455
  framing, [`websocket-protocol.ts`](websocket-protocol.ts) the handshake and the arguments, and
  [`websocket-events.ts`](websocket-events.ts) the event classes): `http.WebSocket`, `http.CloseEvent` and
  `http.MessageEvent`, over the client above.
- **Shared** ([`parser.ts`](parser.ts) the message framing, [`request-parser.ts`](request-parser.ts)
  the request head, [`message.ts`](message.ts) `IncomingMessage`, [`headers.ts`](headers.ts),
  [`header-validation.ts`](header-validation.ts), [`status-codes.ts`](status-codes.ts)).

**Why the server exists.** Node apps commonly run a small HTTP server of their own on loopback, to
serve pages or an API to themselves, and a ported one cannot run without `http.createServer`.

**Connections.** A request asks its agent for a socket (`agent.addRequest`), so an agent that overrides `addRequest`,
`createSocket` or `createConnection`, a proxy agent among them, decides where it goes. The global agents keep
connections alive (`keepAlive`, 5 s idle), as Node 24's do. `socket.ref()` and `socket.unref()` do nothing. `https`
connects with `tls.connect`, so a TLS option it cannot honour fails the request by name; TLS over an existing socket is
not available, so a proxy tunnel for an `https` request fails and the request is never sent straight out. No session is
resumed and no `'keylog'` or `'session'` event comes.

**What it depends on.** [`../../contracts/`](../../contracts/), [`../errors.ts`](../errors.ts),
[`../node-errors.ts`](../node-errors.ts),
[`../arg-errors.ts`](../arg-errors.ts), [`../llhttp/`](../llhttp/), [`../polyfills/async-resource.ts`](../polyfills/async-resource.ts), [`../unimplemented.ts`](../unimplemented.ts),
[`../stream-bytes.ts`](../stream-bytes.ts), [`../uncaught.ts`](../uncaught.ts) and [`../net/`](../net/).

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README's "What it must never import".

## What the server does, and what it only stores

| Built | Notes |
|---|---|
| `createServer([options][, listener])`, `new Server()`, `listen` (the forms `net.Server` has), `close`, `address`, `listening`, `getConnections`, `closeIdleConnections`, `closeAllConnections`, `setTimeout` | A `Server` is a `net.Server`. |
| Events `request`, `connection`, `listening`, `close`, `error`, `clientError`, `checkContinue`, `checkExpectation`, `upgrade`, `connect`, `timeout` | An `upgrade` request with no listener is an ordinary request; a `CONNECT` with no listener is closed. |
| Request: `IncomingMessage` with `method`, `url`, `headers` (Node's joining rules), `rawHeaders`, `headersDistinct`, `trailers`, `httpVersion`, `socket`, `complete`, `aborted` and a body with backpressure | `Content-Length` and chunked bodies. |
| Response: `ServerResponse`, `OutgoingMessage`, `writeHead` (every overload), the header methods, `write`, `end`, `flushHeaders`, `addTrailers`, `writeContinue`, `writeProcessing`, `writeEarlyHints`, `'finish'`, `'close'`, `'drain'` | Framing, `Date`, `Connection` and `Keep-Alive` follow Node's rules. |
| Options `IncomingMessage`, `ServerResponse`, `keepAliveTimeout`, `headersTimeout`, `requestTimeout`, `timeout`, `requireHostHeader`, `maxHeaderSize`, `noDelay`, `keepAlive` | Applied. |
| `http.STATUS_CODES`, `METHODS`, `maxHeaderSize`, `validateHeaderName`, `validateHeaderValue` | |
| **Stored only:** `maxHeadersCount`, `maxRequestsPerSocket`, `connectionsCheckingInterval`, `insecureHTTPParser`, `joinDuplicateHeaders`, `highWaterMark` and the other options Node lists | No behaviour hangs on them: no header count or per-connection request cap is applied, and the timeouts below run on their own timers instead of a periodic sweep. |
| `https.createServer([options][, listener])`, `new https.Server()` | The same server over `orivon.net.listenSecure`: its sockets are `TLSSocket`s, so `req.socket.encrypted` is `true`. The TLS options, and those it refuses by name, are in [`../net/README.md`](../net/README.md). |
| `http.setMaxIdleHTTPParsers(max)` | Checks `max` as Node does and changes nothing: there is no pool of parsers. |
| `http._connectionListener` ([`foreign-server.ts`](foreign-server.ts) for an emitter that is no `http.Server`) | Serves HTTP on any duplex stream for the object it is called on, which is what `mitm` and `httpolyglot` do. A `Server` listens to `'connection'` with it. |
| **Not built:** `Server[Symbol.asyncDispose]` | Absent. |

## Design notes

**A connection answers one request at a time** ([`server-connection.ts`](server-connection.ts)).
Bytes a pipelining client sends behind a request wait, and the socket is paused once they pass 64
KiB, until the response has finished. A response that finishes before its request body was read
throws the rest of the body away, so the next request is reached; a `Connection: close` response
does not wait for it.

**Node's answer to a client's FIN is kept.** Node does not hold a half-open connection: a request
still waiting for its response is aborted (`'aborted'`, then `'close'` on both objects) and the
connection ends, and a request cut off part-way goes through `clientError` (400 by default). A
client that sends its request and closes its write side before an asynchronous handler answers
therefore gets nothing, as it would from Node.

**`close()` waits for requests in flight, where `net.Server.close()` does not.**
[`../net/server.ts`](../net/server.ts) closes every accepted socket with the listener, because the
broker closes a server handle's derived sockets. `http.Server` holds that close back until the
last connection that is answering a request has finished, and closes idle ones at once; the net
listener stays bound until then, so the port keeps accepting and then closing new connections until
the last request finishes, where Node would refuse them at the port. `listen()` in that window
throws `ERR_SERVER_ALREADY_LISTEN` and leaves the pending close alone. Another server's `listen()` on
that port waits until then, where Node's binds at once, and says so once on the console after three seconds,
naming the port and the open request ([`../net/README.md`](../net/README.md)). A socket handed over by
`upgrade` or `connect` counts as connected until it closes.

**The timeouts run on plain timers.** `headersTimeout` and `requestTimeout` answer `408` through
`clientError`, and `keepAliveTimeout` closes an idle connection, each at the time given, where
Node checks them on a sweep every `connectionsCheckingInterval`. `headersTimeout` counts from the
connection's start for its first request, so a connection that sends nothing gets the `408`. `server.timeout` is the socket's
idle timeout, and the `timeout` event is raised on the request, the response and the server in
Node's order.

**`ServerResponse` is a legacy `Stream`, as Node's is, not a `stream.Writable`.** Its `_header`,
`_hasBody`, `_last` and `_implicitHeader` are the names middleware reaches for. `ClientRequest` is
not built on `OutgoingMessage`, so `req instanceof http.OutgoingMessage` is false for a client
request.

**A request's `host`, `content-type` and the other single-valued headers keep their first value**
when repeated, and `cookie` joins with `; `, as a Node server's `req.headers` does
([`request-parser.ts`](request-parser.ts)); the client's response headers keep the plain
`, ` join.

**A throwing request listener is reported as an uncaught error, off the parse loop.** The socket
callback that fed the parser would otherwise turn it into an unhandled rejection and leave the
connection half-parsed.

**`https.Server` is an `http.Server` with a secure listener, and not a `tls.Server`.** Node layers it the
other way, as a `tls.Server` that runs the http connection handling on `'secureConnection'`. Here the
http server attaches to a connection on `'connection'`, which the secure listener emits just before
`'secureConnection'` with the same socket, so a connection is served once, and `instanceof tls.Server`
is false.

**The `blockList` option goes where Node sends it.** `http.request` and `http.get` hand it to the plain socket they open,
the agent's own options overriding the request's, so a listed address ends the request with `ERR_IP_BLOCKED` and a value
that is no `net.BlockList` throws out of the call; every request opens its own socket, so none is exempt as a reused
socket of Node's is. `https.createServer` takes it as `net.createServer` does and keeps it as `server.blockList`
(`ERR_INVALID_ARG_TYPE` for a value that is no list), since Node's `https.Server` is a `tls.Server`. The https client and
`http.createServer` ignore it, as Node's do: [`../net/README.md`](../net/README.md) says what the list checks.

**`http.WebSocket` is the WHATWG client over this package's own `request`**, never the page's `WebSocket`: the opening
handshake is an ordinary request with `Upgrade: websocket` (to `http.request` for `ws:`, to `https.request` for
`wss:`), so it needs the same `orivon.net` grant and the browser checks a `wss:` certificate as it does for any request.
Its URL, arguments, errors and events are Node's: `http:` and `https:` are read as `ws:` and `wss:`, a fragment or a
repeated protocol is a `SyntaxError`, `close()` takes 1000 or 3000 to 4999 and a reason of 123 bytes at most, a send
before `open` throws `InvalidStateError`, and an `error` event is always followed by `close` with code 1006. The
second argument may also be `{ protocols, headers }`; `dispatcher` is accepted and ignored. What it does not do:

- **No extension is offered**, so `extensions` is `''` and no frame is compressed, where Node offers `permessage-deflate`.
- **A frame, and a message in parts, is capped at 128 MiB**: one past it fails the connection with 1009. The cap bounds
  the page's memory, since a message is held whole and, while its parts are joined, twice; Node's has no cap this low
  (it delivers a message of 129 MiB). A frame's header costs nothing: the payload is kept as the pieces that arrive and
  joined when the last one has, so a header that announces more than the server sends allocates nothing. Whatever else
  goes wrong while a message is read fails the connection the same way, with a close frame (1009 for a message that
  cannot be allocated, 1011 otherwise) and `close` 1006, and never reaches the app as an uncaught error.
- **The opening handshake is given up after 300 s**, counted from the socket's connect, as Node's is (its HTTP client's
  headers timeout): `error`, then `close` 1006. Making the connection has no timeout here, where Node's gives up after
  10 s. Neither has a timeout on the closing handshake: a server that answers a close frame but never ends the
  connection leaves the socket `CLOSING`, until the connection ends.
- **The headers option**: the app's headers replace the defaults of a fetch (`User-Agent`, `Accept`, `Accept-Language`,
  `Accept-Encoding`, `Pragma`, `Cache-Control`), and the handshake's own (`Connection`, `Upgrade`, `Sec-WebSocket-Key`,
  `Sec-WebSocket-Version`, `Sec-WebSocket-Protocol`, `Sec-Fetch-Mode`) replace the app's; `Host` is dropped and `Origin`
  passes. Names go out in lower case, where Node sends them as written. A `Sec-WebSocket-Protocol` given there with no
  `protocols` fails the connection, where Node opens it.
- **A port of 0** is refused as a dial of port 0 is (`ECONNREFUSED`, as the `cause`), and dials nothing: the request
  client reads 0 as the scheme's port.
- **An `on*` attribute keeps a function and reads anything else back as `null`**, where Node reads an object back. A
  handler set again leaves its old place among the listeners and goes to the end, as Node's does.
- **Listeners run on the realm's own `EventTarget`**, so a listener that throws is reported as that realm reports it.
- **`CloseEvent` and `MessageEvent` are the realm's own classes** (a page has both, as Node has both as globals), and
  the stand-ins of `websocket-events.ts` only stand in where the realm has none. The `error` event carries a
  `TypeError` that names the cause, and the error behind it as `cause`.

**`listen` takes the hosts `net.Server` takes.** A loopback host binds loopback only, under the
local grant; no host asks for every interface and falls back to loopback when only the local
grant is held: see [`../net/README.md`](../net/README.md).
