# `src/shim/crypto-engine/`: the ciphers of `crypto`

**What lives here.** OpenSSL's ciphers compiled to WebAssembly, under `createCipheriv`, `createDecipheriv` and the
encrypted private keys of `crypto`. Durable: WebAssembly and the page's own `buffer`, no Electron API.

| File | Holds |
|---|---|
| `glue.c` | A provider of the module's own with the ciphers of OpenSSL's default provider and nothing else, and the `EVP_Cipher*` calls over it |
| `engine.ts` | One instance of the module for the page, instantiated at the first cipher, and `CipherContext`, a context of the library |
| `engine-wasm.generated.ts` | The module, raw-deflated and in base64; generated |
| `LICENSE.openssl` | The licence of the release, Apache 2.0 |

Node's argument checks, errors and stream are in [`../polyfills/`](../polyfills/): `crypto-cipher-handle.ts` and
`crypto-ciphers.ts`.

**What it depends on.** `browserify-zlib`, which inflates the module. **What it must never import.** `electron`, or
[`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).

## The engine

`scripts/build-crypto-engine.ts` compiles `libcrypto` of the OpenSSL release Node 24.11.1 embeds with wasi-sdk, without
assembly or threads, and links only what `glue.c` reaches. To rebuild after a change to the glue, the script or the
release, set `WASI_SDK_PATH` to an unpacked wasi-sdk and run
`ORIVON_WRITE_CRYPTO_ENGINE=1 npx vitest run src/shim/crypto-engine/tests/engine-wasm.test.ts`.

The module is compiled synchronously at the first cipher a program makes, as `createCipheriv` returns at once: Chromium
takes a synchronous compile of up to 8 MB on a page's main thread. A program that names no cipher does not carry it.

The legacy provider is not built, as Node loads none of it: `bf`, `cast5`, `rc2`, `rc4`, `seed`, `idea`, single DES and
`desx` are named by `getCipherInfo` and refused with `ERR_OSSL_EVP_UNSUPPORTED`. The AES-CBC-HMAC ciphers are OpenSSL's
x86 assembly, so they run as AES-CBC with no padding over whole blocks, which is what they are without the TLS record
calls Node does not make.
