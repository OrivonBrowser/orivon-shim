# `src/shim/brotli/`: the Brotli engine of `zlib`

**What lives here.** The code under `zlib`'s eight Brotli members (`BrotliCompress`, `BrotliDecompress`,
`createBrotliCompress`, `createBrotliDecompress`, `brotliCompress`, `brotliDecompress`, `brotliCompressSync` and
`brotliDecompressSync`): Google's reference Brotli library, v1.1.0, the version Node 24 embeds, compiled to WebAssembly
with wasi-sdk. Durable: WebAssembly and plain JavaScript, no Electron API. The stream classes are Node's own, ported over
[`../polyfills/zlib-base.ts`](../polyfills/zlib-base.ts) in [`../polyfills/brotli.ts`](../polyfills/brotli.ts); this folder
is what they drive.

| File | Holds |
|---|---|
| `engine.generated.ts` | The module, raw-deflated and base64-encoded, with the digests of what it was built from. Generated: never edited by hand |
| `LICENSE-brotli.txt` | The library's licence (MIT), which a bundle that holds the module ships |
| `engine.ts` | Starting the module (synchronously where the platform compiles it, asynchronously where it does not), and the memory regions its calls share |
| `handle.ts` | Node's `BrotliEncoder` and `BrotliDecoder` binding objects over the engine: `init`, `write`, `writeSync`, `reset`, `close`, and the error texts, codes and numbers Node's C++ reports |
| [`../../../scripts/build-brotli-engine.mjs`](../../../scripts/build-brotli-engine.mjs) | Builds the module from the library's C sources and writes `engine.generated.ts` |

**What it depends on.** [`../errors.ts`](../errors.ts), [`../node-errors.ts`](../node-errors.ts), `pako` (to inflate the
module) and the `ZlibHandle` type of [`../polyfills/zlib-base.ts`](../polyfills/zlib-base.ts). **What it must never import.**
`electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).

## What it does

**The bytes are Node's.** The library is the one Node embeds, compiled from the same sources, and the handle makes the
same calls with the same operations, so the output of a stream is byte for byte what Node's writes for the same input,
options and flushes. The unit tests compare the two over every quality, window, block size, mode, size hint,
context and large-window setting, over streams flushed in between, and over decompression of what Node writes.

**The engine starts by itself.** The first Brotli stream (or one-shot call) compiles the module with a synchronous
`new WebAssembly.Module`. A platform that refuses that for a module of this size (a window's main thread in some engines)
makes the stream start it asynchronously instead: its writes wait for the engine, so `brotliCompress` with a callback,
`brotliDecompress` and every stream work there as they do anywhere. What cannot wait is `brotliCompressSync` and
`brotliDecompressSync`: they refuse by name (`OrivonShimError`, `not-built`) until some asynchronous use has loaded the
engine, and work from then on. A parameter the library refuses (`ERR_ZLIB_INITIALIZATION_FAILED`) is thrown by the
constructor whether the engine starts at once or late: a decoder has no parameter past its second, and the encoder's
`BROTLI_PARAM_DISABLE_LITERAL_CONTEXT_MODELING` is 0 or 1, so the handle refuses those without waiting for the engine.

**An input is fed to the library in slices of 1 MiB**, so the module's memory holds a slice and a chunk of output, never a
whole large input.

**The library's memory is freed** when a stream is closed or destroyed, and when a stream nobody closed is collected. A
WebAssembly memory never shrinks, so the pages a very large window (quality 11 with `BROTLI_PARAM_LGWIN` 24) once
needed stay reserved for the life of the page.

## Rebuilding the module

`engine.generated.ts` is rewritten only through its build. It needs [wasi-sdk](https://github.com/WebAssembly/wasi-sdk)
(`WASI_SDK_PATH` names its folder) and a checkout of [Brotli v1.1.0](https://github.com/google/brotli/tree/v1.1.0)
(`BROTLI_SRC`):

```bash
WASI_SDK_PATH=<wasi-sdk> BROTLI_SRC=<brotli checkout> node scripts/build-brotli-engine.mjs
```

or `ORIVON_WRITE_BROTLI_ENGINE=1 npx vitest run src/shim/brotli` with the same two variables. The script refuses a
source tree whose compiled files do not hash to the digest it is pinned to, and a module that imports anything but
`proc_exit` or lacks an export the shim calls. Without the two variables (CI), `tests/engine.test.ts` holds the file to
the SHA-256 it records, to the version Node embeds, and to its imports and exports; with them it rebuilds and compares,
for the compiler that built the file (another compiler writes other bytes for the same sources).

## Licence

The library is MIT, Copyright (c) 2009, 2010, 2013-2016 by the Brotli Authors: [`LICENSE-brotli.txt`](LICENSE-brotli.txt)
is its notice, and the plugin's bundles carry it with the module: the generated file opens with it as a legal comment
(`/*!`), which esbuild keeps.
