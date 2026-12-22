# `src/shim/zlib/`: the gzip and deflate engine of `zlib`

**What lives here.** The code under `zlib`'s gzip, deflate, inflate, raw and unzip members: the zlib Node 24.11.1 is
built with, Chromium's fork (`process.versions.zlib` 1.3.1-470d3a2), compiled to WebAssembly with wasi-sdk, `pako` behind
the same interface, and Node's binding object ported over both. Durable: WebAssembly and plain JavaScript, no Electron
API. The stream classes are Node's own, in [`../polyfills/zlib-classes.ts`](../polyfills/zlib-classes.ts) over
[`../polyfills/zlib-base.ts`](../polyfills/zlib-base.ts).

| File | Holds |
|---|---|
| `engine.generated.ts` | The module, raw-deflated and base64-encoded, with the fork's licence as a legal comment; generated, never edited by hand |
| `LICENSE.zlib` | zlib's licence and the fork's |
| `engine.ts` | Starting the module: synchronously at the first stream |
| `codec.ts` | One `z_stream` and the calls on it, as both libraries answer them |
| `wasm-codec.ts` | The codec over the module |
| `pako-codec.ts` | The codec over `pako`, with zlib's `deflateParams`, which `pako` lacks |
| `codecs.ts` | Which codec a new stream gets |
| `handle.ts` | Node's `binding.Zlib`, ported from `src/node_zlib.cc`: the gzip header `Unzip` looks for, further gzip members and zero padding, dictionaries, `params`, `reset`, `close`, and the error texts, codes and numbers |
| [`../../../scripts/build-zlib-engine.ts`](../../../scripts/build-zlib-engine.ts) | Builds the module from `deps/zlib` of the Node release and writes `engine.generated.ts` |

**What it depends on.** `pako`, and [`../polyfills/zlib-base.ts`](../polyfills/zlib-base.ts) for the handle's shape.
**What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).

## The bytes are Node's

Chromium's fork hashes differently from plain zlib, so its compressed bytes differ from plain zlib's; the module is
built from the fork, and `pako`'s default hash is the fork's. The fork's x86 and Arm paths are left out
(`CPU_NO_SIMD`): they change speed, not output. `tests/beside-node.test.ts` compares both codecs with Node.

## Two codecs

The module is small enough for a page's main thread to compile synchronously, so the first stream starts it, and a
`Sync` call works at its first use. A page whose policy refuses WebAssembly runs every stream on `pako`, so gzip and
deflate need no `'wasm-unsafe-eval'`; a host that compiles only asynchronously runs on `pako` until the module is ready.
A stream keeps the codec it started with.

A write's input stays where it is while the stream asks for more output space for it (`pako` reads the caller's array;
the module holds one copy), so a large write is compressed as one native call over the whole input would be.

## Rebuilding the module

It needs [wasi-sdk](https://github.com/WebAssembly/wasi-sdk) (`WASI_SDK_PATH` names its folder):

```bash
WASI_SDK_PATH=<wasi-sdk> node --experimental-strip-types scripts/build-zlib-engine.ts
```

or `ORIVON_WRITE_ZLIB_ENGINE=1 npx vitest run src/shim/zlib` with the same variable. The script fetches the Node release
tarball and checks its SHA-256; `ZLIB_SOURCE_DIR` names an unpacked `deps/zlib` instead.

## Licence

The zlib licence, and Chromium's BSD licence for the fork's own files: [`LICENSE.zlib`](LICENSE.zlib) holds both, and
the generated file opens with it as a legal comment (`/*!`), which esbuild keeps.
