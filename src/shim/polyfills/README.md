# `src/shim/polyfills/`: the core polyfills

**What lives here.** The modules a dependency graph needs just to *evaluate*, independent of any
capability: wrappers over the `buffer`, `crypto`, `os`, `path`, `stream`, `util` and `zlib` packages, and
hand-written `assert`, `querystring`, `string_decoder`, `timers`, `url` and `stream/promises`,
`module` (`Module` and `createRequire`: a native addon's `.node` path over [`../addon/`](../addon/), and any other file through [`module.ts`](module.ts)'s loader),
`worker_threads` (`Worker` over [`../child-process/`](../child-process/)'s Web Worker runtime,
`isMainThread`/`parentPort`/`workerData` read at evaluation time) and `vm`
(code run in the page's own realm, and contexts that are a scope in front of it), and the modules a server's dependency graph asks for as it
loads: `tty`, `readline`, `http2`, `diagnostics_channel`, `async_hooks`, `perf_hooks`, `console` (with a real `Console` class over any writable streams) and `process`.

**What it depends on.** [`../../contracts/`](../../contracts/), [`../errors.ts`](../errors.ts),
[`../unimplemented.ts`](../unimplemented.ts), [`../uncaught.ts`](../uncaught.ts) (the callbacks of `pbkdf2` and
`randomInt`, and a hook that throws), [`../virtual-root.ts`](../virtual-root.ts)
(`os.ts`'s `homedir()`/`tmpdir()`) and [`../untransferable.ts`](../untransferable.ts) (the pool of `buffer-node.ts`, and the marks of `worker-threads.ts`); `module.ts` also on [`../addon/`](../addon/), which installs
`process.dlopen` when it loads, and on [`../module-map.ts`](../module-map.ts) for
`builtinModules`; `worker-threads.ts` also on [`../child-process/`](../child-process/)'s
`thread.ts` for `Worker` and [`../worker/`](../worker/)'s `node-port.ts` (the Node-shaped
`MessagePort`) and `runtime-thread.ts` (the registered symbol a thread's own copy of this module
reads).

**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent
README's "What it must never import".

## Design notes

**A package-backed module is a local wrapper, except `stream`.** A wrapper re-exports
its package by name and wraps the default export with `module-proxy.ts`'s `nodeModule`, so a
member the package lacks refuses by name. It imports its package by a name the alias map does not
match (`'buffer/'`, `'crypto-browserify'`), never by the specifier it stands for, which would resolve
back to itself. `stream` keeps the package's own object as its default: apps subclass it and compare
it by identity, and a `Proxy` default would make `Readable` differ from the one every stream class
extends. So a member it lacks reads `undefined`. [`stream.ts`](stream.ts) is readable-stream 4 (Node 18's streams), corrected on the package's own objects to what Node
24.11.1 has, so every caller of the package, the shim's own modules included, sees it: the page's `process` for the
package's callbacks and its `pipe`, and the shim's `string_decoder` for `setEncoding` (the bundler plugin resolves the
`process/` and `string_decoder/` the package asks for to the shim's own modules; the npm `process` package waits for a
timer and the npm `string_decoder` refuses `base64url`), a 64 KiB default buffer, `Readable.from`
([`stream-from.ts`](stream-from.ts)), `duplexPair` ([`stream-duplex-pair.ts`](stream-duplex-pair.ts)), `fromWeb` and
`toWeb` over the platform's web streams ([`stream-web.ts`](stream-web.ts)), `finished` on a web stream of the page ([`stream-web-closed.ts`](stream-web-closed.ts)), the `Symbol.asyncDispose` methods,
`_isArrayBufferView`, and `_isUint8Array` and `_uint8ArrayToBuffer` as Node's (the typed array's tag decides, so another
realm's array is one). `stream/promises` is the package's `promises` object, the same object as `stream.promises`.

**`events` is Node's own `EventEmitter`, written out** ([`events-emitter.ts`](events-emitter.ts)), not the `events`
package, which ignores the constructor's options and has no `captureRejections`, no `errorMonitor` hook and no
`code` on its errors. The module is the function itself, as in Node (`require('events') === require('events').EventEmitter`),
so an app subclasses it and compares it by identity, and `EventEmitter.call(this)` in a constructor works.
[`events-once.ts`](events-once.ts) is `events.once` (`signal`, and an `EventTarget` as the emitter);
[`events-validate.ts`](events-validate.ts) holds the `ERR_*` errors and validators Node's `events` calls, and hands on the `AbortError` of [`abort-error.ts`](abort-error.ts), the one `timers/promises` rejects with.
The message of the error an `'error'` event with no listener throws quotes the value through
[`util.ts`](util.ts)'s `inspect`, so it is Node's but for the values that `inspect` cannot see into on a page (a settled
`Promise` reads `<pending>`). The `events` package stays a dependency for an app that imports it by name (`events/`).

**`crypto` is polyfill-grade, not Orivon-grade**, and an app cannot tell which it is using:
T26 in [`security-model.md`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/architecture/security-model.md) (A132). Closing that
would be a `src/contracts/` change, not one here.

**What runs where.** Ciphers, HMAC, the `Sync` derivations, ECDSA, EdDSA, RSA (signatures and encryption) and key
agreement over `ec`, `x25519` and `x448` keys, and `DiffieHellman`, run OpenSSL compiled to WebAssembly. Key generation,
primes, ML-DSA, ML-KEM, SLH-DSA and the reading and writing of keys run as JavaScript.

**A key is its material, written byte for byte as Node writes it** ([`crypto-key-object.ts`](crypto-key-object.ts):
`KeyObject`, `createSecretKey`, `createPublicKey`, `createPrivateKey`). The material of a key sits in a table
there, not on the object, and `export` is the only way to read it. [`crypto-key-encoding.ts`](crypto-key-encoding.ts)
holds the encodings of `rsa`, `rsa-pss`, `ec` (P-256, P-384, P-521, secp256k1), `ed25519`, `x25519`, `ed448` and `x448` (PKCS#1, PKCS#8,
SEC1, SPKI, JWK), read by the structure of the bytes as OpenSSL's decoders do, so a PKCS#8 given as `pkcs1` still reads
(only `spki` is held to its own structure); an EC point keeps the form it came in (compressed, hybrid), as OpenSSL keeps it.
[`crypto-key-encryption.ts`](crypto-key-encryption.ts) holds the passphrase forms (PBES2 and the traditional
`DEK-Info` PEM) for AES-CBC and 3DES-CBC. [`crypto-asn1.ts`](crypto-asn1.ts) is the small DER and PEM codec and
[`crypto-curves.ts`](crypto-curves.ts) the `bigint` curve arithmetic that derives a public key from a private one;
neither depends on `asn1.js` or `elliptic`, which `crypto-browserify` carries (`crypto-ecdh.ts` below is the one file of this package that imports `elliptic`).
[`crypto-dh.ts`](crypto-dh.ts) is `DiffieHellman` and its groups: Node's class over `crypto-browserify`'s, which ignores
the encodings it is given. [`crypto-rsa-crypt.ts`](crypto-rsa-crypt.ts) is `publicEncrypt`, `privateDecrypt`, `privateEncrypt` and `publicDecrypt`:
it reads the key as Node does and runs OpenSSL's own OAEP and PKCS#1 v1.5, the implicit rejection of a bad PKCS#1
ciphertext included. What the page cannot do is refused by name: DSA, DH and other curves are key
types this build has no arithmetic for. A `CryptoKey` of `crypto.webcrypto.subtle` passes to and from a `KeyObject`
([`webcrypto/`](webcrypto/)); one of the page's own `crypto.subtle` gives its material only asynchronously and is refused. The key-handling code is JavaScript
and not constant-time ([`../support.json`](../support.json) files the names at the `security` level).

**Keys are generated in JavaScript, from the platform's random source** ([`crypto-keygen.ts`](crypto-keygen.ts):
`generateKey`, `generateKeySync`, `generateKeyPair`, `generateKeyPairSync`). [`crypto-keygen-args.ts`](crypto-keygen-args.ts) does
what Node does before its job starts, in Node's order and words: the type, the options of each key type, the encodings asked
for the public and the private key, the digest and curve names. What the job itself reports (a modulus under 512 bits, a public
exponent OpenSSL refuses) is thrown by a synchronous call and handed to the callback of an asynchronous one. The key is made as
`AsymmetricKey` and written through `KeyObject#export`, so an encoded key is what `export` writes for it. An EC key is a scalar
drawn uniformly below the curve's order and its point ([`crypto-curves.ts`](crypto-curves.ts)); an X25519 scalar is clamped as
RFC 7748 says. [`crypto-rsa-generation.ts`](crypto-rsa-generation.ts) searches RSA primes over `bigint`: a sieve of the primes
below 2^15, then Miller-Rabin with the rounds of FIPS 186-5 (a chance of a composite below 2^-100). The search is a generator, so
the synchronous forms run it to the end and hold the page (about 0.1 s at 2048 bits, 1 to 4 s at 4096 on a laptop), and the
callback forms give the page back every 10 ms after asking Web Crypto for the two primes where it takes the size and the
exponent (3 or 65537). Key types Node generates and the page has no arithmetic for (DSA, DH), other curves, explicit curve parameters, an RSA-PSS digest outside SHA-1 and SHA-2 and an RSA key above 16384 bits are
refused by name. `generateKeyPair` carries `util.promisify`'s custom form so that a promisified call resolves with both keys,
as Node's does through a symbol no script can reach.

**Ed448, X448, ML-DSA, ML-KEM and SLH-DSA are `@noble/curves` and `@noble/post-quantum`**
([`crypto-pq-algorithms.ts`](crypto-pq-algorithms.ts), over bytes; their encodings are
[`crypto-pq-encoding.ts`](crypto-pq-encoding.ts)'s). An ML key keeps its seed beside the expanded key and is written with
both, as OpenSSL writes it; `crypto.subtle` writes the seed alone, and reads either
([`webcrypto/curves-pq.ts`](webcrypto/curves-pq.ts), which files Ed448, X448, ML-DSA and ML-KEM in the table of
[`webcrypto/`](webcrypto/); SLH-DSA has `KeyObject`s only, as in Node). Signing with an `s` set of SLH-DSA takes seconds.

**`sign`, `verify` and `diffieHellman` are Node's one-shot calls over the keys' arithmetic** ([`crypto-sign-oneshot.ts`](crypto-sign-oneshot.ts),
[`crypto-key-agreement.ts`](crypto-key-agreement.ts)). Their arguments are read in Node's order and refuse with Node's errors; a key is a
`KeyObject` or whatever `createPrivateKey` and `createPublicKey` read, alone or in an object with the options. The work is done by
[`crypto-rsa-signature.ts`](crypto-rsa-signature.ts) (PKCS#1 v1.5 and PSS, with OpenSSL's rules for which padding, digest and salt length a key allows),
[`crypto-ecdsa.ts`](crypto-ecdsa.ts) (DER and IEEE P1363), [`crypto-eddsa.ts`](crypto-eddsa.ts) and the curve arithmetic of
[`crypto-curves.ts`](crypto-curves.ts); [`crypto-sign-digest.ts`](crypto-sign-digest.ts) names the digests a signature takes and refuses by
name SHAKE, MD4, MDC2 and Whirlpool. A failure OpenSSL reports is a `JobFailure`
([`crypto-sign-failure.ts`](crypto-sign-failure.ts)): thrown with its `code` when the call returns its result, and handed to the callback without one
when there is a callback, as Node's jobs do; the callback runs after the call has returned, on the page's own thread. RSA PKCS#1 v1.5 and Ed25519
signatures are Node's bytes; an ECDSA nonce and a PSS salt are drawn from the platform's random source, so those signatures differ from one call to the next.
`createSign` and `createVerify` ([`crypto-signature.ts`](crypto-signature.ts)) feed a running digest and hand it to the
same arithmetic, so the data is never held whole.

**Every cipher of Node is OpenSSL's** ([`../crypto-engine/`](../crypto-engine/)). [`crypto-ciphers.ts`](crypto-ciphers.ts) is
Node's `cipher.js` (the argument checks, the classes and the `Transform`), [`crypto-cipher-handle.ts`](crypto-cipher-handle.ts)
what Node's native `CipherBase` does between them and OpenSSL (lengths, tags, `update` and `final`), and
[`crypto-cipher-errors.ts`](crypto-cipher-errors.ts) the errors. The keys a program's passphrase protects are read and written
with the same ciphers.

**`Certificate`, `encapsulate` and `decapsulate` are Node's calls over the keys' arithmetic.** [`crypto-certificate.ts`](crypto-certificate.ts)
reads a SPKAC as OpenSSL's `NETSCAPE_SPKI_b64_decode` does (its base64 reader, then the `SEQUENCE` of key, challenge, signature algorithm and
signature, with the same strictness about each part), gives the challenge as UTF-8 and the key as a PEM `Buffer`, and checks the signature with
[`crypto-rsa-signature.ts`](crypto-rsa-signature.ts), [`crypto-ecdsa.ts`](crypto-ecdsa.ts) and [`crypto-eddsa.ts`](crypto-eddsa.ts), as the
signature algorithm's object identifier names them; what does not read is `''` or `false` and what the page cannot compute is refused by name.
[`crypto-kem.ts`](crypto-kem.ts) is the key encapsulation of OpenSSL 3.5: RSASVE for RSA keys and the Diffie-Hellman KEM of RFC 9180 for P-256,
P-384, P-521 and X25519 keys (HMAC over [`crypto-sign-digest.ts`](crypto-sign-digest.ts)'s digests); every other key Node has no KEM for fails the
operation as Node's does. Both read their key arguments through `createPublicKey` and `createPrivateKey`, so a key type those refuse is refused
here. [`tests/crypto-certificate.test.ts`](tests/crypto-certificate.test.ts) and [`tests/crypto-kem.test.ts`](tests/crypto-kem.test.ts) run
Node's own `crypto` beside each call, and [`../bundler/tests/crypto-misc-page-build.test.ts`](../bundler/tests/crypto-misc-page-build.test.ts)
does so in the build a page gets.

**`X509Certificate` is Node's class over a DER reader of its own** ([`crypto-x509.ts`](crypto-x509.ts): the argument checks, the cached
getters and the `inspect` form of Node's `lib/internal/crypto/x509.js`). A certificate is read from PEM or DER by
[`crypto-x509-parse.ts`](crypto-x509-parse.ts), which fails as `d2i_X509` fails, and [`crypto-x509-pem.ts`](crypto-x509-pem.ts) reads the PEM text
as `PEM_read_bio` does, errors of its header lines included. The text forms are OpenSSL's: names in
[`crypto-x509-name.ts`](crypto-x509-name.ts) (`X509_NAME_print_ex`, the string types and the escapes, the attribute names of
[`crypto-x509-oids.ts`](crypto-x509-oids.ts)), alternative names and access descriptions in
[`crypto-x509-names.ts`](crypto-x509-names.ts), times and the serial number in [`crypto-x509-time.ts`](crypto-x509-time.ts) and in the parser.
[`crypto-x509-match.ts`](crypto-x509-match.ts) is `checkHost`, `checkEmail` and `checkIP`; [`crypto-x509-extensions.ts`](crypto-x509-extensions.ts)
decodes the extensions that decide `ca` and `checkIssued`, and a certificate any of them does not decode is invalid, as OpenSSL holds it;
[`crypto-x509-verify.ts`](crypto-x509-verify.ts) checks a signature over the key arithmetic of `verify` above. `publicKey` is a
`KeyObject` of [`crypto-key-object.ts`](crypto-key-object.ts). The test reads the certificates of `tls.rootCertificates` and ones made byte by byte
(`tests/support/x509-maker.ts`) with Node's class and this one, and holds every answer and failure equal.

**`crypto` members that stand on a file of their own.** [`crypto-timing-safe-equal.ts`](crypto-timing-safe-equal.ts)
compares every byte with no early exit (a page gives no constant-time guarantee, which the table says).
[`crypto-hash.ts`](crypto-hash.ts) is Node 24's one-shot `hash` over the digests of `createHash`. [`crypto-ecdh.ts`](crypto-ecdh.ts) is the `ECDH` class over
`elliptic` for six curves (`createECDH` makes it, `getCurves` lists them): a private key comes from the page's random
source, a curve OpenSSL has and the page lacks is refused by name, and any other name is Node's `Invalid EC curve name`.
[`crypto-cipher-info.ts`](crypto-cipher-info.ts) holds Node's answer for every cipher OpenSSL knows by name or number,
read from Node 24, and gives `undefined` for the rest. [`crypto-openssl.ts`](crypto-openssl.ts) answers as a Node with no FIPS provider,
no engine and no secure heap, and refuses `setFips(true)`. [`crypto-bytes.ts`](crypto-bytes.ts) is the byte-and-encoding
rule they share: a string in an encoding or binary data in, a `Buffer` or a string out. Their tests run the same call on
Node's own `crypto` and compare what each did (`tests/support/crypto-outcome.ts`), and
[`../bundler/tests/crypto-one-shot-page-build.test.ts`](../bundler/tests/crypto-one-shot-page-build.test.ts) does so in the
build a page gets, where `createCipheriv` compiles the engine.

**[`util.ts`](util.ts) stands on the `util` package, and corrects it** (`d-0074`, Orivon's Rule 6, prefer mature components):
the `types` predicates are costly to get right by hand, and `isArray`, `_extend` and the legacy `is*` helpers are the package's
own. `inspect`, `format`, `callbackify`, `deprecate` and the rest of what Node's `util` does are Node's own code, in the files
named below. The cost is about
thirty small pure-JS packages in any bundle importing `util`, which is every bundle using
`stream`. The package reads `process.env.NODE_DEBUG` at load, so it needs the `process` global
installed first. What `util.ts` replaces, and why: its header.

**Digests are `@noble/hashes` behind Node's classes.** [`crypto-hash-stream.ts`](crypto-hash-stream.ts) is `createHash`,
`createHmac`, `Hash`, `Hmac` and `getHashes`, ported from Node's `lib/internal/crypto/hash.js` with its lazy stream, so
`update().digest()` builds no stream; [`crypto-digest.ts`](crypto-digest.ts) stands where Node's native handle does.
[`crypto-kdf-digests.ts`](crypto-kdf-digests.ts) is the one table of names every digest user reads;
[`crypto-sm3.ts`](crypto-sm3.ts) and [`crypto-md5-sha1.ts`](crypto-md5-sha1.ts) are the two hashes `@noble/hashes`
lacks. `pbkdf2` and `pbkdf2Sync` are [`pbkdf2-native.ts`](pbkdf2-native.ts), and `crypto.constants` is
[`crypto-constants.ts`](crypto-constants.ts).

**`hkdf`, `scrypt` and `argon2` are Node's checks over OpenSSL** ([`../crypto-engine/`](../crypto-engine/)). [`crypto-kdf.ts`](crypto-kdf.ts) takes
Node's arguments and throws Node's errors before it derives anything, as Node does even for a callback form
([`crypto-kdf-args.ts`](crypto-kdf-args.ts): the validators and the words of their messages, including the
`Received ...` tail), and gives the derivation to OpenSSL compiled to WebAssembly. `hkdf` with a callback hands `sha1`,
`sha256`, `sha384` and `sha512` to SubtleCrypto. The callback forms of `scrypt` and `argon2` run `@noble/hashes`, which
gives the page back to its event loop between slices; the `Sync` forms block it. A `Sync` derivation of 512 MiB or more,
or one that needs 2 GiB of memory or more, fails, where Node makes it.
Where Node's own check aborts its process (an `hkdf` length of 2^32 bytes or more) or fails an internal assertion
(`argon2`'s `secret` that is not bytes), the call fails with the error a caller can act on. The cost limits of `scrypt`
are OpenSSL's, in its order, since Node words a refusal after what OpenSSL says. The tests in `tests/crypto-hkdf.test.ts`,
`crypto-scrypt.test.ts` and `crypto-argon2.test.ts` run Node's `node:crypto` beside each call.

**`tty` loads and there is no terminal.** An app has no terminal, so
`tty.isatty()` is false for every descriptor and the stream classes throw what Node throws for a descriptor that is
no terminal (the next paragraph). `http2` is Node's own module over the shim's sockets
([`../http2/`](../http2/README.md)), with Node's real
`constants` ([`http2-constants.generated.json`](http2-constants.generated.json), a snapshot of
one Node version).

**`tty` has Node's classes, and `process.stdout`, `stderr` and `stdin` become the page's own streams when `stream` loads.**
[`tty.ts`](tty.ts)'s `ReadStream` and `WriteStream` are function constructors over `stream.Duplex`, with the prototype
members Node's have, working on any stream-like object (`getColorDepth` and `hasColors` are Node's own, read against the page's
`process.env`); every constructor throws `ERR_TTY_INIT_FAILED` or `ERR_INVALID_FD`, since a page has no descriptor that is a
terminal. They extend `Duplex`, not Node's `net.Socket`: importing `tty` alone then adds the `stream` module to a bundle, where
`net.Socket` would add the `net` module as well. `globals.ts` may import nothing, so the streams of `process` reach it through
[`process-slots.ts`](process-slots.ts): `stream.ts` registers its `Writable` and `Readable` under `Symbol.for('orivon.process.stream')`
and `util.ts` its `format` under `Symbol.for('orivon.process.util')`. A page that never loads `stream` keeps small stand-in objects, and
one that loads it later gets the same objects turned into streams in place.

**`perf_hooks`' `PerformanceObserver` also delivers Node's `http2` entries** ([`perf-entries.ts`](perf-entries.ts)): it
is the platform's class extended, installed on the global too, since in Node the two are one.

**`http2`'s SETTINGS functions are Node's own** ([`http2-settings.ts`](http2-settings.ts)):
`getDefaultSettings`, `getPackedSettings` and `getUnpackedSettings` only read and write the payload of a
SETTINGS frame, so they need no session. Node keeps the settings in one `Uint32Array` that its HTTP/2 library
packs; the same array is kept here, so what Node does with it, such as truncating a fractional value, reading a
`customSettings` id below seven as a position in that array or answering `undefined` for a value the protocol
forbids (an `initialWindowSize` above 2^31 - 1), happens here too.
`polyfills/tests/http2-settings.test.ts` runs Node's own `http2` beside them over seeded inputs.

**`constants` is data from real Node** ([`constants.generated.json`](constants.generated.json), a snapshot of one
Node version, Linux's numbering like `node-errors.ts`): the deprecated flat merge of `os`, `fs` and `crypto`
constants. `graceful-fs` and `random-access-file` read their open flags from it as they evaluate. The file has no
regeneration switch, so `tests/constants.test.ts` holds its names and values to Node's, among them the two cipher-list strings
(`defaultCoreCipherList` and `defaultCipherList`) to those of Node's own `crypto.constants`.

**An address of the page's own origin is a file of the app** ([`page-file-url.ts`](page-file-url.ts)):
`fileURLToPath` and `createRequire` read it as the file at its path below `/orivon/app`, and `fork` and `new Worker`
given that path load the address. It is what a bundle's `import.meta.url` holds.

**`url`'s file URL conversions are Node's own, over the engine's `URL`** ([`url-file.ts`](url-file.ts)):
`fileURLToPath`, `fileURLToPathBuffer` and `pathToFileURL` are `lib/internal/url.js` and the path escaping of
`src/node_url.cc`, with `{ windows }` read as Node reads it, drive letters, UNC hosts (shown as `domainToUnicode` shows them),
an encoded separator refused, and Node's errors. A call with no `windows` answers
as Node does on Linux, as the app's `process.platform` says, whatever the host runs. A UNC path whose host the URL
parser refuses throws `ERR_INVALID_URL`, where Node aborts the process. The parser is the engine's, so what Chromium and
Node's ada disagree on is a difference these functions carry, as `URL` and `URLPattern` do (both the engine's own): a file URL
string with a `C|` drive letter, four slashes after `file:`, `..` past a drive letter or `C:` as a host reads differently in
Chromium, and a `URL` whose host is `localhost` is read as an empty host. The domain conversions in [`url-idna.ts`](url-idna.ts)
check every `xn--` label themselves, since Chromium's host parser takes an ASCII one as it stands, and the table
[`support.json`](../support.json) files `domainToASCII`, `domainToUnicode` and `URLPattern` as different for what a run in
Chromium measures.
`urlToHttpOptions` is in [`url.ts`](url.ts).

**`os` answers as a Linux x64 machine.** [`os.ts`](os.ts) keeps `platform()`, `type()` and `arch()` equal to
`process`'s, and `userInfo()`, `version()` and `machine()` answer fixed placeholders that agree with them (a user
that is not root, with the virtual root as its home). `getPriority()` and `setPriority()` check their arguments as
Node does and keep no priority. `os.constants` and `os.devNull` are Node 24's Linux x64 values, written out as data in
[`os-constants.ts`](os-constants.ts) and built with Node's own attributes, never read from the host. `networkInterfaces()` answers
at once, and the computer's other addresses come from `orivon.net.localAddresses`, which answers later: the question is
asked at the first call, and as the program starts where a file names it ([`os-interfaces.ts`](os-interfaces.ts)).

**`async_hooks` reports what a page can see.**
[`async-hooks.ts`](async-hooks.ts) holds `AsyncLocalStorage` and the ids of the running code,
[`async-resource.ts`](async-resource.ts) `AsyncResource`, [`async-hooks-registry.ts`](async-hooks-registry.ts) the
enabled hooks, the id counter, the context a callback runs in and the functions that tell the hooks, and
[`async-hooks-timers.ts`](async-hooks-timers.ts) the wrappers of the page's timer functions. No engine carries a
context across an `await`; the running frame is one variable ([`../async-context/`](../async-context/README.md)).
`AsyncLocalStorage#run` and `enterWith` follow
Node 24's rules over it (`disable` empties the table of the scope it is called in, for every callback scheduled
there); `AsyncResource` captures the table when it is made and restores it in `runInAsyncScope` and `bind`, which answers
Node's function: with a `thisArg` a bound `runInAsyncScope`, and an `asyncResource` accessor that warns DEP0172 once. Neither
class names itself in its body, because a bundler renames such a class (`_AsyncResource`) and the name is Node's.
`createHook` tells `init`, `before`, `after` and `destroy` for an `AsyncResource` and, while a hook holds a callback,
for what `setTimeout`, `setInterval`, `setImmediate`, `process.nextTick` and `queueMicrotask` schedule (a `Timeout`, an
`Immediate`, a `TickObject`, a `Microtask`). The same wrappers carry a store into those callbacks and answer
`executionAsyncId`, `triggerAsyncId` and `executionAsyncResource` inside them.
A socket, a server, a datagram socket, a lookup and an HTTP request are resources too, under Node's provider names
([`../net/frames.ts`](../net/frames.ts), [`../net/README.md`](../net/README.md) section Which context a callback runs in).

The wrappers are plain assignments on the global object and on `process`, made only while a hook holds a callback or
an `AsyncLocalStorage` holds a store, never at import. The last disable puts each function back, and only where the
global still holds the wrapper: what another party installed since stays, and the wrapper under it passes every call
through. A function an app took before (`const { setTimeout } = globalThis`) is never seen, nor is a timer scheduled
before the wrappers went on, nor are the shim's own calls on the originals it holds (`globals.ts`), and a `Timeout`
ended by `close()` reports no `destroy`. Of promises,
a hook hears a `then`, `Promise.resolve` and `Promise.reject` (the replacements of
[`../async-context/replacements.ts`](../async-context/replacements.ts)) and, in code the plugin reads, `new Promise`,
an `await` and the promise of a function that awaits ([`../async-context/carrier.ts`](../async-context/carrier.ts)),
which stand-in promises answer for where the code cannot reach the real one. A promise the engine makes by itself is
not told, nor an I/O resource unless the shim's handle keeps one. A promise's `destroy` comes when the engine collects
it, as Node's does. [`../v8/promise-hooks.ts`](../v8/promise-hooks.ts) is `v8.promiseHooks` over the same reports, and
a rejection nobody handled is delivered in the context the promise failed in. `destroy` of the other resources reaches the
hooks from a microtask after the call that ended the resource, where Node's comes from a later turn of its loop, and for a
collected `AsyncResource` through a `FinalizationRegistry`. A hook that throws is reported as an uncaught
error ([`../uncaught.ts`](../uncaught.ts)) in a later tick and the operation goes on, where Node ends the process.
`express`'s `on-finished` wraps every response in an `AsyncResource` and needs no more.

**`perf_hooks` is the page's own `performance`, plus what Node adds to it.** The entry classes and `performance` are the platform's;
`Performance`, `PerformanceObserverEntryList` and `PerformanceResourceTiming` are the platform's classes too. The unit suite runs
under Node and cannot show a Chromium fact, so the last two were measured in headless Chromium 151 on Linux (Electron's own Chromium was not run) and differ
from Node's: their misuse errors carry no `code` and Chromium's message, `list.getEntriesByName(name, null)` answers no entry where Node ignores a null type, a resource
entry's `toJSON` has Chromium's 34 keys where Node has 23, and neither prints as Node's does in `util.inspect`. `createHistogram`
([`perf-histogram.ts`](perf-histogram.ts)) is Node's `RecordableHistogram` over a JavaScript port of the bucket arithmetic of HdrHistogram_c, the
library Node's native histogram is: a value counts in the bucket that keeps `figures` significant digits, `min`, `max`, the percentiles and the
mean read the lowest, highest or middle value of that bucket, and `percentiles` walks the library's percentile iterator (a recorded 123456 reads back as
123519). Counts live in a `Float64Array`, and the arithmetic that can pass 2^53 (the sum behind the mean, which wraps as Node's 64-bit sum does) runs in BigInt, so a histogram as
wide as Node's answers as Node's does. `tests/perf-histogram.test.ts` holds every read, option and argument error to Node's own histogram on seeded corpora. A layout the library
cannot hold (a `lowest` and `figures` that leave no room) throws a `RangeError` where Node ends its process, and a histogram posted to a Worker is refused by the
page's structured clone where Node's arrives as a histogram. `monitorEventLoopDelay` ([`perf-event-loop.ts`](perf-event-loop.ts)) is Node's `ELDHistogram` filled by a
repeating timer that records the time since its last tick in nanoseconds, never keeping the page alive; the engine clamps a page's timers, so it measures the
page's timers and not a loop's. `eventLoopUtilization` is an estimate: the first call starts one low-rate timer whose lateness beyond four milliseconds counts as
active time, the rest of the time since that call as idle, and lateness while the tab is hidden, which is throttling and not work, as idle, so it never reads busier
than the loop was. The timers of both and of `loopStart` are scheduled outside what `async_hooks` tracks: no hook hears them and none captures an `AsyncLocalStorage` store, as Node's libuv timers are neither. The four members Node adds to `performance` ([`perf-timing.ts`](perf-timing.ts)) are defined on the platform's `Performance` class when
`perf_hooks` loads, each only where absent: `timerify` records into its histogram but no platform `PerformanceObserver` receives its `function` entries,
`nodeTiming` reads its milestones from the page's time origin and the time the shim loaded (its `loopStart` is -1 until the first task after its first read has run, so loading `perf_hooks` schedules no timer; `nodeStart` and `v8Start` are 0, and `idleTime` is 0 until `eventLoopUtilization` is first called). `performance.toJSON()` stays Chromium's, `timeOrigin`, `timing` and `navigation`, where Node's answers `nodeTiming`, `timeOrigin` and `eventLoopUtilization`. And `markResourceTiming` asserts as Node does, then adds no entry and answers `undefined`: a page's resource-timing buffer belongs to the browser, and a fetch implementation that calls it when each response body ends (undici does) goes on working.

**`diagnostics_channel` is real JavaScript** ([`diagnostics-channel.ts`](diagnostics-channel.ts)):
one channel per name held by a `WeakRef`, `bindStore`/`runStores` over `AsyncLocalStorage`, and
`tracingChannel`. A subscriber that throws surfaces on the next tick, as in Node.

**The run-time `require` resolves as Node 24 does, in the app's own folder**
([`cjs-loader.ts`](cjs-loader.ts), behind `createRequire` and a forked child's global
`require`). A file is read with the shim's `readFileSync` (so it works on a page as well as in a Worker)
and evaluated as a function expression in `Module.wrapper`'s text, with `(exports, require, module, __filename, __dirname)`,
the head on the file's first line so that a stack frame names the file's own line.
That evaluation needs the served CSP's `'unsafe-eval'`, which a page's document and the child
host's document both carry, and a Worker started from a `blob:` URL inherits; where a CSP refuses
it the call fails with a named error, never silently. A bare name is answered from
[`cjs-builtins.ts`](cjs-builtins.ts)'s table, or looked for as Node looks for a package: in the
`node_modules` folders from the requiring file's folder up to the app's root, through each
package's `exports`, `main` and `index`, and failing `MODULE_NOT_FOUND` with Node's message and
`requireStack`: `ws`'s `try { require('bufferutil') }` depends on that code. Nothing outside the
app's own folder is searched, so a package is found there only when something wrote it at run
time. `child_process`, `wasi`, `worker_threads` and `electron` are left out of the table, since
each stands on machinery a loader should not pull into every bundle; `registerBuiltin` adds
one. Every module's `require` shares one cache, keyed by resolved path. Cycles return the partial
exports as Node does, and a module that throws is dropped from the cache.

**Resolution is Node 24's, from its own source, held to Node by comparison**
([`module-resolution.ts`](module-resolution.ts), [`module-esm-resolve.ts`](module-esm-resolve.ts),
[`module-package-json.ts`](module-package-json.ts), [`module-resolve-statics.ts`](module-resolve-statics.ts)).
`_resolveFilename`, `_findPath`, `_resolveLookupPaths`, `_nodeModulePaths`, `_initPaths`, `_pathCache`,
`globalPaths` and `findPackageJSON` follow `lib/internal/modules/cjs/loader.js` and the `exports` and `imports`
resolution it shares with `import`, over the app's own fs; every call between them goes through `Module`, so a function
a library puts on one is the one the others call, and `Module._stat` and `Module._readPackage` are replaceable, with
Node's one experimental warning. The tests of `tests/module-resolve*.test.ts` build one folder tree twice, in a real
temporary folder for Node and in a fake app fs for this code, and each lookup of the corpus must give the same answer,
the same error (class, code, message, `requireStack`, path fields) and the same warnings, and the same
`Module._pathCache` afterwards. What differs on purpose: only the app's own folder is searched (no install prefix, no
home folder, no `NODE_PATH` entry outside it), a request for a `.node` file is answered as written, `package.json` is read
again on each lookup where Node keeps it for the process, the conditions are fixed (`--conditions` has no effect), a file
that a page can only find by reading is read once and handed to the load that follows, and Node's deprecation
DEP0151 (an ES-module `main` read as CommonJS) is not emitted.

**`module` is `Module`, the class a `require` is built on** ([`module.ts`](module.ts)): the default export is the constructor
function itself, as in Node, so `require('module') === require('module').Module`, `new Module(id, parent)` has Node's
fields and `Module.call(this, id, parent)` works for a library that inherits from it. Its static members are assigned
in `module.ts`, one name per line, so a function an app replaces there (`Module._load`,
`Module._resolveFilename`, `Module._extensions['.ts']`) is what every later `require` calls. The class is
[`module-class.ts`](module-class.ts) (`load`, `require`, `_compile`, `parent`, `wrap`, `wrapper`), the order a request is
answered in [`module-load.ts`](module-load.ts) (`_load`, the `.js`, `.json` and `.node` handlers, `createRequire`, `_preloadModules`, `runMain`), where a
request is looked for [`module-resolve.ts`](module-resolve.ts), the evaluation of a file's text
[`cjs-loader.ts`](cjs-loader.ts), and the two points other code hooks into [`module-hooks.ts`](module-hooks.ts):
`resolveWithHooks` and `loadWithHooks` are the identity while nothing is registered, and `observeLoad` calls each function
pushed onto `loadObservers` with a file's name and text just before `_compile` evaluates it. A member Node has and this
package has not built is the generated stand-in of [`generated/module.ts`](generated/module.ts), which refuses by name
when called.

**`module.registerHooks` runs Node's own chain over the loader's two seams** ([`module-customization.ts`](module-customization.ts),
which `resolveWithHooks` and `loadWithHooks` of [`module-hooks.ts`](module-hooks.ts) call). The chain, its context objects, its
validation and its error codes are those of Node 24.11.1's `lib/internal/modules/customization_hooks.js`: hooks run
last-registered first, each holds the one before it as `nextResolve` or `nextLoad`, an answer that does not call it must say
`shortCircuit: true`, and a request keeps the chain it began with when a hook registers or deregisters another while it runs.
A resolve hook sees the request as written, the importer as a `file:` URL (`parentURL`) and the conditions of a `require`
(`require`, `node`, `node-addons`, `module-sync`); a load hook sees the module by URL, its format (from its extension and the
`type` of its package, or what a resolve hook named) and the same conditions, and may answer text or bytes. A builtin is
`node:<id>` to a resolve hook, as in Node. Different: only a `require` or an `import()` that this package's loader serves
meets a hook; a load hook is not called for a builtin, where Node calls it with the format `builtin`; and the loader's
resolution takes the request alone, so a hook that passes its own `conditions` on does not change which file is found.

**`import()` of a name made at run time, and `require()` of an ES module, are evaluated here**
([`module-import.ts`](module-import.ts)): the module's text is rewritten into a generator function
([`module-esm-transform.ts`](module-esm-transform.ts), line for line, so a stack names the right line), its imports are linked
before anything runs, and the graph is evaluated in Node's order. A namespace is an object of accessors.
`module.register` runs Node's asynchronous hook chain ([`module-register.ts`](module-register.ts)) over the same `import()`
calls, on the page itself rather than a thread of its own.
`syncBuiltinESMExports()` does nothing and returns `undefined`: the
named exports of a module here are fixed bindings of its own source, so a function patched onto the default object is not what
a later named import names, where Node updates it (`tests/module-hooks.test.ts` shows both).
`tests/module-hooks-chain.test.ts` runs the same hooks and files through Node's `require` and this loader and compares what
each hook was called with and what each mistake throws.

**`module.stripTypeScriptTypes` is Node's wrapper over Node's engine** ([`module-typescript.ts`](module-typescript.ts)):
`amaro` 1.1.4, the version `process.versions.amaro` names, MIT, with the Apache-2.0 `@swc/wasm-typescript` compiled into it.
Its options, argument checks, experimental warning, `ERR_INVALID_TYPESCRIPT_SYNTAX` and `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`
(with the snippet in the stack) are those of `lib/internal/modules/typescript.js`, and the output is byte for byte Node's
(`tests/module-typescript.test.ts`). Amaro builds a 2.6 MB WebAssembly module when it is first required, so the first call
requires it and an import of `module` does not: a bundle holds its 3.5 MB as source (and each Worker's runtime parses it: about
12 ms in Node 24's V8) but builds the engine only in a program that calls the function. Provisional: that first call compiles the module
synchronously, which a page limits by size on its main thread and a Worker does not; a main-thread run in a browser would
settle it.

**`process` is the global, with forwarding named exports** ([`process.ts`](process.ts)): the default
export is the global itself, so a bundled `require('process') === process`. The named function members
forward to the global at call time, and the data members are what the global holds when the module
loads.

**`process.getBuiltinModule`, `binding` and `loadEnvFile` read their data from slots, not imports.** `globals.ts`
installs `process` and may import nothing, so these three look up, at call time, what a module of the page set on the realm's
global as it loaded. `getBuiltinModule` reads a function under `Symbol.for('orivon.process.builtins')`, which
[`process-lookups.ts`](process-lookups.ts) sets from [`cjs-builtins.ts`](cjs-builtins.ts)'s registry: a bundle that never loads
the registry (nothing in it does a run-time `require`, imports `module`, or starts a forked child) answers `undefined`, and
the list of Node's ids, with the four that need the `node:` prefix, is that file's, held to the running Node by
`tests/process-builtins.test.ts`. `binding` and `loadEnvFile` do not need the registry: the module that holds the data hands it
over from [`process-slots.ts`](process-slots.ts) as it loads. `util.ts` registers the parser of `util.parseEnv`
(`'orivon.process.parseEnv'`) and `util.types` as a part; `os.ts` registers itself, `crypto.ts` and `zlib.ts` their `constants`,
and `fs/fs.ts` its own into the same object of parts (`'orivon.process.parts'`). `binding` assembles `util`, `os` and
`constants` from the parts there are, and `trace` and `internal` are tables of `globals.ts`. A bundle holds the parts of the
modules it holds and no others, so a bundle that uses none of the three lookups carries a registration call per module and
nothing else; one with no `util` reads the file in `loadEnvFile` and refuses by naming the parser.
`tests/process-lookups-page-build.test.ts` in `../bundler` builds such a bundle through the plugin and runs it.
What a module starts and the process should list as pending (`getActiveResourcesInfo`)
is registered under `Symbol.for('orivon.process.resources')`; the shim's own timers need no entry.

**Four members that `express` and `got` reach through their dependencies are answered, not
refused.** `url.Url` is the legacy class (`parseurl` builds one with `new Url()`), `StringDecoder` is
a function that `StringDecoder.call(this, encoding)` can extend (`iconv-lite` does, for every body
`body-parser` reads), `buffer.isUtf8` and `isAscii` exist (`ws` prefers them, and destructuring a
refusing stand-in would have made it pick one that throws), and `util.types.isProxy` returns false,
since a Proxy cannot be told from its target in userland (a request timer asks it of every socket).

**`crypto`'s prime functions are JavaScript over BigInt** ([`crypto-prime.ts`](crypto-prime.ts) holds Node's arguments,
options, results and errors; [`crypto-prime-math.ts`](crypto-prime-math.ts) the arithmetic). A number is tested by trial
division with the primes below 2000, then by Miller-Rabin: exact below 3.3e24, and above it to base 2 and to
`checks` random bases (64, or 128 above 2048 bits, for `checks: 0`, as OpenSSL does). A search draws random numbers of
the size with the top two bits set (the top bit alone when `add` is given), or walks the numbers of the class `p = rem
(mod add)` from a random member. The callback forms run the same steps in slices of about 8 ms between turns of the
event loop: a page stays responsive, but nothing runs on another thread. `bits` is always exact, so a request no
prime of that size fits throws `ERR_OUT_OF_RANGE`, where OpenSSL searches forever or answers a longer prime. Nothing
here is constant-time.
**`path.posix` and `path.win32` are Node's own code.** [`path-node.ts`](path-node.ts) holds the `posix` and `win32`
objects of Node 24.11.1's `lib/path.js`, sharing its `normalizeString`, `_format` and validators, with its primordials
written as the methods they call and its validators as [`../arg-errors.ts`](../arg-errors.ts)'s errors, so each answer
and each error is Node's, and so are the functions' names and lengths; Node's copyright and permission notice stay at its
top. The guest is POSIX, so `posix.resolve` reads `process.cwd()` as it is, and `win32.resolve` reads it as a POSIX path and
rewrites its slashes, as Node does on a POSIX host. `matchesGlob` ([`path-glob.ts`](path-glob.ts)) is `minimatch` called
with the options of Node's `lib/internal/fs/glob.js`, which is case-sensitive here because Node turns case folding on
only for a macOS or Windows host and the guest is Linux. `_makeLong` is `toNamespacedPath`, which answers the path
unchanged on POSIX. [`path.ts`](path.ts) wraps `posix` as the module's default export, with `posix` and `win32.posix`
pointing back at it. The tests hold each flavour to the calls Node's own `test-path-*.js` make
(`tests/path-posix-cases.ts`, `tests/path-win32-cases.ts`) and, on Node 24.11.1 on Linux, to Node beside it over generated
paths and over every kind of value that is no path.

**`module`'s source maps and compile cache.** `SourceMap` ([`module-source-map.ts`](module-source-map.ts)) is Node
24.11.1's class (`lib/internal/source_map/source_map.js`) with its primordials written as the methods they call: the
parser, `findEntry`, `findOrigin`, index maps with `sections` and the base64 VLQ decoder are Node's own, so each answer
and each error of a bad payload is Node's; the V8 and Blink notices of that file stay at its top.
`setSourceMapsSupport` and `getSourceMapsSupport` ([`module-source-maps.ts`](module-source-maps.ts)) keep Node's one
flag as a frozen object with no prototype, checked as Node checks it, in the registered slot
`Symbol.for('orivon.process.sourceMaps')` that `process.sourceMapsEnabled` and `process.setSourceMapsEnabled` read and write
too (`setSourceMapsEnabled(v)` is `setSourceMapsSupport(v, { nodeModules: v, generatedCode: v })`). `findSourceMap`
([`module-find-source-map.ts`](module-find-source-map.ts)) sees only a file the shim's loader evaluated while the flag
was on: the loader hands each file to `observeSourceMap`, which reads its last `//# sourceMappingURL=` (a data URL, or a
file beside it in the app's own fs; a file under `node_modules` only with `nodeModules`) and its `//# sourceURL=`.
Node takes both from the engine's own scan of the script, which never reads a string; here they are found by pattern
with the engine's rules for a value, and a `//#` after code inside a string or a comment on its line is skipped, so
only one inside a template literal or a block comment that spans lines is taken for a comment. `generatedCode` is kept
and does nothing, since code a page passes to `eval` is never seen, the page's own bundle and ES modules never reach the
loader, and `error.stack` is never rewritten. The compile cache ([`module-compile-cache.ts`](module-compile-cache.ts))
answers as Node does with the cache switched off: a page has no code cache, so `enableCompileCache()` reports
`DISABLED`, `getCompileCacheDir()` is `undefined` and `flushCompileCache()` has nothing to write, each with Node's
argument checks. `module.constants` is Node's `{ compileCacheStatus }`.
`tests/module-source-map.test.ts`, `module-source-maps.test.ts`, `module-find-source-map.test.ts` and
`module-compile-cache.test.ts` run Node beside each (the flag and the cache in a child process, since turning source
maps on changes how Node writes its own errors).

**The legacy `url` API is Node's own code, and its IDNA is the platform's.** [`url-legacy.ts`](url-legacy.ts) holds the
`Url` function and `parse`, `format`, `resolve` and `resolveObject` of Node 24.11.1's `lib/url.js`, with its primordials
written as the methods they call, its validators and `ERR_INVALID_URL` as this package's errors, and the host and path
rules, the auto-escaping, the dot handling of a resolve and the twelve fields of a parsed URL as Node has them (`Url` is a
plain function with enumerable methods on its prototype, so an inspected result prints as `Url {`). Node's copyright and
permission notice stay at its top. `url.format` of a WHATWG `URL` with the options object rebuilds the `href` as ada's
formatter does (no fragment, no search, no credentials, the host as Unicode). `url.parse` prints DEP0169 once and an invalid
port DEP0170 once, through `process.emitWarning`, unless `process.noDeprecation` is set; Node leaves DEP0169 out for a call
made from a file under `node_modules`, which a bundle has no path to tell. [`url-idna.ts`](url-idna.ts) is the
domain conversion: `domainToASCII` and `domainToUnicode` run the host parser of the platform's `URL` on a special scheme, as
Node's C++ does with ada, so the engine's IDNA tables decide which domains pass; the RFC 3492 decoder that shows an `xn--`
label as Unicode is the one part written here, and `toASCII` (what `url.parse` calls on a host) lets the same parser judge
a label that is not plain ASCII or begins with `xn--`, keeping it from reading a host as an IPv4 address or refusing a control
character that ada lets stand. The tests hold the module to Node beside it over Node's own test inputs and over seeded
sweeps (`tests/url-legacy-cases.ts`, `tests/url-legacy.test.ts`, `tests/url-legacy-sweep.test.ts`,
`tests/url-idna.test.ts`); they run on Node's `URL`, which is ada, so Chromium's own tables are not seen by them.

**`querystring` is Node's own code.** [`querystring.ts`](querystring.ts) is `lib/querystring.js` of Node 24.11.1 (`parse`,
`stringify`, `escape`, `unescape`, `unescapeBuffer`, `decode` and `encode`) with its primordials written as the globals
they name, and [`internal-querystring.ts`](internal-querystring.ts) its `internal/querystring` (the percent-encoder that
`escape` and the legacy `url.format` share, and the hex-digit table `parse` reads). `parse` and `stringify` read `escape`
and `unescape` from the module's object when they run, so an app that replaces either on `require('querystring')` changes
them as in Node, and the functions keep Node's names (`qsEscape`, `qsUnescape`) and lengths. A malformed escape is decoded
from the bytes `unescapeBuffer` makes, read as UTF-8 by a `TextDecoder` that keeps a leading U+FEFF, which is what
`Buffer.prototype.toString` shows, so the answer does not depend on the page's `Buffer` decoder. `tests/querystring-differential.test.ts`
holds every function to Node beside it over seeded input: separators and assignments of more than a character,
`maxKeys`, a custom `decodeURIComponent` (and one that throws), a replaced `escape` or `unescape`, a lone surrogate, wide
characters beside a malformed escape.
**`util.inspect`, `format`, `formatWithOptions`, `stripVTControlCharacters`, `styleText` and `debuglog` are Node 24.11.1's own
code.** [`util-inspect.ts`](util-inspect.ts) is `lib/internal/util/inspect.js` and [`util-format.ts`](util-format.ts) its
`format`; [`util-inspect-width.ts`](util-inspect-width.ts) measures a string's columns by a table read from Node's ICU
([`util-inspect-width-table.ts`](util-inspect-width-table.ts), checked code point by code point in
`tests/util-inspect-width.test.ts`); [`util-style.ts`](util-style.ts) and [`util-debuglog.ts`](util-debuglog.ts) are
`styleText` and `debuglog`, which write to `process.stderr` and read `NODE_DEBUG` once, when the module loads, as Node does
at start. Node's primordials are the intrinsics of [`util-primordials.ts`](util-primordials.ts), taken when it loads (every
pattern is hardened as Node's `hardenRegExp` does, and `SafeMap` and `SafeSet` keep the methods of load time), so an app that
replaces `Array.prototype.push`, `RegExp.prototype.exec` or `Map.prototype.get` afterwards changes no answer
(`tests/util-inspect-tamper.test.ts` breaks each in turn). `internalBinding('util')` is
[`util-inspect-bindings.ts`](util-inspect-bindings.ts), whose header lists the four answers a script cannot read.
`tests/util-inspect-limits.test.ts` pins each: a Promise always prints
`<pending>`, a live Proxy is read through its traps (and `showProxy` prints its target), a Map or Set iterator and a
WeakMap or WeakSet print `<items unknown>`, and an object a class made, whose prototype was removed, is named `Object`. A typed array of more than 65,536 elements
prints none of its named string properties, since listing them lists every index ([`listed-keys.ts`](listed-keys.ts)).
The platform's own `URL` and `URLSearchParams` carry no Node `inspect.custom`, so `util-inspect.ts` holds Node's two
inspectors for them, written over their public accessors and `forEach` (`tests/util-inspect-url.test.ts`). Every other
platform class prints as the engine shows it (`Blob {}`, `Event { isTrusted: [Getter] }`): the `inspect` row of
`src/shim/support.json` lists them. `tests/util-inspect.test.ts` and `tests/util-format.test.ts` hold the port to `node:util` over the corpus of
`tests/util-inspect-cases.ts`, in 24 sets of options. No package stands under the engine: `node-inspect-extracted` prints what Node prints for 4,683 of that corpus's 4,872
cases, the port for all 4,872.

**A `vm` context is a scope in front of the page's realm, not a second realm, and not a security boundary.**
[`vm-context.ts`](vm-context.ts) keeps a registry of the objects `createContext` made contexts and the engine that runs
code in one: a script runs as a direct `eval` inside two `with` statements ([`vm-scope.ts`](vm-scope.ts)), the first over a
proxy of the sandbox (so `this`, `globalThis` and a free name all read and write it) and the second over a guard that
answers for a name that is a property of the page's global: it reads as `undefined` there (Node throws ReferenceError), and an undeclared assignment creates a property of the sandbox. A top-level `let`, `const` or `class` of a page script is found by name, since it is no property of the global.
`acorn` ([`vm-source.ts`](vm-source.ts)) reads each script once: `var` and function declarations end on the sandbox
(the functions through a second evaluation of their text alone, so they exist before the script runs), `let`, `const` and
`class` bindings stay in the context for later scripts through closures made beside the declaration, and a dynamic
`import()` is renamed to the engine's own handler. Every change to the text keeps the line breaks and every character
before it where it was, except that a `let`, `const` or `class` declaration is followed by a call that records it, which
moves the rest of its line, so a stack frame names the line the caller wrote. The intrinsics are the page's own, so the
code can reach the page and `orivon` (`({}).constructor.constructor('return globalThis')()`), and `[] instanceof Array`
holds inside; a context's `console` has Node's method names and prints nothing. The row of `support.json` says what else
differs. `Script#createCachedData` returns the shim's own marker and the source's length, not engine data. The entry
points the rest of the module builds on are `contextRecordOf`, `evaluateIn`, `functionIn` and `scopeOf`;
[`vm-script.ts`](vm-script.ts) holds `Script` and the calls that run one, [`vm-options.ts`](vm-options.ts) checks the
options as Node does, and [`vm.ts`](vm.ts) assembles the module. `tests/vm-context.test.ts` runs the same cases on Node's
`vm` and the shim's and asserts the differences by name.

**A `timeout` is clock checks written into the script** ([`vm-timeout.ts`](vm-timeout.ts)). Nothing can interrupt a
synchronous run, so only a run with a `timeout` gets its text rewritten: a check at the head of each loop body and
function, one that always reads the clock at the head of each `catch` and `finally`, and the argument of a direct `eval`
read the same way as it arrives. The checks are a property of the page's global under the reserved prefix, and cost
nothing but a length test once no timed run is going on. `tests/vm-timeout.test.ts` runs each case on Node's `vm` too.

**`vm.compileFunction`, `vm.measureMemory` and `vm.constants` sit beside the context engine.**
[`vm-function.ts`](vm-function.ts) makes the function as an anonymous function expression, so `toString()` and `name` are
Node's, after `new Function` has read the parameters and the body on their own (the engine's own syntax error, and no body
that closes the wrapper); a `parsingContext` evaluates that text through `evaluateIn`, and `contextExtensions` become one `with`
layer each, the last innermost, in front of the parameters. [`vm-memory.ts`](vm-memory.ts) answers `measureMemory` from
`performance.measureUserAgentSpecificMemory()` or Chromium's `performance.memory`, the page's numbers and never a context's.
[`vm-constants.ts`](vm-constants.ts) holds the two symbols and the frozen object that `vm.constants` is. The tests
`tests/vm-function.test.ts`, `tests/vm-memory.test.ts` and `tests/vm-constants.test.ts` run Node's `vm` beside the shim's.

**`util`'s MIME types, diff, dotenv parser and call sites are Node's code or Node's grammar, held to Node.**
[`util-mime.ts`](util-mime.ts) is `MIMEType` and `MIMEParams` of `lib/internal/mime.js` (the WHATWG MIME Sniffing parser, with
the parameters parsed on first use), [`myers-diff.ts`](myers-diff.ts) is `lib/internal/assert/myers_diff.js` (`myersDiff`,
`printMyersDiff`, `printSimpleMyersDiff`: `util.diff` in [`util-diff.ts`](util-diff.ts) is built on it),
and [`dotenv.ts`](dotenv.ts) is Node's C++ dotenv grammar (`util.parseEnv`) written as
the same steps over one string, quirks included. Each is tested against `node:util` beside it over hand-written and seeded
inputs. [`util-call-sites.ts`](util-call-sites.ts) is the one that cannot match: `getCallSites` parses the text of the page's
own V8 stack, so positions are the bundle's and no more frames come back than the page's `Error.stackTraceLimit`, which it
never changes; the test parses the real stack text of a child `node` and compares it with Node's own answer for each kind of
frame. Its `setTraceSigInt` keeps nothing, and reads `isMainThread` from the registered symbol of
[`../worker/symbols.ts`](../worker/symbols.ts), a leaf module, rather than importing `worker-threads.ts`.

**Deep comparison is Node's own algorithm, once** ([`deep-equal.ts`](deep-equal.ts)): a port of Node 24.11.1's
`lib/internal/util/comparisons.js`, with its primordials written as the intrinsics they hold and its binding calls as plain
JavaScript. It exports `isDeepEqual(a, b, strict)`, `isDeepStrictEqual(a, b, skipPrototype?)` and
`isPartialStrictEqual(actual, expected)`, which `util` and `assert` share, so two URLs, two functions, two WeakSets, a
regexp's `lastIndex`, float zeros and `NaN`, sets and maps by Node's pool algorithm and a sparse array are answered as Node
answers them, and so are a `KeyObject`, by `equals()`, and a `CryptoKey` of the shim's `subtle`, by its flag, algorithm, usages
and material. The material of the page's own `crypto.subtle` keys cannot be read, so two different objects of those are unequal.
A platform object whose state the engine keeps is compared as a plain object (two different `Event`s are equal); a
typed array of more than 65,536 elements is not asked for named own properties (the engine lists every index of one with
them, which costs 170 ms per million and fails at ten million). `isNativeError` is the one of
[`brand-checks.ts`](brand-checks.ts), which `util.types` and `inspect` ask too. `tests/comparisons-node.test.ts`
runs Node's `util.isDeepStrictEqual` and `assert`'s `deepEqual`, `deepStrictEqual`, `Assert({ skipPrototype })` and
`partialDeepStrictEqual` beside it over a corpus of every kind of value and over seeded random pairs, each way round.

**`util.parseArgs` is Node's parser** ([`util-parse-args.ts`](util-parse-args.ts)): `lib/internal/util/parse_args` ported
whole, so `options`, `strict`, `allowPositionals`, `allowNegative`, `tokens`, `default`, the null-prototype `values` and
every `ERR_PARSE_ARGS_*`, `ERR_INVALID_ARG_TYPE` and `ERR_INVALID_ARG_VALUE` message are Node's. With no `args` it slices
`process.argv` where Node does (after the script, or after the executable when `process.execArgv` holds `-e`, `--eval`, `-p`
or `--print`), and the shim's `process.argv` is empty, so an app passes its arguments. `tests/util-parse-args.test.ts`
holds it to Node's own `parseArgs` over a corpus of usage and of every configuration error and over seeded argument lists.

**`console.Console` and `timers/promises` are Node 24.11.1's own code.** [`console-class.ts`](console-class.ts) is
`lib/internal/console/constructor.js`: `new Console(stream)` and `new Console({ stdout, stderr, colorMode, inspectOptions,
groupIndentation, ignoreErrors })`, the per-instance bound methods, `Symbol.hasInstance` (so the page's console is an instance
of it, as Node's global is), `log`, `table`, `group`, `count`, `assert` and `dir` over [`util-format.ts`](util-format.ts) and
[`util-inspect.ts`](util-inspect.ts), the grid of [`console-table.ts`](console-table.ts) (`internal/cli_table`) and the timers of
[`console-time.ts`](console-time.ts) (`time`, `timeEnd`, `timeLog`, reading `process.hrtime` at call time). Its differences from
Node are the ones the `console` rows of [`../support.json`](../support.json) state: a stream with no `once`, `listenerCount` or
`removeListener` is written to directly where Node throws, a Map or Set iterator prints a `table` with no rows, and no trace
event is written for `count` and `time`. [`console.ts`](console.ts) sets `Console` on the page's console when it loads.
[`timers-promises.ts`](timers-promises.ts) is `lib/timers/promises.js` over the page's timer functions, which it reads from
`globalThis` at call time so a wrapper installed on `setTimeout`, `setInterval` or `setImmediate` after load still sees every
call; [`abort-error.ts`](abort-error.ts) is Node's `AbortError`. Its difference from Node is the one its rows state: `ref: false` unrefs a handle that holds nothing open on a page. `setInterval` is an async
generator, which gives Node's queueing and its count of missed ticks without code of its own. The tests run Node's own `Console`
and `timers/promises` beside the shim (`tests/console-class.test.ts`, `tests/timers-promises.test.ts`) and compare output, errors
and call order.
**`assert` has Node's structure and writes Node's messages** ([`assert.ts`](assert.ts) and [`assert/`](assert/)): an `Assert`
class whose prototype carries every method, a module whose own functions are those methods (`assert.equal` is
`Assert.prototype.equal`, `assert.strict.equal` is `strictEqual`, `assert.ok` and `assert.strict.ok` are `assert`), and
`assert.strict`, in the property order Node sets them. [`assert/assertion-error.ts`](assert/assertion-error.ts) is
`lib/internal/assert/assertion_error.js`: the layout of every operator's message (one line, the stacked `+` and `-`
pair, the line diff over [`myers-diff.ts`](myers-diff.ts), the `simple` and `full` modes, the cuts at 50, 512 and 1,024),
the fields, a stack whose first line reads `AssertionError [ERR_ASSERTION]: message`, and an inspection that prints a long
`actual` or `expected` short; its values print through [`util-inspect.ts`](util-inspect.ts) with the options Node passes.
[`assert/equality.ts`](assert/equality.ts) holds `fail`, `ok`, the eight comparisons, `match`, `doesNotMatch` and
`ifError`, over the comparisons of [`deep-equal.ts`](deep-equal.ts); each reads its instance's `diff` and
`skipPrototype` through an optional chain, so a method taken off an `Assert` instance answers with the defaults, as Node's.
`assert.CallTracker` is the wrapper that warns once with `DEP0173`, through [`util-deprecate.ts`](util-deprecate.ts). A
page has no terminal, so no message carries a colour escape, and it cannot read the script that called `ok`: a falsy value
with no message fails with `false == true`, the text Node uses when it cannot read the source of the call. A value that
`util.inspect` cannot read as Node does (a Promise, a Proxy, a Map or Set iterator) prints as `inspect` prints it here, so a
message that shows one differs from Node's, and the table files the names whose messages print values as `different`.
`tests/assert-messages.test.ts` runs every comparison over every pair of about ninety values, and `fail`, `ok`, `match`,
`ifError`, `AssertionError` built by hand and the `diff` and `skipPrototype` options, through `node:assert` and the
shim, and requires the same class, message, fields, first line of the stack and printed form; `tests/assert-class.test.ts`
holds the members, their order, their identities and the options of `Assert` to Node's.

**`assert`'s checks of thrown values, `CallTracker` and `partialDeepStrictEqual` are Node 24.11.1's own code** (the files of
[`assert/`](assert/) that [`assert.ts`](assert.ts) assembles). [`expected-error.ts`](assert/expected-error.ts) is `throws`,
`rejects`, `doesNotThrow` and `doesNotReject` with Node's `expectedException`, `compareExceptionKey`, `expectsError`,
`expectsNoError`, `getActual` and `waitForActual`, so a class, a RegExp, a validation function, an object of values and an Error
are compared as Node compares them and the messages are Node's; [`call-tracker.ts`](assert/call-tracker.ts) is
`internal/assert/calltracker.js`; [`partial.ts`](assert/partial.ts) is `partialDeepStrictEqual` over `isPartialStrictEqual`;
[`argument-errors.ts`](assert/argument-errors.ts) words the argument errors every `assert` method and the `Assert` class raise
(`ERR_INVALID_ARG_TYPE` over a list of types, `ERR_AMBIGUOUS_ARGUMENT`, `ERR_INVALID_RETURN_VALUE`, `ERR_MISSING_ARGS`,
`ERR_CONSTRUCT_CALL_REQUIRED`, `ERR_UNAVAILABLE_DURING_EXIT`). Node calls the
checks of a thrown value as plain functions, so the `diff` option of an `Assert` instance never reaches them, and here it does
not either; `partialDeepStrictEqual` reads it from the instance it was taken from, through [`options.ts`](assert/options.ts).
`CallTracker` refuses `calls` while `process._exiting` is true, read when it is called. `rejects` and `doesNotReject` accept what
`util.types.isPromise` accepts (and an object with a `then` and a `catch`), so a promise whose prototype was removed is refused.
The tests (`tests/assert-expected-error.test.ts`, `assert-call-tracker.test.ts`, `assert-partial.test.ts`) run each call on
Node's `assert` beside it, over every kind of thrown value against every kind of `expected` and message, so the errors they raise
are held to Node's with this build's `AssertionError`.

**The names Node gives to a module it already has are the same object.** [`assert-strict.ts`](assert-strict.ts) is
`assert.strict` itself, [`path-win32.ts`](path-win32.ts) is `path.win32`, and [`sys.ts`](sys.ts) is `util`, each with
its members as named exports, so `require('assert/strict') === require('assert').strict` holds as in Node. Node prints
a deprecation warning when a file outside `node_modules` requires `sys` (DEP0025) or `punycode` (DEP0040); these modules
are evaluated as an app loads, whoever asks, so they print nothing, and their rows in `support.json` say so.

**`punycode`, `stream/consumers` and `node:sea` are Node's own code.** [`punycode.ts`](punycode.ts) is `lib/punycode.js`
(punycode.js 2.1.0, with its MIT notice) with types added; [`stream-consumers.ts`](stream-consumers.ts) is
`lib/stream/consumers.js` over the engine's `Blob` and a streaming `TextDecoder`, which headless Chromium answers as Node
does for every case measured, and whose `buffer` is the shim's `Buffer`; [`sea.ts`](sea.ts) answers outside a single
executable application, where `isSea()` is false and the four asset functions check their arguments and then throw
`ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION`. `sea` has no bare name: it is `node:sea` only. [`stream-web-classes.ts`](stream-web-classes.ts)
holds the 17 classes of `stream/web` as the engine's own globals, so a stream built from the module is an instance of the
global class; a class the engine lacks refuses by name when used. The modules called by their legacy names
(`_http_*`, `_stream_*`, `_tls_*`) are in [`legacy/`](legacy/README.md).

**`events`' statics are Node's, over the emitter of [`events-emitter.ts`](events-emitter.ts).** [`events.ts`](events.ts)
assembles the module, which is `EventEmitter` itself: `on` ([`events-on.ts`](events-on.ts), the async iterator with its
queue, watermarks, close events and `signal`), `addAbortListener` ([`events-abort.ts`](events-abort.ts)),
`getEventListeners`, `getMaxListeners` and `setMaxListeners` ([`events-listeners.ts`](events-listeners.ts)),
`EventEmitterAsyncResource` ([`events-async-resource.ts`](events-async-resource.ts), built on first read over the shim's
`AsyncResource`), and the statics the emitter reads as it runs: `errorMonitor`, the `captureRejections` accessor on the
function (Node's, over the prototype's `kCapture`), `captureRejectionSymbol` and `usingDomains`. The argument errors are
Node's, from [`events-validate.ts`](events-validate.ts). The `abort` listeners of `addAbortListener`, of `on`'s and `once`'s
`signal`, of `util.aborted` and of `timers/promises` run even when an earlier listener calls `stopImmediatePropagation()`,
as Node's do ([`events-resist.ts`](events-resist.ts): the method is wrapped once, when the first such listener is added).
Two things a page cannot do, and what is done instead: a
platform `EventTarget` keeps its listeners out of reach, so `getEventListeners` answers `[]` for one and `setMaxListeners`
keeps the count under Node's own symbol without ever warning; and
`EventEmitterAsyncResource` has the shim's async ids. [`tests/events-statics.test.ts`](tests/events-statics.test.ts) runs
each beside `node:events`.
**`zlib`'s classes are Node's, over the libraries Node is built with.** [`zlib-base.ts`](zlib-base.ts) is Node's
`ZlibBase`, ported as a function constructor over the page's `stream`: it validates the options and the flush levels, runs
the write loop against a handle with the binding's surface, and has `flush`, `close`, `reset` and the one-shot helpers. It knows no codec.
[`brotli.ts`](brotli.ts) adds `Brotli`, `BrotliCompress` and `BrotliDecompress` with Node's parameter checks and the eight
exports, over the engine of [`../brotli/`](../brotli/README.md); [`../zstd/zstd.ts`](../zstd/zstd.ts) does the same for the
eight Zstd exports, over the engine of [`../zstd/`](../zstd/README.md). [`zlib-constants.ts`](zlib-constants.ts) holds
`zlib.constants` and the flat names beside it, [`zlib-codes.ts`](zlib-codes.ts) `zlib.codes`, and
[`zlib-crc32.ts`](zlib-crc32.ts) `crc32`. The gzip, deflate, inflate, raw and unzip classes are
[`zlib-classes.ts`](zlib-classes.ts), with Node's `Zlib` class between them and `ZlibBase` (it holds `params()`, and
Brotli's classes stand on it too), over the engine of [`../zlib/`](../zlib/README.md).

**`Buffer` is the `buffer` package's class with Node's members put on it.** [`buffer-node.ts`](buffer-node.ts)'s
`installNodeBuffer` replaces, on the class and its prototype, every static and prototype method of Node 24's
`lib/buffer.js` (the pool of 8 KiB that `from(string)`, `from(array)` and `allocUnsafe` cut slices from, `fill`, `indexOf`,
`compare`, `copy`, `toString` with its clamping of `start` and `end`, the `<encoding>Slice` and `<encoding>Write`
methods, `Symbol.species` answering a `Buffer`). The native binding Node calls is plain JavaScript here: the search, the
compare, the fill and the copy are written to Node's own rules, down to a UTF-16 search for a buffer that answers the
unit boundary below an odd length where it should answer -1. The seven encodings, `base64url` among them, are
[`buffer-encodings.ts`](buffer-encodings.ts); the integer and float accessors are [`buffer-numbers.ts`](buffer-numbers.ts), built
from the steps of Node's `lib/internal/buffer.js` so an out-of-range value, a non-integer offset and a missing `byteLength`
fail with the same error; the argument errors and validators are [`buffer-errors.ts`](buffer-errors.ts). It runs once per
class, so the page's own `Buffer` global (a separate evaluation of the package) and the frame's get it as the shim's
`require('buffer').Buffer` does, and a buffer made before keeps working. The class an app is handed is a function of
[`buffer-call.ts`](buffer-call.ts) over the package's prototype, because the package writes its call form inside its own
function: it takes the page global's place when the `buffer` module loads, and a reference to the global taken before
has the same methods and prototype but keeps the package's call form. What the class keeps of the package is what an
app already reaches: `_isBuffer`, `TYPED_ARRAY_SUPPORT`, an `isBuffer` that reads `_isBuffer` (so it holds across the page's
realms), `parent` and `offset`. `util.inspect` of a buffer with extra properties shows them in
full only when the inspector passes itself as the third argument, as Node's does. `buffer.constants`, `kMaxLength` and
`kStringMaxLength` are Node's numbers (2^53 - 1, and V8's 536870888); an allocation larger than the engine can
make fails with the engine's own error. A lone surrogate inside a string searched for makes Node 24.11.1 abort, so the tests never
search for one.

