# `src/shim/crypto-engine/`: the OpenSSL modules of `crypto`

**What lives here.** OpenSSL compiled to WebAssembly: its ciphers, under `createCipheriv`, `createDecipheriv` and the
encrypted private keys of `crypto`, and a second module for keys, MACs and derivation (below). Durable: WebAssembly and the page's own `buffer`, no Electron API.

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

The module counts in C `int`s, so no room past 2^31 - 1 bytes is asked of it, and `update` hands a long piece to it in
parts of 4 MiB in every mode but CCM, XTS and key wrap, which need it whole (and so take up to about 1 GiB here, where
Node takes 2 GiB).

The legacy provider is not built, as Node loads none of it: `bf`, `cast5`, `rc2`, `rc4`, `seed`, `idea`, single DES and
`desx` are named by `getCipherInfo` and refused with `ERR_OSSL_EVP_UNSUPPORTED`. The AES-CBC-HMAC ciphers are OpenSSL's
x86 assembly, so they run as AES-CBC with no padding over whole blocks, which is what they are without the TLS record
calls Node does not make.

## The key engine

A second module under HMAC, the `Sync` key derivations, ECDSA, EdDSA, RSA's exponentiation and key agreement, so a
program that only ciphers does not carry it. No source but OpenSSL's own is compiled: the module exports the library's
public functions, and the calls, the `OSSL_PARAM` arrays and the wiping of what they borrowed are TypeScript.

| File | Holds |
|---|---|
| `wasm-host.ts` | What both modules share as hosts: the WASI calls and the module's memory |
| `keys-engine.ts` | The instance, and `Scope`: what one call borrows, freed and wiped when it ends |
| `keys-mac.ts` | HMAC, PBKDF2, HKDF, scrypt, argon2 |
| `keys-bn.ts` | Modular exponentiation, for `DiffieHellman` |
| `keys-pkey.ts` | A key read from DER, and signing, verification, RSA and derivation with it |
| `keys-wasm.generated.ts` | The module, raw-deflated and in base64; generated |

The module is 2.1 MB, about 1 MB as the generated file carries it, compiled synchronously at the first call that needs
it. A program that names none of `crypto` carries neither module; one that imports `crypto` carries both.
scrypt and argon2 run in an instance of their own, which is dropped after, as a module's memory never shrinks.

To rebuild, set `WASI_SDK_PATH` and run
`ORIVON_WRITE_CRYPTO_KEYS_ENGINE=1 npx vitest run src/shim/crypto-engine/tests/keys-wasm.test.ts`.
