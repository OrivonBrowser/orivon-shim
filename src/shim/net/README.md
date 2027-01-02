# `src/shim/net/`: `net`, `tls`, `dgram` and `dns` over `orivon.net`

**What lives here.** Everything built on `orivon.net`: `net.Socket`/`net.Server`, `tls`
(`TLSSocket` over `connectSecure` or the shim's own TLS, `tls.Server` over the latter and `listen`), `dgram` over `udpBind`, and
`dns`'s address calls over `lookup` and its DNS client over `dgram` and `net`.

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
are in [`dgram-options.ts`](dgram-options.ts). `setTTL` goes with each datagram (`Datagram.ttl`) when it is below 64, the
system's usual limit: a limit that cuts no path short is left off, because a datagram that names one is refused on the
person's proxy or tunnel. The two buffer sizes check their arguments and the socket's state as Node does and change
nothing.

**A connected dgram socket** ([`dgram-peer.ts`](dgram-peer.ts)) keeps its peer in the shim. Where the browser's socket
has `connect` it is asked to connect too, so that a closed port is told on `refusals`: the socket emits `error` with
`recvmsg ECONNREFUSED`, as Node does on Linux. The socket is connected in the shim at once; what it sends after `connect`
or `disconnect` is written once the browser has answered, or after a second without an answer. A `connect` the browser
refuses leaves the socket connected in the shim alone. The member's name is provisional: it follows `orivon.net`'s types once this package's copy
of them has it.

**Multicast, broadcast and shared ports** ([`dgram-multicast.ts`](dgram-multicast.ts)), in a browser whose datagram
sockets have `joinGroup`, for a site with the `net.udp.discovery` permission and a socket bound on every interface.
`addMembership`, `addSourceSpecificMembership` and their drops keep the socket's memberships and throw what Node throws
(`EADDRINUSE`, `ENODEV`, `ENOBUFS` at 20 groups, `EADDRNOTAVAIL`, `EINVAL`, `ENOPROTOOPT`); without the permission, or
on loopback, they are `EACCES`. The browser's calls are asynchronous, so one it refuses anyway (the person's proxy is
on, no card could join) is the socket's `'error'` where something listens for it. A datagram sent after a call waits
for it. The browser names no loopback interface and no IPv6 zone, so an interface given as one is left to the system.
`setMulticastTTL` goes with each datagram to a group, no higher than 4 to a group a router may forward (the browser
refuses more), and 0 is sent as 1. A send to 255.255.255.255 before `setBroadcast(true)` is `EACCES`, as in Node; a
directed broadcast address is not told apart from another. `reuseAddr` and `reusePort` ask for `reuseAddress` on ports
1900, 3702, 5353, 6771 and 21027, and bind as usual where that is refused. On macOS the person is asked once whether
Orivon may reach the local network, and after a no a send to a group is not sent.

In a browser without `joinGroup`, the multicast options check their arguments and answer what Node answers but change
nothing, `addMembership` and `addSourceSpecificMembership` refuse with `EACCES`, and `dropMembership` and
`dropSourceSpecificMembership` throw what Node throws for a group never joined. Without the permission the same
options change nothing and report no error.

**[`tls.ts`](tls.ts) has two routes.** What the browser's TLS honours exactly goes to it; the rest goes to the
shim's own ([`../tls-engine/`](../tls-engine/README.md), `route.ts` says which). On the browser's route a custom
`checkServerIdentity` runs here, in Node's order, and a failing verdict closes the handle before the dial settles,
so a queued write never reaches an unverified peer (`tls-options.ts`). One that throws instead of returning an error
is, as in Node, the process's uncaught exception, and the socket reports no error and never `'secureConnect'`. An
`'uncaughtException'` listener (or capture callback) finds the socket open; with none, where Node would end, the
connection closes and nothing is sent.
A check that returns an error, or a verification that fails, emits `'connect'` and `'ready'` first (Node's connection
was made), then `'error'` and `'close'`, and sends no byte.

**A `'connect'` or `'secureConnect'` listener that destroys its socket has turned the peer away.** What was written
while the socket was connecting never leaves, on any route, in whichever order the write and the listener were added.

**[`tls.ts`](tls.ts)'s `Server` is a `net.Server`** whose listen call is `orivon.net.listen`, with each accepted
socket upgraded on the shim's own TLS (`server.ts`'s `kSecureAccept` is the seam): `'connection'` carries the plain
socket and `'secureConnection'` the `TLSSocket`, and `addContext`, `setSecureContext` and the ticket-key methods work
whether or not it listens. `https.Server` (`../http/https-server.ts`) puts the http server over the same listener and
serves what `'secureConnection'` delivers.

