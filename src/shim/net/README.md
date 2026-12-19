# `src/shim/net/`: `net`, `tls`, `dgram` and `dns` over `orivon.net`

**What lives here.** Everything built on `orivon.net`: `net.Socket`/`net.Server`, `tls`
(`TLSSocket` over `connectSecure`, `tls.Server` over `listenSecure`), `dgram` over `udpBind`, and
`dns.lookup` over `lookup`.

**What it depends on.** [`../../contracts/`](../../contracts/), [`../errors.ts`](../errors.ts),
[`../node-errors.ts`](../node-errors.ts), [`../unimplemented.ts`](../unimplemented.ts),
[`../stream-bytes.ts`](../stream-bytes.ts) and [`../uncaught.ts`](../uncaught.ts). `http/` depends on this folder; this folder never
depends on `http/`.

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README's "What it must never import".

## Design notes

**Socket instances are not wrapped with `refusingProxy`.** A class prototype cannot be replaced by
a proxy, so `socket.ts` and `dgram-socket.ts` give the Node members a porting app is likely to hit
as real methods, present so feature detection (`typeof socket.setBroadcast === 'function'`) still
works. `ref`/`unref` are no-ops returning `this`, as Node's contract allows. The options of a dgram socket
are in [`dgram-options.ts`](dgram-options.ts): those that only tune how a datagram travels (`setTTL`, `setMulticastTTL`,
`setMulticastLoopback`, `setBroadcast`, `setMulticastInterface`, the two buffer sizes) check their arguments and the socket's
state as Node does, change nothing, and answer what Node answers. The browser sends and receives with its own settings and
refuses every datagram to a multicast or broadcast address, so no setting could change what is sent. A membership of a
multicast group would change what the socket receives, so `addMembership` and `addSourceSpecificMembership` refuse with
`EACCES` and a reason, as a refused bind does, and `dropMembership` and `dropSourceSpecificMembership` throw what Node throws
for a group never joined.

