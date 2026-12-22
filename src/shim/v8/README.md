# `src/shim/v8/`: Node's `v8` module over a JavaScript value serializer

**What lives here.** The `v8` row of [`../module-map.ts`](../module-map.ts). `v8.ts` is the module:
`serialize`, `deserialize`, `DefaultSerializer` and `DefaultDeserializer` (Node's host-object table
for typed arrays), the coverage and startup-snapshot members, and the four refusals. `serdes.ts` is
the `Serializer` and `Deserializer` pair Node takes from its native binding, with their delegates
(`_writeHostObject`, `_readHostObject`, `_getDataCloneError`, `_getSharedArrayBufferId`) looked up on the
object at call time. `value-serializer.ts` and `value-deserializer.ts` write and read the V8 value
serializer's wire format, version 15 (reads 13 to 15), in plain JavaScript; `wire.ts` holds the tag
bytes, `brands.ts` tells what kind of object a value is without a call a page can observe. `heap.ts`
holds the statistics, flag and `GCProfiler` members. [`../polyfills/trace-events.ts`](../polyfills/trace-events.ts)
is the `trace_events` module and lives beside the other one-file modules.
Durable: it depends on no Electron API and no engine internals.

**What it may import.** `../polyfills/buffer.ts`, `brand-checks.ts`, `util.ts`, `cjs-builtins.ts` and
`module-proxy.ts`, `../node-errors.ts`, `../arg-errors.ts` and `../errors.ts`.

**What it must never import.** `fs`, `http` or any module that reaches a file or the network: the
bytes a serializer holds are the caller's, and nothing here may send or keep them. `electron`, or
[`../../broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker): see the parent README.

**Inert at load.** The shared runtime evaluates every built-in when it starts, so each file here only
declares at evaluation: no timer, listener or global is touched until a function is called.

## Where it differs from Node

- **The writer is not V8's.** It writes the bytes Node writes for every value in
  [`tests/serialize-corpus.test.ts`](tests/serialize-corpus.test.ts), which compares them with `node:v8` when
  the test runs on Node 24 and with kept hex otherwise, in both directions. It cannot see what a script
  cannot: a whole number V8 happens to hold as a double is written `N` by V8 and `I` here, a two-byte
  string V8 sliced from a longer one keeps its two-byte tag in V8 and is one-byte here when its characters
  fit, an array with an accessor, read-only or non-configurable element is written sparse by V8 and dense
  here, and so is an array V8 holds with holes in its element store (one made with `Array(n)` and set by
  index, one set out of order, one with an element deleted and set back) even once every element is set;
  each of these reads back to the same value from either bytes. Where V8 refuses a value, a Proxy is written
  as the object it stands for, and a platform object of the page (a `MessagePort`, a DOM element) as a plain
  object of its own enumerable properties, usually `{}`.
- **A view that cannot be read in place is copied as Node copies it.** The default reader hands back a typed array
  over the stream's bytes when they sit at an offset its element size divides, and otherwise copies them into
  `Buffer.allocUnsafe(byteLength)` (a `Uint16Array` written after an odd number of bytes), so a small copy is a slice
  of the 8 KiB buffer pool, as in Node.
- **Errors carry no V8 stack text.** `stack` is written as the page's engine formats it.
- **The heap functions report what the page does.** `getHeapStatistics`, `getHeapSpaceStatistics` and
  `getHeapCodeStatistics` return every key Node returns, as integers, from `performance.memory` where the
  page has it (Chromium) and as zeros with a 2 GiB limit where it does not. The space names are those of
  Node 24; the figures are in `old_space`. `getCppHeapStatistics` returns the sizes as 0.
- **Nothing is steered.** `setFlagsFromString` and `setHeapSnapshotNearHeapLimit` validate their argument and
  do nothing. `cachedDataVersionTag` is a 32-bit hash of the user agent. `isStringOneByteRepresentation` asks
  whether every character fits in one byte, which is what V8 reports for a string it stored one-byte and not
  for one it stored two-byte. `GCProfiler` records no collections: `stop()` returns the frame with an empty
  `statistics`. `takeCoverage` and `stopCoverage` do nothing.
- **A page is never building a startup snapshot,** so `startupSnapshot.isBuildingSnapshot()` is `0`, the number Node answers, and
  the three registration functions throw `ERR_NOT_BUILDING_SNAPSHOT` as Node's do outside a snapshot build.
- **Refused by name:** `getHeapSnapshot`, `writeHeapSnapshot` and `queryObjects`. Each reads the engine's
  heap, which a page cannot reach.
- **`promiseHooks`** (`promise-hooks.ts`) hears the promises async_hooks tells of: a `then`, `Promise.resolve`,
  `Promise.reject`, and in code the build read, `new Promise` and `await`. A stand-in takes the place of the
  promise of a `new Promise`, of an async function and of an `await`.