**[`tls-context.ts`](tls-context.ts) is `createSecureContext`, `SecureContext`, `convertALPNProtocols`, `getCiphers` and the
`DEFAULT_*` and `CLIENT_RENEG_*` values.** A context is a holder of options, built as Node builds one (the same options in the
same order, their types checked with Node's own errors) over a `context` object with the methods that configure it. `contextState` hands all of
it to the shim's own TLS. `heldCredentials` hands what the browser can apply, the trust (`ca`, or the built-in roots), the
certificate, the key and a PKCS#12 bundle, to `planTls` (`tls-options.ts`), which uses them in place of the same options of a
`tls.connect` or `https` request that names the context as `secureContext`, as Node does. A `ca` replaces the built-in roots
in the broker, so a context that trusts its own `ca` and also the roots (`addRootCerts` after `addCACert`) is sent as
one list. A context that holds versions, ciphers, curves, signature algorithms, revocation lists, session options
or several certificates takes its connections to the shim's own TLS. A certificate, key or bundle is not parsed when the context is built, so what Node refuses then is refused at the
connection. A server ignores a `secureContext` option, as Node does. The six `DEFAULT_*` and `CLIENT_RENEG_*` values live on the object
`tls`'s default export wraps, so an assignment by an app reaches `createSecureContext`, and a named import reads the starting value.

**The trust anchors of `tls`: `rootCertificates`, `getCACertificates`, `setDefaultCACertificates`.** The browser verifies a
connection against its own store, which a page cannot read, so Node's list is data here.
[`root-certificates.generated.ts`](root-certificates.generated.ts) holds the base64 of the 146 roots `tls.rootCertificates` has in Node
24.11.1, one per line, written by [`../../../scripts/root-certificates.mjs`](../../../scripts/root-certificates.mjs) (`npm run
check:root-certificates` compares it with the Node CI runs); [`root-certificates.ts`](root-certificates.ts) lays each out as the PEM Node
holds, the first time the list is asked for. The file is 209,383 bytes, 122,713 gzipped, and only `root-certificates.ts` imports it; only
[`tls-ca-certificates.ts`](tls-ca-certificates.ts) and [`tls.ts`](tls.ts) import that. The call that builds the named export `rootCertificates` is
marked pure, and so is `tls.ts`'s default export, whose `rootCertificates` is a getter that cannot be redefined, as Node's: a bundle that reaches
`tls` only through a named import of a function that needs no list (`connect`, what `https` does, or `setDefaultCACertificates`) drops it
(`../bundler/tests/esbuild-plugin.test.ts` holds that). One that imports `tls` as an object, names `getCACertificates` or
`rootCertificates`, or holds the registry behind `require` (`../polyfills/cjs-builtins.ts`) carries it, and the `module` polyfill, the Worker
runtime and the shared runtime do: the Worker runtime (`../worker/runtime.generated.json`) is about 210,000 bytes larger for it, and the shared
runtime and the utility process script of the `electron` package, which embed it, about 420,000 bytes each.
`getCACertificates('extra')` is the file `NODE_EXTRA_CA_CERTS` names among the app's files, read once at the first TLS use
([`tls-extra-ca.ts`](tls-extra-ca.ts)); a connection with no `ca` of its own then sends Node's roots with them, which replaces the
browser's store for it. `('system')` answers an empty list, and `('default')` the list as it stands: the bundled and extra ones until a list is set.
[`tls-default-ca.ts`](tls-default-ca.ts) keeps the list `setDefaultCACertificates` sets, which `planTls` then sends as the `ca` of every
connection that names none: one string, because the browser limits a `ca` to 64 entries, an empty array for an empty list. A `secureContext`
takes the list as it stands when the context trusts the default roots (`addRootCerts`), as Node's does, so `planTls` never reads the live list for a
call that names a context. The text is read by
[`tls-pem.ts`](tls-pem.ts) as OpenSSL reads it (the blocks it ignores, the errors it raises, a certificate checked down to its fields and the
content of the types OpenSSL checks as it reads, not its signature or its dates), and each certificate is kept once, written as OpenSSL writes it.

**What a program sets or reaches into.** `tls.connect` reads `NODE_TLS_REJECT_UNAUTHORIZED=0` at each call, as Node does. A `path` is dialled
by `net` and the shim's own TLS runs over it. A client's side made by hand, `new tls.TLSSocket(socket)`, waits for its first write before the
handshake. `socket._handle._parentWrap.constructor` of a TLS socket over a plain stream is [`js-stream-socket.ts`](js-stream-socket.ts), which
`http2-wrapper` (and so `got`) takes when it loads.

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
[`auto-select-family.ts`](auto-select-family.ts)), counted while the browser is asked and not while the dial waits for its
turn or the limiter. Several failures are one `AggregateError`. Any other connect gives
the name to the browser, which resolves it, checks every answer against the grants and tries the addresses itself.
Where someone listens for `'lookup'` on such a connect, the shim asks `dns.lookup` first and announces each address
before anything is dialled, so a listener that destroys the socket stops the connect; an address the browser then
reaches that was not among them is announced once connected, with what was written still held.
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
checks them (the next paragraph says what is carried). A TLS socket is always dialled by name, because the
browser verifies the certificate for the name it is given.