**`buffer.transcode` is Node's function over the platform's decoders** ([`buffer-transcode.ts`](buffer-transcode.ts)):
the four encodings Node's ICU converts between (`utf8`, `ucs2`/`utf16le`, `latin1`/`binary`, `ascii`), with each pair
answering as Node 24.11.1 does: `utf8` to `ucs2` and `ucs2` to `utf8` refuse a malformed input (`U_INVALID_CHAR_FOUND`),
`latin1` and `ascii` to `ucs2` widen each byte, and every other pair substitutes U+FFFD for what the source cannot decode
and `?` for what a single-byte target cannot hold, or nothing for a default-ignorable code point. An encoding Node has no
converter for (`hex`, `base64`) is `U_ILLEGAL_ARGUMENT_ERROR`. The tests hold it to Node beside it over random byte
strings and every one-byte and two-byte input.

**`buffer.resolveObjectURL` reads the page's `blob:` URLs through a synchronous request**
([`buffer-object-url.ts`](buffer-object-url.ts)): a page has no table of its object URLs, and `fetch` answers later, so
the one call that answers within the call is a synchronous `XMLHttpRequest`. A Window reads the bytes as
`x-user-defined` text, since it refuses a binary response type to a synchronous request; a Worker asks for an
`ArrayBuffer`. A URL the platform cannot read answers `undefined`, as Node does for a URL it does not know.