**[`tls.ts`](tls.ts) passes Node's TLS options to `orivon.net.connectSecure`** (`d-0099`); the
broker does the handshake and the verification it is asked for. A custom `checkServerIdentity`
runs here, in Node's order, and a failing verdict closes the handle before the dial settles, so a
queued write never reaches an unverified peer (`tls-options.ts`). One that throws instead of
returning an error is, as in Node, the process's uncaught exception (the value as thrown), and the
socket reports no error and never `'secureConnect'`, with `authorized` false and no
`authorizationError`. Node leaves that socket open, whatever `rejectUnauthorized` says, and so does
the shim: a byte written before the check is written. A check that returns an error, or a verification that fails, emits
`'connect'` and `'ready'` first (Node's connection was made), then `'error'` and `'close'`, and sends no byte. STARTTLS and a prebuilt
`secureContext` refuse by name: the broker has no in-place upgrade (A226).

**[`tls.ts`](tls.ts)'s `Server` is a `net.Server` whose listen call is `orivon.net.listenSecure`**, so the
host, scope, grant fallback and `EADDRINUSE` rules of the next paragraphs hold for it unchanged
(`server.ts`'s `kSecureAccept` is the one seam: it turns an accepted handle into a `TLSSocket` and
makes the server announce each connection as `'secureConnection'` after `'connection'`).
The broker serves the one certificate and key it is given, so what would pick or change another
refuses by name when the server is built (`tls-server-options.ts`: `SNICallback`, `ALPNCallback`,
`secureContext`, `sessionTimeout`, `ticketKeys`, `pskCallback`, several certificates or keys, and a
`{ pem, passphrase }` object), and a method that would (`addContext`, `setSecureContext`,
`setTicketKeys`, `getTicketKeys`) throws when called. The options `tls.connect` drops are dropped
here. A server-side `TLSSocket` is connected and secure from the start: `'connect'` and
`'secureConnect'` never fire, and `'connection'` carries a socket whose handshake is done, where
Node's carries it before. `'tlsClientError'` is never emitted: the broker resets a failed handshake
and counts it, and the app never sees it. `https.Server` (`../http/https-server.ts`) puts the http
server over this listener.

**`Socket#connect` queues its dial** (`../limit-retry.ts`'s `dialQueue`: at most a quarter of the broker's in-flight
bound, 64, at a time, in order). A socket destroyed while it is connecting aborts its dial (`orivon.net.connect`'s
`signal`, `ADR-0071`), so the broker stops the attempt and frees its slot at once, as Node closes a connecting socket.
The queue stays for the dials nobody abandons: a program that dials hundreds of silent addresses and waits on them
would otherwise fill the origin's slots and fail its file calls. A socket destroyed while its dial waits is never dialled.

**A connect that names a `lookup`, or a `family` of 4 or 6, resolves its host in the shim**
([`connect-lookup.ts`](connect-lookup.ts)), in Node's order and with Node's events and errors: the options are checked,
the lookup is called as `lookup(host, { family, hints, all? }, callback)`, `'lookup'` is emitted for each answer, and the
addresses are dialled one at a time with `connectionAttempt`, `connectionAttemptFailed` and `connectionAttemptTimeout`,
each address but the last given `autoSelectFamilyAttemptTimeout` ms (`net.setDefaultAutoSelectFamily*` set the defaults,
[`auto-select-family.ts`](auto-select-family.ts)). Several failures are one `AggregateError`. Any other connect gives
the name to the browser, which resolves it, checks every answer against the grants and tries the addresses itself.
The grants are why the two differ: a grant of a host name authorises the name, never an address it resolved to, so an
address the connect picks is judged by the grants that cover that address, and one that names only the host refuses it
as `EACCES`, as it would any connect to that address. Then the connect goes on by the name, and the browser picks the
address, so the family is kept only under a grant that covers the address (`*`, or the address itself). That holds for a
`family` with no `lookup`, which asks the shim's own `dns.lookup` (and a refused lookup goes on by the name too), and for an
app's own `lookup` whose refused address is one of the name's own, found with `orivon.net.lookup`, as a caching or
forwarding lookup answers; an address the name does not resolve to (a lookup that pins or redirects) stays refused. A refusal
that goes on by the name is no failed attempt and emits no `connectionAttemptFailed`. The `dns.lookup` of the shim passed as
`lookup` is the default. A lookup that throws
ends the socket with its error, where Node throws out of `connect`. `localAddress` and `localPort` are checked as Node
checks them and not sent: `orivon.net.connect` binds no local end. A TLS socket is always dialled by name, because the
browser verifies the certificate for the name it is given.

**The `blockList` option screens the addresses this folder can see, and checks the one the browser picks once it is connected**
([`block-list-option.ts`](block-list-option.ts)). `net.connect`, `new net.Socket`, `net.createServer` and `tls.createServer`
take a `net.BlockList`, check it as Node does (a falsy value is no option, any other value that is no `BlockList` is
`ERR_INVALID_ARG_TYPE`) and keep it as the `blockList` property, which is read again at each connect and each accept.
`tls.connect` takes none, as in Node, where a `TLSSocket` hands `net.Socket` a fixed set of options. A connect checks each
address it is about to dial before it dials it: an IP address host, the address a `lookup` or a `family` picked, each
address of a name, in Node's order and with Node's events. A lone listed address ends the connect with `ERR_IP_BLOCKED`
after its `connectionAttempt`; one of several is a failed attempt that was never made, and the others are tried. A name the
browser would resolve by itself is looked up by the shim first ([`connect-lookup.ts`](connect-lookup.ts), every address):
with none listed the browser dials the name as for any connect; with one listed the others are dialled by address, and the
connect never goes on by the name when a grant refuses an address, because the browser's own pick could be the listed one.
`localhost` is two addresses to the browser, `127.0.0.1` and `::1`, whichever answers, so a list that holds either one
refuses the name before any dial. The address the browser picks for a name is one the shim may never have seen (a private
answer `orivon.net.lookup` hides, a second resolution that differs, a lookup that failed and left the name to the
browser), so it is checked once connected (`Socket#dialByName`): a handle on a listed address is closed and the socket
destroyed with `ERR_IP_BLOCKED` before the app sees `connect`, and the connect callback is not called. That address did get
its TCP handshake, which is the difference from a screen made before the dial. A server checks the remote address of each
accepted handle after its `maxConnections` check and closes a listed one with no `connection` and no `drop`; a secure
listener's handle arrives after the broker finished the handshake, so a listed TLS client completes its handshake before it
is closed. The `http` and `https` modules pass the option on as [`../http/README.md`](../http/README.md) says.

**[`server.ts`](server.ts) and [`dgram-socket.ts`](dgram-socket.ts) map a bind address onto a
scope, and refuse an address that is neither loopback nor "every interface"**
([`../bind-scope.ts`](../bind-scope.ts), `ADR-0034`). `127.0.0.1`, `::1` and `localhost` ask for
`'local'`; no host, `0.0.0.0` and `::` ask for `'network'`, which is Node's own default. An app
holding only the local grant that binds with no host is not refused: the `'network'` ask is
refused as `'denied'`, is asked again as `'local'`, and `address()` reports the loopback address
it actually got. An app holding the network grant is served on every interface as before. A
refusal of any other host names the fix; a warning would be quiet exactly where the mistake is a
security one, and the broker binds loopback or every interface, never one other address. Accepted
sockets close with the server, unlike Node: the broker closes derived handles with the server
handle ([`handle-contracts.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/architecture/handle-contracts.md) section TcpServer).

**A taken port is Node's `EADDRINUSE`, worded as Node words it.** The broker answers `limit` with
`platformCode: 'EADDRINUSE'` when every port the grant covers is held; the `'error'` event is an `Error` (not the
broker's `OrivonError`) carrying `code`, `errno` -98, `syscall: 'listen'`, the address and port, and the message
`listen EADDRINUSE: address already in use 127.0.0.1:9000`, since a program decides "another copy already runs" by
matching that text. A `dgram` bind's carries `syscall: 'bind'` and reads `bind EADDRINUSE 127.0.0.1:6881`. Every
other failed call of a socket, a server, a datagram socket or `dns` is worded the same way
([`../node-errors.ts`](../node-errors.ts)): `connect ECONNREFUSED 127.0.0.1:8080`, `read ECONNRESET`, `write EPIPE`,
`getaddrinfo ENOTFOUND example.test`, with `orivonCode` holding the broker's code. The `address` of a connect is the
host the app passed, where Node's is the address the name resolved to. It comes in the turn the broker's refusal arrives, as Node's comes in the turn the
bind fails: `net.createServer` asks the broker again while its limiter is busy
([`../limit-retry.ts`](../limit-retry.ts)), and a taken port is an answer, never asked again.

**A listen, a bind or a connect the browser refuses is Node's `EACCES`, with what the app asked for**
([`refused.ts`](refused.ts)). The broker's refusal names no port and no host, on purpose. The shim knows what
the call asked, so the `'error'` event carries Node's fields (`code: 'EACCES'`, `errno` -13, `syscall`,
`address`, `port`) and `orivonCode: 'denied'`, and its message begins as Node's (`listen EACCES: permission
denied 0.0.0.0:6881`, `bind EACCES ...`, `connect EACCES ...`) and goes on with the port or host asked for and
the permission that would cover it: `It needs 6771 in the ports of net.udp.bind.network, or of
net.udp.bind.local for this device only.` Nothing in it comes from an answer: no narrowed loopback address, no
resolved address, no port a permission lists. `EACCES` is no code a program retries on, so the rule of
[`../node-errors.ts`](../node-errors.ts) that a refusal never becomes a fake network errno holds.

**A listening server whose handle the browser ends is Node's server whose accept failed** ([`server.ts`](server.ts)).
Node's listener reports a failed accept as `'error'` with `syscall: 'accept'` (`accept EMFILE`), stays listening with
its address, and emits `'close'` only once the app closes it. The shim's does the same when the browser ends its
listener abruptly: the `'error'` carries the browser's code (`revoked` when the permission behind it was taken back, a
platform code such as `EMFILE` as Node's), and with no `'error'` listener it is the process's uncaught exception, as
Node's is ([`../uncaught.ts`](../uncaught.ts)). Unlike Node's, it accepts nothing more: the browser ended it. Closing
it frees the port as any close does.

**A listen or bind on a port this realm is still letting go of waits until the broker has let it go**
([`../port-releases.ts`](../port-releases.ts)). Node frees a port in `close()` itself, so `listen(8080)`,
`close()`, `listen(8080)` in one turn ends with the last listen bound: React's Strict Mode does exactly that
with a server started in an effect. Here a close is a request to the broker, and the broker holds a port from
the moment a listen for it arrives until the close of its handle is answered, so each `close()` of a server or
UDP socket records its release, whether its listen was answered, still on its way or still waiting, and a later
listen or bind on that port is sent once every release of it is answered, in the order they were made. A listen
still waiting when its own server is closed is never sent, and after `close()` the same server may listen again
at once. The table is per port (a loopback and an every-interface bind on one port refuse each other), per
realm (a Worker has its own), and holds only the releases under way. A release ends when the broker answers, and no
timer decides it; the one timer is the warning of a wait that lasts: after three seconds a listen or bind says once,
on the console, which port it waits for and what holds it, and goes on waiting. Two servers that really share a
port still get Node's `EADDRINUSE`.

**[`dgram-socket.ts`](dgram-socket.ts) validates a send before the broker sees it**, as Node does:
the broker's write path drops a malformed datagram silently.

**`BlockList`, `SocketAddress` and `_normalizeArgs` are pure computation and ask for no permission.**
[`ip-address.ts`](ip-address.ts) reads an address text as libuv does (`uv_ip4_addr`, `uv_ip6_addr`: no leading zero in an
IPv4 part, a `%zone` cut off), writes it as `uv_inet_ntop` does (`::1:2` is `::0.1.0.2`, the longest run of zero groups
is `::`), and compares and matches as Node's `node_sockaddr.cc` does, rule for rule, including the ones that look odd: a
prefix that ends on a whole byte ignores the byte after it, and an IPv4 rule holds the IPv4-mapped form of an address.
[`socket-address.ts`](socket-address.ts) and [`block-list.ts`](block-list.ts) keep Node's shape: their state sits under
a symbol (`isSocketAddress` and `isBlockList` ask for it), a rule list is read newest first, and the errors are Node's
(`ERR_INVALID_ARG_TYPE`, `ERR_INVALID_ARG_VALUE`, `ERR_OUT_OF_RANGE`, `ERR_INVALID_ADDRESS`, with their messages).
Neither survives `postMessage`, `structuredClone` or `workerData`: the browser copies an object's own string-keyed
properties and drops its prototype and its symbols, so a copy is a plain object. An IPv6 flow label above 20 bits is a
RangeError, where Node ends the process on an assertion. [`inspect-value.ts`](inspect-value.ts) writes the values an error
message quotes as `util.inspect` writes them, for the shapes the messages hold, because the page's `util.inspect` runs no
custom inspector and breaks lines differently; the classes' own `nodejs.util.inspect.custom` methods use the `inspect` the
caller passes, so Node's `util.inspect` prints them as Node prints its own.
`normalizeArgs` in [`args.ts`](args.ts) is Node's `net._normalizeArgs`: the `[options, callback]` pair of `connect`,
`Socket#connect` and `listen`, marked with a symbol so that `Socket#connect` takes a pair it made as it is, as Node's does.
A string that reads as a negative number names a pipe there, as in Node.