**The end of a connect's own** ([`local-end.ts`](local-end.ts)): `localPort` goes to `orivon.net.connect` and
`connectSecure`, in `net`, `tls` and `http` alike. One that is taken is Node's `bind EADDRINUSE`, asked once; one below
1024 is `bind EACCES` with nothing dialled. No browser call takes a local address, so `localAddress` is honoured where
the connection left from it anyway (the address the system routes by, or every interface), and otherwise the
connection is closed and the connect is `bind EADDRNOTAVAIL`: the peer has seen it, which is the difference from
Node's refusal before the dial. The browser gives no port of the app's choosing to a connection through the person's
proxy or tunnel, and on Linux and Windows a port that the program listens on cannot also be connected from. A browser
without the option is asked nothing and checks nothing.

**`resetAndDestroy()` is the handle's `reset`** where the browser has it: an RST, with what was not sent dropped, a
write under way included, so the peer reads `ECONNRESET`. Without it the write side is aborted, which waits for a write
under way. `destroy()` sends a FIN, and so do `closeAllConnections` and the other closes of `http`, as Node's do.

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
its TCP handshake, which is the difference from a screen made before the dial. Where the browser reports no address
for a name it dialled, as through the person's proxy or a tunnel, a list with any rule in it cannot be applied, and the
connect fails with `ERR_IP_BLOCKED` naming the host. A server checks the remote address of each
accepted handle after its `maxConnections` check and closes a listed one with no `connection` and no `drop`; a listed TLS client is
closed before any byte of its handshake is answered, as Node closes it. The `http` and `https` modules pass the option on as [`../http/README.md`](../http/README.md) says.

**A listen opens the IP versions Node's would** ([`../bind-scope.ts`](../bind-scope.ts), `familyForHost`): no host or `::`
both on one port (`ipv6Only` IPv6 alone), `::1` IPv6 alone, any other host IPv4. A browser without `family` is asked
nothing new, which `orivon.net.localAddresses` tells apart, since an option cannot be asked about. The browser reports
an IPv4 peer in the plain form, so a socket accepted by an IPv6 listener writes Node's `::ffff:a.b.c.d`.

**A listen or a bind on one address** (`bindTarget`) asks `orivon.net` for that `address`, at the `'local'` scope for
one in `127.0.0.0/8` and at `'network'` otherwise, and `address()` answers it. An address this computer does not have is
Node's `EADDRNOTAVAIL`. A permission that refuses it is not asked again more narrowly. What was opened is read back: a
browser that ignored the option opened the scope's own, which is closed and reported `EADDRNOTAVAIL`. A browser
without the option (`chosenEndpoints`) is asked nothing and refuses the same way. A name, and an address with a zone,
refuse in every browser.

**[`server.ts`](server.ts) and [`dgram-socket.ts`](dgram-socket.ts) map every other bind address onto a
scope** ([`../bind-scope.ts`](../bind-scope.ts), `ADR-0034`). `127.0.0.1`, `::1` and `localhost` ask for
`'local'`; no host, `0.0.0.0` and `::` ask for `'network'`, which is Node's own default. An app
holding only the local grant that binds with no host is not refused: the `'network'` ask is
refused as `'denied'`, is asked again as `'local'`, and `address()` reports the loopback address
it actually got. An app holding the network grant is served on every interface as before. A
refusal of any other host names the fix; a warning would be quiet exactly where the mistake is a
security one, and a listener is never opened wider than the address asked. Accepted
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
bind fails: a server of `net`, `tls`, `http` or `http2`, a `dgram` socket and a WASIX program's sockets ask the broker again while
its limiter is busy ([`../limit-retry.ts`](../limit-retry.ts)), and a taken port is an answer, never asked again.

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