**`readline`'s key reader, cursor functions and history manager are Node's own code**, each file a port of one of Node
24.11.1's `internal/readline/*` and `internal/repl/history` with its notice at the top and its primordials written as the
methods they call. [`readline-utils.ts`](readline-utils.ts) has `CSI`, the `emitKeys` generator that turns characters into
`keypress` events, and the character-length and string helpers; [`readline-callbacks.ts`](readline-callbacks.ts) has
`cursorTo`, `moveCursor`, `clearLine` and `clearScreenDown`; [`readline-keypress.ts`](readline-keypress.ts) has
`emitKeypressEvents`; [`readline-history.ts`](readline-history.ts) has `ReplHistory`, whose history file is kept over the shim's
own `fs` and only when the caller asks for one. [`readline-symbols.ts`](readline-symbols.ts) holds the property the key reader
writes on the interface it feeds. `getStringWidth` and `stripVTControlCharacters` come from [`string-width.ts`](string-width.ts),
which is [`util-inspect-width.ts`](util-inspect-width.ts): Node's ICU build answers by Unicode property, which a page cannot
call, so the width of each code point is read from [`util-inspect-width-table.ts`](util-inspect-width-table.ts), a list of
ranges that `tests/support/width-table.ts` reads out of the Node that runs it. Node counts a string as the sum of its code
points' widths (a regional-indicator pair is 4, a joined family of emoji the sum of its members), so no sequence rule is
needed on top of the table. `tests/readline-leaves.test.ts` and `tests/string-width.test.ts` run Node's own functions beside
them: on every code point, on seeded random sequences, and on every escape sequence of the key table whole, byte by byte
and cut at seeded places.

