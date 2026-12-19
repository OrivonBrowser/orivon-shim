# `src/shim/zstd/`: Node's `zlib` Zstd members

**What lives here.** The eight Zstd members of `zlib` (`ZstdCompress`, `ZstdDecompress`, `createZstdCompress`,
`createZstdDecompress`, `zstdCompress`, `zstdDecompress`, `zstdCompressSync`, `zstdDecompressSync`) over the
reference zstd library compiled to WebAssembly. Durable: WebAssembly and the page's own `stream` and `buffer`, no
Electron API. [`../polyfills/zlib.ts`](../polyfills/zlib.ts) exports them.

| File | Holds |
|---|---|
| `zstd.ts` | `ZstdCompress` and `ZstdDecompress` (Node's `Zstd` class and its options), the `create*` functions, and the one-shot functions, ported from Node 24.11.1's `lib/zlib.js` |
| `handle.ts` | The handle of a stream: the surface of Node's native `ZstdCompress` and `ZstdDecompress` binding objects (`init`, `write`, `writeSync`, `reset`, `close`) over a context of the engine |
| `engine.ts` | The engine: one instance of the module for the page, loaded asynchronously by `loadZstdEngine()` or instantiated synchronously by `zstdEngineSync()`, and the typed list of what the module exports |
| `engine-wasm.generated.ts` | The module, raw-deflated and in base64, with the library's BSD licence as a legal comment; generated |
| `LICENSE.zstd` | The library's licence text, as its release carries it |

**What it depends on.** [`../polyfills/zlib-base.ts`](../polyfills/zlib-base.ts) (`ZlibBase`, the stream class every
zlib-style stream stands on, and the callback a handle completes a write with), [`../errors.ts`](../errors.ts),
[`../node-errors.ts`](../node-errors.ts), [`../arg-errors.ts`](../arg-errors.ts) and `browserify-zlib`, which inflates the
module. **What it must never import.** `electron`, or [`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).

## The engine

There is no C of this package's in the module. `scripts/build-zstd-engine.ts` compiles the library's own sources
(`lib/common`, `lib/compress`, `lib/decompress` of the zstd 1.5.7 release, the version Node 24.11.1 embeds) with
wasi-sdk, and the linker exports the library's own functions: `ZSTD_createCCtx`, `ZSTD_CCtx_setParameter`,
`ZSTD_CCtx_setPledgedSrcSize`, `ZSTD_CCtx_reset`, `ZSTD_CCtx_loadDictionary`, `ZSTD_compressStream2`, their `DCtx`
counterparts, `ZSTD_decompressStream`, the error functions and `ZSTD_cParam_getBounds` and `ZSTD_dParam_getBounds`, with
`malloc` and `free`. So the bytes of a frame, a parameter's bounds, every error and every flush directive are the
library's, and output is compared with Node's byte for byte.

To rebuild after a change to the script or a new release, set `WASI_SDK_PATH` to an unpacked wasi-sdk (the script reads
no other path) and run
`ORIVON_WRITE_ZSTD_ENGINE=1 npx vitest run src/shim/zstd/tests/engine-wasm.test.ts`. The release tarball is fetched
and its SHA-256 checked, or `ZSTD_SOURCE_DIR` names an unpacked release. The generated module records the size and the
SHA-256 of the module; `tests/engine-wasm.test.ts` checks them, the module's exports and imports, and the licence,
without a toolchain.

## Where the engine differs from Node's

The engine is 32-bit and has one thread, so a few parameters that Node's 64-bit, multi-threaded build takes in a wider
range are taken here and held where the engine can hold them:

- `ZSTD_c_windowLog` 31, `ZSTD_c_chainLog` 30, `ZSTD_c_searchLog` 30, `ZSTD_c_ldmHashRateLog` 25 and
  `ZSTD_d_windowLogMax` 31 are held at the highest value the library takes here. Each names a table or a window of
  gigabytes.
- `ZSTD_c_nbWorkers`, `ZSTD_c_jobSize` and `ZSTD_c_overlapLog` are taken for any value Node takes and left at their
  defaults. Node's multi-threaded compressor splits an input of more than 512 KiB into jobs and frames it differently,
  so for `nbWorkers` above 0 the bytes of a large input can differ from Node's; every frame either makes decodes in the
  other.

`tests/engine.test.ts` takes every value at, and either side of, each parameter's bounds and checks that Node and the
shim take or refuse it alike.

## Loading

The module is inflated and compiled when a stream is first made or a function first called, not when `zlib` is
imported. An asynchronous call or the first write of a stream loads it with `WebAssembly.compile`. A synchronous call
(`zstdCompressSync`, `zstdDecompressSync`) instantiates it synchronously, which a Worker or a Node process allows; a page's
main thread in Chromium refuses a synchronous compile of a module this size, and then the call refuses by name and says to
await one asynchronous zstd call first, after which every synchronous call works. A stream made in such a host is built
without the engine and makes its context at its first write, so a parameter or a dictionary the library refuses
(`ERR_ZLIB_INITIALIZATION_FAILED`) is an `error` event at that first write, where Node throws it from the constructor.
Where the engine is there at once, the constructor throws as Node's does.

## What a handle does as Node's does

A write is processed in the order Node's binding applies things: the pledged size is checked (a negative one throws),
the dictionary is loaded, each parameter is set in key order (a refused one is `ERR_ZLIB_INITIALIZATION_FAILED`, thrown from
the constructor unless the engine loads late, see Loading), then the pledged size is given to the library. The input of a write that the output buffer was too small for is copied into
the engine once, not once per output block. `reset()` resets the session and gives the library the pledged size again, as
Node's does.

A decompressor made with `rejectGarbageAfterEnd` that is given bytes after the end of its stream fails the write from the
completion callback, as Node's does, and the events come in the order of the page's stream package (readable-stream 3 in
this build): `finish`, `error`, `close` and then `end`, where Node emits `error` and `close`. `tests/zstd-streams.test.ts`
leaves `finish` and `end` out of that one scenario, and `../tests/support-claims.test.ts` holds both orders.