**`server.close()` keeps the browser's listener** ([`listener.ts`](listener.ts)). The browser closes every accepted
socket with the listener, where Node only stops accepting, so the listener stays open until the last accepted socket
has ended, closes what connects meanwhile, and is taken over by the next `listen` on the same port, scope and TLS
options in this realm. A listen on that port that asks for anything else waits for the release, as below.

**A path or pipe name is a socket between the app's own parts** ([`local/`](local/)). A server registers its path,
with a Web Lock that says it is alive; a connect asks on a channel all parts hear ([`../origin-channel.ts`](../origin-channel.ts))
and the connection has a channel of its own, with credit that holds a fast writer back. A page and its forked child see none of
each other's locks, so between them a server is there while a channel named after its path is open, and an end while its own is. A path in the app's files has an entry there
([`../fs/socket-entries.ts`](../fs/socket-entries.ts)), a file holding a mark that `fs` reads as a socket. A stream listener of a
WASIX program is in the same table, and its connects ask it ([`../wasix/kernel/sockets/site-names.ts`](../wasix/kernel/sockets/site-names.ts)). A Worker
that is ended without closing is noticed through its locks. Node tells a waiting lock request of an ended thread only at the
next request, so no test here covers it: in a tab the page's socket closed 0.1 s after its Worker was terminated, and a connect
after that was refused.

**A `udp6` socket is an IPv6 socket where the browser opens one** (`family`), of both versions unless `ipv6Only` or bound
to `::1`. The browser names an IPv4 sender in the plain form and takes an IPv4 destination in it, so the socket writes
`::ffff:a.b.c.d` to the app and strips it from a send. Whether a socket is IPv6 is read from the address its handle
reports.

**[`dgram-socket.ts`](dgram-socket.ts) follows the states of Node's `lib/dgram.js`**, and [`dgram-args.ts`](dgram-args.ts)
validates a `send` before the broker sees it: the broker's write path drops a malformed datagram silently. A send, a
`connect` or a `close` made before the bind has finished waits for it, in order. A connected socket keeps its peer itself,
in every browser: it sends there, and delivers only what comes from that address and port.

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
message quotes as `util.inspect` writes them, for the shapes the messages hold; the classes' own `nodejs.util.inspect.custom`
methods use the `inspect` the caller passes, so the page's `util.inspect`, which is Node's own engine, prints them as Node
prints its own.
`normalizeArgs` in [`args.ts`](args.ts) is Node's `net._normalizeArgs`: the `[options, callback]` pair of `connect`,
`Socket#connect` and `listen`, marked with a symbol so that `Socket#connect` takes a pair it made as it is, as Node's does.
A string that reads as a negative number names a pipe there, as in Node.

### `dns`: the result order, the address resolvers and the constants

**[`dns-lookup.ts`](dns-lookup.ts) holds `lookup` and `dns.promises.lookup`** over `orivon.net.lookup`, in a file of its own: `dgram` resolves the
name of a datagram's destination with it, a `net` connect that names a `family` or a `blockList` the name of its host, and the DNS client sends
over `dgram` and `net`, so a `lookup` that lived in [`dns.ts`](dns.ts) beside the resolver would make them import each other, which a bundle
evaluates in the wrong order.