**`readline.Interface` is Node's, in three layers.** [`readline-interface.ts`](readline-interface.ts) holds the port of Node
24.11.1's `lib/internal/readline/interface.js` and the legacy wrapper of `lib/readline.js`, with its primordials written as
the methods they call, its argument errors from [`events-validate.ts`](events-validate.ts) and Node's notice at its top.
`InterfaceConstructor` is a plain function, so `repl` can call it as `Interface.call(this, ...)`; the class `Interface`
that `readline/promises` extends sits on it and holds the symbol-keyed methods (`kTtyWrite`, `kRefreshLine`,
`kTabCompleter`, ...) with Node's async completer; the exported `Interface` is the function a program calls with or without
`new`, which carries the 23 underscore methods (`_ttyWrite`, `_refreshLine`, `_insertString`, ...), the 8 underscore accessors
over the symbol-keyed fields (`_prompt`, `_line_buffer`, `_sawKeyPress`, ...) and a completer that takes a callback. `Interface.name` is set outright, because a bundler renames a class
expression that shadows its binding. The line iterator is `events.on` with the `kFirstEventParam` option of Node's
`events`, which yields the line, not an array of arguments. The history manager, key table, width function and keypress
decoder are the leaf files beside it ([`readline-history.ts`](readline-history.ts), [`readline-utils.ts`](readline-utils.ts),
[`string-width.ts`](string-width.ts), [`readline-keypress.ts`](readline-keypress.ts)). Nothing is built and no listener is
installed when the module loads. [`tests/readline-interface.test.ts`](tests/readline-interface.test.ts) and
[`tests/readline-terminal.test.ts`](tests/readline-terminal.test.ts) run each scenario on `node:readline` and on this module
over a pair of `PassThrough` streams ([`tests/readline-support.ts`](tests/readline-support.ts)) and require the same output
writes, events, cursor positions and errors; the terminal test includes a corpus of wide, combining and emoji strings and a
seeded random sample of 2,000. One key is not Node's: Ctrl+Z with no `'SIGTSTP'` listener does nothing, as in Node on Windows,
where Node on Linux and macOS leaves raw mode and stops its process until `SIGCONT`, which a page cannot do to itself. The
test runs Node's interface with `process.platform` set to `win32` beside this one, and `support.json` files
`Interface` and `createInterface`, in both modules, as `different`.

