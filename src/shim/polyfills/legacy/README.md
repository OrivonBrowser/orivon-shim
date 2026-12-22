# `src/shim/polyfills/legacy/`: the underscore modules

**What lives here.** The modules Node keeps under legacy names, one file each: `_http_agent`, `_http_client`, `_http_common`,
`_http_incoming`, `_http_outgoing`, `_http_server`, `_stream_duplex`, `_stream_passthrough`, `_stream_readable`,
`_stream_transform`, `_stream_wrap`, `_stream_writable`, `_tls_common` and `_tls_wrap`. A package written before `http`,
`stream` and `tls` were whole (`readable-stream` forks, `agent-base`, proxy and TLS helpers) still requires them.

Each is the module's own object or class, never a copy. `require('_stream_readable')` is `stream.Readable`,
`require('_http_agent').Agent` is `http.Agent`, `require('_tls_wrap').connect` is `tls.connect`: the file imports what the
public module is made of, and answers its default export and each key by name, so a bundler's `require()` of the namespace
sees every key as well. What Node's module holds that the public one does not (`readStart`, `translatePeerCertificate`, the
header checks of `_http_common`) is Node's own code, copied.

`_http_common`'s `HTTPParser` is [`../../llhttp/`](../../llhttp/); `parsers`, Node's pool of them, and `freeParser` are
[`http-parsers.ts`](http-parsers.ts). `_connectionListener` is `http`'s. What stays: `_stream_wrap`, which wraps a libuv
handle and refuses by name.
[`refusals.ts`](refusals.ts) holds what `_http_common` and `_http_server` say of the other members, apart from those modules
so that neither namespace lists a name of its own.

**What it may depend on.** [`../../http/`](../../http/), [`../../net/`](../../net/), [`../../llhttp/`](../../llhttp/), `stream`, [`../../errors.ts`](../../errors.ts),
[`../../arg-errors.ts`](../../arg-errors.ts) and [`../../unimplemented.ts`](../../unimplemented.ts).

**What it must never import.** The reverse: nothing in `http/`, `net/` or the other `polyfills/` imports from here. A change
to what `http`, `stream` or `tls` export is followed in the file of the module that names it. `electron` and the broker, as
the parent README says.