**[`dns-order.ts`](dns-order.ts) holds the result order, one setting per realm.** `lookup` arranges the addresses
`orivon.net.lookup` gave by the call's `order`, else its `verbatim` flag (`false` is `ipv4first`), else the default
(`verbatim`, Node 24's): `verbatim` is the resolver's own order, the other two put one family first and keep the resolver's
order inside each. `dns`, `dns.promises` and `dns/promises` share the functions that read and set it. A bad `order`
or `verbatim` throws Node's error at the call, before anything is asked. The order reaches `lookup` only: a connection the
browser opens by name picks its own address.

**[`dns-resolve.ts`](dns-resolve.ts) answers `resolve4`, `resolve6` and `resolve` for A and AAAA with the same
`orivon.net.lookup`**, through [`dns-broker.ts`](dns-broker.ts), which also words a denial, so a refused name reads as it
does for `lookup`. The browser has no DNS client an app can address, so a query is the lookup of the name with the addresses
of the other family dropped. The failures are Node's resolver's, not `getaddrinfo`'s: `queryA ENOTFOUND host` and
`queryAaaa ENOTFOUND host` for a name that does not exist, `ENODATA` for one with no address of the family, `EBADNAME` for
what c-ares refuses before it asks (an empty label, a label past 63 characters, a space, an IPv6 literal), `ETIMEOUT` and
`ESERVFAIL` for the browser's own failures, `errno` present and `undefined`, the callback given the error alone. A refusal
stays `denied`. The answer has no time to live, so `{ ttl: true }` gives `ttl: 0`, the value Node itself gives an answer from
a hosts file, which tells a cache to ask again. `localhost` and names under it answer loopback without asking the browser,
as Node does. This path serves a resolver no server was set on; once one was, the query goes to the client below.
The lookup is the browser's own name resolution, so every name it resolves answers here (the next section). A browser
with `orivon.net.resolve` is asked first (below).

**[`dns-constants.ts`](dns-constants.ts) holds the 27 values `dns` exports as data**, Node 24's own; `dns/promises` and
`dns.promises` hold the 24 error codes and not the three hint flags, as Node's do.

### `dns`: names the browser resolves

**While no server is set, an address lookup is the browser's own name resolution.** `lookup`, `dns.promises.lookup`,
`resolve4`, `resolve6` and `resolve(name[, 'A'])` or `resolve(name, 'AAAA')`, on the module, on `dns.promises` and on a
`Resolver` that no server was set on, ask `orivon.net.lookup` for the hostname as the app wrote it (a trailing dot is
dropped, as the browser's name has none) and answer what it answers, in its order. So every name the browser resolves
answers through Node's ordinary functions, whatever its top-level label: a name under `.eth` does, though no server of the
root zone holds it. The shim looks at no label's meaning. What it refuses before it asks is what c-ares refuses
(`EBADNAME`: an empty label, a label past 63 characters, a name past 255, a space, an IPv6 literal), and `localhost` and
names under it answer loopback without asking. A name the browser cannot resolve fails as one that does not exist
(`ENOTFOUND`, worded `queryA ENOTFOUND name.eth`).

**A server the app sets takes the call over.** Once `setServers` (the module's, `dns.promises`' for the promise form, or a
`Resolver`'s own) names a server, `resolve4`, `resolve6` and `resolve` of every type send the question to it, the name as
the app wrote it, and the browser is not asked. `lookup` does not read the servers, as Node's does not: it asks the
browser whether a server is set or not.

### `dns`: record types with no server set

**A resolver the app gave no list asks `orivon.net.resolve`** ([`dns-browser.ts`](dns-browser.ts)), where the browser has
it: every record type, `reverse` and so `lookupService`. The browser answers each record's data as DNS carries it, and
`answerPacket` puts those records into a DNS message, which the same reader as for a server's answer shapes
([`dns-records.ts`](dns-records.ts)), so a type is read in one place. `resolveAny` asks each type Node's answer can hold
side by side and keeps the records the asked name owns. `cancel()` aborts the call's `signal`. `A` and `AAAA` go to
`resolve` first, for their time to live, and go on to `lookup` when it answers that the name does not exist or may not be
asked: a name the browser serves itself is refused there. A list the app gave, even an empty one, is its own, and a
browser without `resolve` leaves every resolver as one on a computer with none.
[`dns-browser-resolve.test.ts`](tests/dns-browser-resolve.test.ts) holds each answer against Node's own resolver.

[`dns-browser-names.test.ts`](tests/dns-browser-names.test.ts) holds each of these: a stand-in for `orivon.net.lookup` that
knows `.eth` names and says what it was asked, and a DNS server in the test process for the calls with a server set.

### `dns`: the DNS client, `Resolver` and `lookupService`

**[`dns-client.ts`](dns-client.ts) sends a query the way c-ares sends it for Node 24.11.1.** The message is built by
`dns-packet` (MIT, a runtime dependency) and read by it through [`dns-wire.ts`](dns-wire.ts), which first checks that the
message holds what it states; it is sent over this folder's own `dgram` to the servers of the channel, one at a
time, so the site's UDP permissions decide what is reached, as for any datagram; an answer with the truncation bit set is
asked again of the same server over this folder's own `net`, with the two-byte length prefix, which may arrive in pieces. A
query makes `tries` times as many attempts as the channel has servers, each full turn's worth waiting twice as long as the
one before (`timeout`, capped by `maxTimeout`; never under 250 ms, and 2000 ms when none is given). Each attempt goes to the
server that has failed the fewest times in a row, the first of the list on a tie: a timeout, a refused connection and an
answer that is no message count against a server, an answer clears its count, and a new list starts every count at zero, so a
server that failed stays behind the others for every later query of the channel until another fails (c-ares also asks it now
and then once about five seconds have passed; this client does not). The waits are not c-ares's: with one silent server,
Node 24.11.1 sends at 0, 3, 7 and 12 s at the defaults and gives up after about 22 s, and this client after 30 s. Any answer carrying
the query's id is final whatever its rcode: Node turns off c-ares's retry on `SERVFAIL`, `NOTIMP` and `REFUSED`, so the first
server that answers decides. A datagram another port sent, one with another id and one that repeats another question are
ignored; one that is no message fails `EBADRESP`. The UDP socket is bound on the first query and closed when the last one in
flight is done.

**A refused bind, send or connect is the site's own limit, not the server's**: it fails the call at once as `denied` (`EACCES`
with `orivonCode: 'denied'`, naming the permission that would cover it), is never retried, and no other server is asked. The
browser reports a datagram the site may not send on the socket's `refusals`, never as a failed write, so
[`dgram-socket.ts`](dgram-socket.ts) hands this client a module-internal `refusalsOf(socket)` (a `WeakMap`, not a member an app
can reach), and a refusal that names the server ends the attempt as a denial naming `net.udp.send` and `host:port`. A socket for
a server beyond this device is bound on every interface or not at all: when that bind is refused the `Socket`'s narrowing to a
loopback bind is refused in turn, because a loopback socket reaches no other host, and the denial of the wide bind is the
call's error.

**The sockets are IPv4**, so a server named by an IPv6 address is never reached: `setServers` accepts it, as Node does, and every
query to it ends `ETIMEOUT` (`ECONNREFUSED` where the browser reports the failed send), where Node's resolver reaches it.

**[`dns-resolver.ts`](dns-resolver.ts) builds `Resolver` as Node builds it**: a base class holding the channel and the four
calls every resolver has (`cancel`, `getServers`, `setServers`, `setLocalAddress`), and a subclass whose prototype carries one
method per record type, named and measured as Node's (`queryMx`, two parameters), for the callback form and the promise
form. The module's own functions are those methods bound to a default resolver; `dns.setServers` replaces the default of both
forms and `dns.promises.setServers` the promise form's alone. A name goes on the wire in lower case, without its trailing dot,
as punycode when it has non-ASCII characters (the engine's host parsing), and a name Node refuses with `EBADNAME` is refused
before anything is sent. A resolver starts with no server of its own and asks the browser (above). In a browser without
`orivon.net.resolve`, `resolve4` and `resolve6` answer through the lookup, `reverse` fails `ENOTFOUND` and every other type
fails `ECONNREFUSED`, which is what Node answers on a computer with no resolver (`UNKNOWN_ARES_ERROR` once an empty list was
given, as Node's does). [`dns-servers.ts`](dns-servers.ts) reads a
server list as Node does (a bare address, `host:port` for IPv4, `[v6]` and `[v6]:port`; duplicates kept once, port 0 as 53)
and writes it back as the system does. [`dns-errors.ts`](dns-errors.ts) words the errors of a call and checks its arguments.

**[`dns-records.ts`](dns-records.ts) turns a response into the array a call gives**, per record type (its section follows); **[`dns-services.ts`](dns-services.ts)
holds the port names `lookupService` gives**, a fixed table of the common TCP services, since a page has no services file. The
host name of `lookupService` is the first `PTR` answer, of the servers the app set or of the browser.

**The tests ask a DNS server in the test process** ([`../tests/support/dns-test-server.ts`](../tests/support/dns-test-server.ts):
a UDP socket and, when asked, a TCP listener on the same port), point Node's own `dns.Resolver` and the shim's at it, and
compare what each gives back and what the server saw each of them ask. The shim's sockets are real loopback sockets handed
over by a fake broker (`real-udp-bridge.ts`, `real-tcp-connect.ts`).

### `dns`: the shape of a record's answer

**[`dns-records.ts`](dns-records.ts) turns a decoded DNS message into what Node's resolver answers**, for every type
`resolve` takes (`A`, `AAAA`, `ANY`, `CAA`, `CNAME`, `MX`, `NAPTR`, `NS`, `PTR`, `SOA`, `SRV`, `TLSA`, `TXT`), and nothing
else: it asks no server and holds no state. [`dns-records-node.test.ts`](tests/dns-records-node.test.ts) is its proof: a
DNS server in the test process, Node's own `dns.Resolver` asking it every call on every message, the same message given to
`shapeAnswers`, and the two answers (or error codes) deep-equal down to array holes and `undefined` members. Node's shapes
are not the ones the documentation shows, and the file follows what Node 24.11.1 does:

- `resolveMx`, `resolveSrv` and `resolveCaa` put a `type` on every entry; `resolveSoa` and `resolveNaptr` have a `type`
  member that is `undefined`; the entries of `ANY` have their own `type`, except the TLSA ones, which never do.
- `resolveSoa` answers one object, the first SOA; its three intervals are 32-bit signed numbers, as Node's are, so a
  refresh of 4294967295 reads `-1`.
- `resolveCaa`'s `critical` is the whole flags byte, and the tag names the member that holds the value.
- `resolveTlsa` leaves a hole in its array for each record of the answer section that stands before a TLSA record, and
  `ANY` counts those holes from the entries before them.
- `resolveCname` is the target of the first CNAME of the answer, or the name that was asked when the answer has addresses
  and no CNAME.
- Text is bytes: a TXT string and a CAA value read one character to a byte, so UTF-8 text arrives as its Latin-1 reading,
  and a name writes the bytes it cannot show as `\DDD`. `dns-packet` has decoded a name and a CAA value as UTF-8 first (it
  keeps no raw bytes of either), so what is not UTF-8 arrives as U+FFFD (three characters for each such byte of a CAA value),
  and a dot inside a name's label reads as a separator: a name or a CAA value that holds either is where this differs.
- The time to live is in the answers of `A` and `AAAA` alone; every other type ignores `{ ttl: true }`.
- One record the resolver cannot read (an empty TXT, an empty CAA value or tag, an empty TLSA certificate, a NAPTR or HINFO
  field or a CAA tag outside printable ASCII, a class other than `IN`, `CH` or `HS`, the flush bit) is `EBADRESP` for every
  call, in whichever section of the message it stands; an answer section with nothing in it is `ENODATA`; an answer with
  records but none of the type is `ENODATA` for `A`, `AAAA`, `CNAME`, `NS` and `PTR` (an answer of CNAMEs alone is an empty
  array for `A` and `AAAA`), `EBADRESP` for `SOA`, and an empty array for the rest.

### A cluster worker's `listen`

**[`cluster-hook.ts`](cluster-hook.ts) is a registry and nothing more.** `Server#listen` asks it, at call time, for a function that answers the
listen in place of `orivon.net.listen`; the `cluster` module registers one while a worker is set up
([`../cluster/`](../cluster/)), so `net/` imports nothing of it and a page that never forks a worker never calls one. The function returns a
`TcpServer` whose connections are the ones the primary relays, which the server accepts as it accepts its own: a listen of a worker is the
primary's listen, with the port shared between the workers, and the answer to `address()` is the primary's.

## Which context a callback runs in

`frames.ts`. A handle keeps the context it was made in and tells its events there, as Node's resources do: a socket
the one `connect` was called in, a server the one of `listen` (kept listeners included), an accepted TCP socket none,
an accepted TLS socket the server's, a datagram socket the one it was created in, an HTTP request the one it was made
in whatever pooled socket carries it, and a `write` or `end` callback the one of that call. Node tells the callback of
a write queued behind another in the first's context; here every write is queued, so each gets its own.

While a `createHook` hook is enabled each handle is also a resource under Node's provider name (`born` and `gone` in
[`frames.ts`](frames.ts)): a socket is a `TCPWRAP` and its connect a `TCPCONNECTWRAP`, a TLS socket adds a `TLSWRAP`, a
server is a `TCPSERVERWRAP`, a datagram socket a `UDPWRAP`, a lookup of a name a `GETADDRINFOREQWRAP`, `end()` a
`SHUTDOWNWRAP`, a write past the high-water mark a `WRITEWRAP`, and each request a server reads an
`HTTPINCOMINGMESSAGE`. With no hook enabled nothing is made.
