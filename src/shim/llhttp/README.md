# `src/shim/llhttp/`: `HTTPParser`, over llhttp

**What lives here.** The binding object Node's `_http_common` exports as `HTTPParser`, for a program that drives a parser
itself (an interceptor, a proxy, a mock server): llhttp 9.3.0, the parser Node 24.11.1 embeds, compiled to WebAssembly
with wasi-sdk. Durable: WebAssembly and plain JavaScript, no Electron API. `http`'s own client and server read their
messages with it too ([`../http/parser.ts`](../http/parser.ts)).

| File | Holds |
|---|---|
| `engine-wasm.generated.ts` | The module, raw-deflated and base64-encoded, with its size and SHA-256. Generated: never edited by hand |
| `LICENSE-llhttp.txt` | llhttp's licence (MIT), which a bundle that holds the module ships |
| `engine.ts` | Starting the module (synchronously where the host compiles it, asynchronously where it does not) and handing llhttp's callbacks to the parser that is running |
| `http-parser.ts` | `HTTPParser` as Node's `src/node_http_parser.cc` has it: what it collects, the header and chunk-extension limits, the numbered callbacks, the errors |
| `methods.ts` | The method names llhttp numbers |
| [`../../../scripts/build-llhttp-engine.ts`](../../../scripts/build-llhttp-engine.ts), [`../../../scripts/llhttp-glue.c`](../../../scripts/llhttp-glue.c) | Build the module from llhttp's release sources, with the callback table Node's binding has |

**What it depends on.** [`../errors.ts`](../errors.ts), [`../arg-errors.ts`](../arg-errors.ts), `buffer` and
`browserify-zlib` (to inflate the module). **What it must never import.** `electron`, or
[`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker).

## What differs from Node's

`consume()` throws, as no socket here has a native handle; `kOnTimeout` is never called, as nothing sweeps a list of
connections; the position an already stopped parser answers is 0, where Node's is computed from an input it no longer
holds. A host that will not compile a module of this size synchronously refuses the first use by name and loads it.

## Rebuilding the module

`WASI_SDK_PATH` names a [wasi-sdk](https://github.com/WebAssembly/wasi-sdk). The release is fetched and checked by
SHA-256, or `LLHTTP_SOURCE_DIR` names an unpacked one:

```bash
ORIVON_WRITE_LLHTTP_ENGINE=1 npx vitest run src/shim/llhttp/tests/engine-wasm.test.ts
```