**`readline/promises` is Node's, over that interface.** [`readline-promises.ts`](readline-promises.ts) ports `lib/readline/promises.js`
and `lib/internal/readline/promises.js`: the `Interface` whose `question` returns a promise (settled by the answer, or rejected
with an `AbortError` when its `signal` fires or Ctrl+C is typed in a terminal), `Readline`, which keeps cursor and clearing
writes until `commit()` and drops them on `rollback()`, and `createInterface`. `readline.promises` is the same object as
`require('readline/promises')`. `Readline` checks its stream with Node's own `isWritable`,
written there over the symbols `readable-stream` and Node's streams share, so it does not depend on the page's `stream`. [`tests/readline-promises.test.ts`](tests/readline-promises.test.ts)
runs every case on `node:readline/promises` and on this module and requires equal writes, results and whole errors.
Its `Interface` and `createInterface` share their names with the two in `readline-interface.ts`, and a bundle built without
`keepNames` renames one of each pair (`Interface2`), so each file sets `name` outright, and
[`../bundler/tests/readline-names.test.ts`](../bundler/tests/readline-names.test.ts) bundles both modules through the plugin
and compares the name of every function and class they export with Node's.


**`domain` is Node's `lib/domain.js`, installed by the first `Domain`.** [`domain.ts`](domain.ts) is the module with its
primordials written as the methods they call. Evaluating it does nothing, because the shared runtime evaluates every module as
every app starts: the `async_hooks` hook that follows asynchronous work, the capture callback, the `EventEmitter.usingDomains`
flag, the replacement of `EventEmitter.init` and `emit`, the `process.domain` accessor and the `newListener` handler on
`process` all come when the first `Domain` is made, so an app that never makes one pays nothing. Implicit binding is that hook,
so a domain follows an `AsyncResource`, a timer, an immediate, a tick, a microtask, a `then` and an `await` of code the
plugin reads. A rejection made inside a domain is noted with it, and delivered inside it. Node tells `after` only when a timer's, a tick's or an immediate's callback
returns, so the domain is still entered when `process._fatalException` takes an error the callback threw; the page's hooks tell
`after` as the callback unwinds, which would leave the domain first. The `after` that leaves a domain therefore keeps the stack
it left and the capture callback, and the error, if one comes straight after, puts that stack back before the domain's handler
runs; the next hook event or the end of the microtask drops it. Only a timer, an immediate, a tick and a microtask do that: an
`AsyncResource` scope tells `after` from a `finally` in Node as well, so an error thrown inside one is not the domain's. A
timer's callback that throws would be the page's own uncaught error, so the timer wrapper hands it to
`process._fatalException`; a throw the page does report (a DOM listener's) ends the domains left entered through the
page's `error` event, which `install` listens for, as Node's
`_errorHandler` does for every uncaught error. [`tests/domain.test.ts`](tests/domain.test.ts) runs each scenario in a page and in a Node beside it,
[`tests/domain-page-error.test.ts`](tests/domain-page-error.test.ts) holds the page's `error` event to ending a domain, and
[`tests/domain-inert.test.ts`](tests/domain-inert.test.ts) holds the evaluation to changing nothing.
**A stream's chunks and the callbacks of its writes are Node 24.11.1's** ([`stream-chunks.ts`](stream-chunks.ts)):
readable-stream 4 keeps Node 18's rules, so `Writable#write`, `end`, `Readable#push` and `unshift` are wrapped on the package's own
classes (`Duplex` holds copies of `write` and `end`, which are wrapped too). A stream that is not in object mode takes a
string, a Buffer, or any view of an ArrayBuffer (a TypedArray or a DataView, written as the Buffer over the same memory) and
refuses the rest with Node's `ERR_INVALID_ARG_TYPE` and its words, thrown by a write and reported through the stream's error path by
a push. The callback of a write, and the one of `end`, is called with `null` where the package calls it with nothing. The
package's other errors stay its own class (`error.constructor.name` is `NodeError`), which the `stream` row of
[`../support.json`](../support.json) states. `tests/stream-chunk-checks.test.ts` runs Node's streams beside the page's, and
`tests/stream-chunk-bundle.test.ts` does it from a page bundle, plain and minified.

**`setTimeout` and `setImmediate` carry `util.promisify`'s form, as Node's do.** Under `Symbol.for('nodejs.util.promisify.custom')`
each has an enumerable getter that answers the `timers/promises` function of the same name, so `promisify(setTimeout)(20, 'v')`
resolves with `'v'` and is `timers/promises`' own `setTimeout`. The page's own functions ([`../globals.ts`](../globals.ts)) read it
from a slot that `timers/promises` fills as it loads ([`process-slots.ts`](process-slots.ts)), which `util` imports for that reason; the
forwarders of `require('timers')` ([`timers.ts`](timers.ts)) carry the getter directly. A realm that loaded neither module answers
`undefined`, and `promisify` then wraps the function as it wraps any other. `tests/timers-promisify.test.ts` holds both to Node's descriptor and
answers.

**A console context is an object shaped as V8's.** [`console.ts`](console.ts) answers the page console's own `context(name)`
when it has one, which in Chromium is Node's 22 members in Node's order (`dirXml` spelled as Node spells it). A console with none gets an
object of the same members whose prototype is an empty object of its own, each a method of length 1 with no `prototype`, calling the
global console (`tests/console-global.test.ts`).

**`worker_threads.moveMessagePortToContext` is a port of a context over the channel of another.**
[`vm-port.ts`](vm-port.ts) takes the channel of the port with `detach()` ([`../worker/node-port.ts`](../worker/node-port.ts)) and
returns what Node's native port is: no emitter and no event target, `postMessage`, `start`, `close`, `ref`, `unref` and
`hasRef` only, delivering by calling its own `onmessage` after `start()` with an event of `data`, `target`, `type` and
`ports`. It asks whether an object is a context through [`vm-registry.ts`](vm-registry.ts), which `vm.ts` fills as it loads,
so `worker_threads` (and with it every thread's runtime) does not carry the context engine and its parser. A port in a
message reaches the context's code as a port of the context at any depth a structured clone enters, and `port.constructor`
refuses every call, as Node's does, so a script cannot make a port out of an object. The tests
`tests/vm-port.test.ts` run Node's `worker_threads` and `vm` beside the shim's and assert the differences by name.

## What a bundle's words bring in

`event-target-listeners.ts`, `process-bindings.ts`, `cjs-builtins-all.ts` and `cjs-builtins-sqlite.ts` are imported by no
module of the shim: the plugin adds them to a bundle whose own files name the feature
([`../bundler/README.md`](../bundler/README.md)). The listener recorder wraps the add and remove methods of
`EventTarget.prototype` in that bundle only, and keeps Node's list beside the platform's.
