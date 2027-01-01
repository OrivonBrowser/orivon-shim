# `orivon-shim`

Node's builtins and `electron`, rebuilt on `window.orivon`, for apps that run in the
[Orivon browser](https://github.com/OrivonBrowser/orivon-mvp). An ordinary Node server or
Electron app is bundled together with this package, and its `require('net')`, `require('fs')`,
`require('http')`, `require('child_process')`, `import ... from 'electron'` and the rest then
land on code that asks the browser, through the capabilities the app declares, instead of the
operating system.

The package is the shim's source, which esbuild bundles through the package's plugin; the same modules
compiled, for every other bundler (`dist/`); a hash-checked copy of Orivon's `src/contracts/` (the types of
`orivon.*`); and the tables of what works. Node 22.13 or later builds with it.

## Install

```sh
npm install --save-dev orivon-shim esbuild
```

`esbuild` 0.25 or later is the one bundler with a plugin here; [`esbuild@0.25.12`](package.json) is the
version these tests run with. Vite, webpack and the rest use the compiled modules: see [Other bundlers](#other-bundlers).

The package ships no lockfile and no `npm-shrinkwrap.json`: the project's own `package-lock.json` pins the
versions of the shim's dependencies, and an install brings the shim's `dependencies` and none of its
`devDependencies`.

## Bundle with esbuild

```js
import { build } from 'esbuild'
import { orivonShimPlugin, shimAssets, virtualRoot } from 'orivon-shim'

await build({
  entryPoints: ['server/index.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  plugins: [orivonShimPlugin()]
})
```

Every Node builtin the shim has a module for (`fs`, `net`, `http`, `child_process`, `events`, ...,
bare and `node:`-prefixed) now resolves to it, which is every specifier of Node 24.11.1's
`module.builtinModules`. A builtin the shim has no module for (one a newer Node adds) fails the
build with an error naming the specifier and the file that imported it, rather than failing when
the bundle runs. `virtualRoot` is `/orivon/app`, the one directory that `process.cwd()`,
`os.homedir()` and the app's files agree on.

### `node:sqlite` and `better-sqlite3`

An app that opens a database imports `orivon-node-shim/sqlite-ready` first, before any code that
requires `node:sqlite`; the bundle is an ES module (`format: 'esm'`). The engine loads
`sqlite3.wasm` next to the bundle, so copy what `shimAssets()` lists there:

```js
// server/index.ts
import 'orivon-node-shim/sqlite-ready'
import './main.js' // and whatever else requires 'node:sqlite'
```

```js
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'

for (const { name, path } of shimAssets()) copyFileSync(path, join('dist', name))
```

An import or `require` of the npm package `better-sqlite3` resolves to the shim's adapter over
`node:sqlite`, so the app's code is unchanged and the package's native addon is never bundled; the
same set-up applies. [`src/shim/bundler/README.md`](src/shim/bundler/README.md) has the details.

### A program of the site's own

`spawn(path, args, { inPage: { sha256, files } })`, which Node does not have, runs a WASIX program the site serves in the
page itself, and ends it with the page. The program and each file it is given are checked against the SHA-256 the call
names. A built Electron app can name the start it will make first in its boot config (`early`), so the program is read and
compiled while the page loads. See [`src/shim/child-process/README.md`](src/shim/child-process/README.md).

### What a page can give a program

| Option | What the program gets |
|---|---|
| `inPage.files` | The site's files, read-only, at their paths under `/orivon/app`. One with a `size` is there from the start and fetched when first opened, whole or in `pieces: { size, parts }`; many small ones can travel in one file named by `inPage.packs` |
| `inPage.ahead` | A list of paths (`path#2` for a piece) to fetch before the program asks; `true` has the program's own Worker read it and its files, for one started once |
| `inPage.sockets` | Unix socket paths (`[{ path, port }]`) whose server is the page |
| `inPage.devices` | Input devices (`[{ path, port, describe, joydev }]`), `/dev/input/eventN` and `jsN`, fed by the page |

Each port is one end of a `MessageChannel`: hand one to `spawn` and keep the other. A port serves one start.

**Writing a server for a socket path.** The messages are typed in
[`page-protocol.ts`](src/shim/wasix/kernel/sockets/page-protocol.ts). The kernel knows no protocol of its own: it hands on
bytes and files, and one port carries every connection to its path.

- The server receives `open { connection, pid }`, `data { connection, bytes, files }` (one `sendmsg`, never split where it
  carries files) and `close`. For a passed memory file it also receives `mapped` (where its bytes lie, as `MemoryView`s of
  the program's shared memory: call `memory.grow(0)` before reading `memory.buffer`, and keep no view across an event) and
  `resized`.
- The server posts `data { connection, bytes, files }` and `close`, and **must** post `taken { connection, bytes }` for every
  byte it has processed: a writer waits once 256 KiB are not taken, and a `munmap` of memory the server holds waits for it.
  `release { file }` lets a passed file go. A memory file that was never mapped has no view: ask with `read` and take `bytes`.
- A file sent to the program is `{ kind: 'memory', bytes }`, which arrives as a sealed memfd, or `{ kind: 'pipe', end, port }`.
  On a pipe port the writer posts `Uint8Array`s and then `null`; the reader posts back the number of bytes it has taken, or
  `false` once nobody reads.
- `report: true` on a `data` asks for `drained { connection, bytes }` as the program reads, for a server that drops what is
  not read instead of waiting.

**Feeding an input device.** The messages are typed in [`protocol.ts`](src/shim/wasix/kernel/input/protocol.ts): the page
posts `add`, `remove` and `report` (triples of type, code and value, at most 256 events); it receives `open` and `close` as
programs hold the device, and `rumble`, `play` and `gain` for force feedback.

### An audio worklet made from text

`audioWorklet.addModule(URL.createObjectURL(new Blob([code])))` is refused on a Web3site, whose policy runs no script of a
`blob:` address. Put `orivon-shim/worklet/page` and `orivon-shim/worklet/run` in the site as `page.js` and `run.js` of one
folder, and load `page.js` as a classic script ahead of the page's own: such a call then works as it does with no policy. A
page with a policy of its own needs `'unsafe-eval'` in its `script-src`.
[`src/shim/worklet/README.md`](src/shim/worklet/README.md) says how, what stays refused and what an extension could do with it.

### Electron apps

`electron` is a row of the same table: `import { app, dialog, ipcRenderer } from 'electron'`
resolves to [`src/shim-electron/`](src/shim-electron/README.md), which rebuilds Electron's `app`,
`dialog`, `safeStorage`, `clipboard`, `shell` and the rest on `orivon.*`, or refuses a member by
name. [Which APIs work](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/planning/compatibility/table-2b-electron.md)
is Orivon's Electron table. Bundle with the plugin as above.

## Other bundlers

Every module of the shim also ships compiled: `orivon-shim/node/<name>` is Node's `<name>` (`fs`, `fs/promises`,
`sqlite` for `node:sqlite`), an ES module that shares its code with the others, so a page holds one instance of each
module however many of them it imports. Under the `require` condition it is the module itself, as `require()` answers
in Node. A bundler needs no plugin of this package, only an alias per name, and `orivon-shim/aliases`
(`dist/aliases.json`) is the table:

```json
{ "schema": 1,
  "modules": { "fs": "orivon-shim/node/fs", "node:fs": "orivon-shim/node/fs", "node:sqlite": "orivon-shim/node/sqlite", "electron": "orivon-shim/electron" },
  "unmapped": [] }
```

Alias each name exactly: a prefix alias also captures subpaths. A name in `unmapped` is a builtin the shim has no
module for, as `missing.node` of [`support.json`](src/shim/support.json) lists it (bare, or `node:`-prefixed where only
that form is one), and a build that imports one should fail naming it. The list is empty while every builtin of
Node 24.11.1 has a module, as in this version. What each bundler needs, as [`scripts/tests/support/dist-bundlers.ts`](scripts/tests/support/dist-bundlers.ts) builds a
page that imports `node:fs` and `http`, requires `path`, and imports a CommonJS package that requires `path` and
`events`:

- **esbuild**: `alias: modules`. The plugin does more: it fails an unmapped builtin by name.
- **webpack 5**: `resolve.alias` with each bare name exact (`fs$`), and
  `new NormalModuleReplacementPlugin(/^node:/, (resource) => { resource.request = modules[resource.request] ?? resource.request })`:
  webpack reads `node:` as a URL scheme before any alias.
- **Vite 7 and 8**: `resolve.alias`, each name as a regular expression of the whole name. The dependency optimizer
  needs nothing more. Vite 7 leaves a `require()` in a page's own ES module as it is: the page's file goes in
  `build.commonjsOptions.include`, with `transformMixedEsModules: true`.

**The aliases alone leave out what only a build can do**, so a site adds one line for its bundler:

- **Vite 7 and 8**: `plugins: [orivonShim()]`, from `orivon-shim/vite`. It brings the aliases, and works in a build, in
  the dev server, its pre-bundled dependencies included, and in Workers. A site that sets its own `worker.plugins` lists
  it there too.
- **webpack 5**: `module.rules: [{ test: /\.[cm]?[jt]sx?$/, enforce: 'post', use: 'orivon-shim/webpack' }]`, beside the
  aliases.

With it:

- `spawnSync`, `execSync`, `execFileSync`, `DatabaseSync` and `better-sqlite3` work from a program's first line, and so do
  synchronous reads and writes past 2 MiB: the program starts once the page's helper or the engine is up, and the files
  the helper needs are laid at the root of the output (`orivon-shim-sync-agent.js`, `orivon-shim-sync-run.js`). With the
  aliases alone each of those calls throws.
- `fork`, `spawn('node', [script])` and `new Worker` of `worker_threads` find their script where the build can read its
  name: it is a bundle of its own under `orivon-child/`. `__dirname`, `__filename`, `import.meta.dirname` and
  `import.meta.filename` are the file's place below `/orivon/app`.
- `node -e` and the shell and utilities a program may ask for are laid beside the pages (`orivon-node.js`,
  `orivon-programs/`). A site with a manifest lists the files it serves in `assets`.
- `AsyncLocalStorage`'s store and the ids of `async_hooks` follow an `await`, which no engine does and only the code that
  awaits can.

[What only the esbuild plugin does](src/shim/bundler/README.md#vite-and-webpack) is listed with its other differences.

Each plugin names, in a warning, a file whose `await`s it could not read and a function it left as it was written, since the calls would change
what it does ([`src/shim/async-context/`](src/shim/async-context/README.md) lists those).
[`scripts/tests/dist-bundlers-context.test.ts`](scripts/tests/dist-bundlers-context.test.ts) builds and serves one
program with each and reads the stores Node reads. Code run at run time (`require`, `import()`, `vm`) is rewritten
where the shim loads it; the page's own `eval` and `new Function` are not, and lose the store across an `await`.

`orivon-shim/electron` is the Electron module under the `browser` condition; under `node`, where a framework renders
the page on a server, it is a stub whose members throw an `ElectronShimError` when called. `@electron/remote/main` maps
to `orivon-shim/electron/remote-main`, whose `initialize` and `enable` do nothing: main and the page share one realm. `node:sqlite` fetches
`sqlite3.wasm` beside its module, and each of these bundlers copies the file into the build; a page that opens a
database imports `orivon-shim/node/sqlite/ready` first, an ES module whose top-level `await` is the engine's start (the
plugin's name for it is `orivon-node-shim/sqlite-ready`). A page that serves a program of its own under a name, `node`
among them, says so with `setProgram` of `orivon-shim/node/programs` (the plugin's name for it is `orivon-node-shim/programs`;
[what it takes](src/shim/child-process/README.md#the-program-behind-a-name)). A TypeScript project
that imports `orivon-shim/node/<name>` by name gets `@types/node`'s types for it (`dist/types/`).

`node scripts/plugin-bench.mjs` measures what a build with the esbuild plugin costs: the seconds under `esbuild-wasm`
and `esbuild`, and how often esbuild has to ask the plugin something, for each `modules` and `role`.

`dist/` is built by `npm run build:dist` ([`scripts/build-dist.ts`](scripts/build-dist.ts)) and at pack; it is never
committed. The source exports stay: `orivon-shim/polyfills/util.js` is `src/shim/polyfills/util.ts`.

## What is supported

[`src/shim/support.json`](src/shim/support.json) is the one table of what works: every member of every Node
module and every export of `electron`, each with its level (full, partial, different, security or
unsupported), a note and the short line a build prints beside a use. `different` does the whole job another way.
`partial` is a limitation, something a developer loses: it says what is missing in `limit`, and in `fix` whether it
`can` be built here, needs a change in Orivon itself (`core`), the `browser` gives a page no way, a `rule` of Orivon
refuses it, or it is `unknown`. An `unsupported` row carries both too, and so does a `security` row that loses something. The package serves it as
`orivon-shim/support.json`, and `src/shim/tests/support-table.test.ts` holds every row to the real module.
[`docs/compatibility/`](docs/compatibility/) keeps the reasons and the measurements behind a row. Start at
[`table-2a-node-modules.md`](docs/compatibility/table-2a-node-modules.md), which has a row for each
of Node's modules and points to the table of its topic: files, network, crypto and compression,
streams and events, running code (`child_process`, `worker_threads`, WebAssembly, native addons),
globals and `process`. A member the shim does not build throws a named `OrivonShimError` when
called, never when read, so feature detection keeps working.

[`src/shim/wasi/support.json`](src/shim/wasi/support.json), served as `orivon-shim/wasi/support.json`, is the same
table for WebAssembly programs: the 140 functions a WASIX program can import, 46 of which are WASI preview 1's.
`src/shim/wasi/tests/support.test.ts` holds it to the host and to the recorded list of functions.

`child_process.spawn` runs a WASIX program the app ships, one that imports a shared memory or WASIX calls (built with
`wasixcc` or `cargo-wasix`, or a `wasm32-wasip1-threads` build): it has sockets over `orivon.net`, threads,
`fork`, `exec`, signals and, with `spawn(..., { terminal })`, a terminal, and the plain preview 1 programs it
starts run beside it ([`src/shim/wasix/`](src/shim/wasix/README.md)). Any other preview 1 program `spawn`
starts has files and standard streams only ([`src/shim/wasi/`](src/shim/wasi/README.md)).

The same host runs such a program on this computer, with Node 24 or later: `npx --package=orivon-shim wasix-run
[--dir <folder>] <program.wasm> [args]`, or `wasix-run` after `npm install --global orivon-shim`.
A program's stderr has what the program wrote and nothing of the host's. Where a program crashed, and what the host does otherwise
than Linux, is in the page's console; `wasix-run` prints it in a terminal, and elsewhere with `ORIVON_WASIX_NOTES=1` in its environment.

## This repository and Orivon

This repository is the shim's source of truth. Orivon pins a version of `orivon-shim`, and an app
behaviour that works there is proven there, by end-to-end specs that run the Orivon browser against
that pin. A change here reaches Orivon through a pull request that bumps the pin, with the
catalogue row and the spec that name the behaviour.

`src/contracts/` is a copy of Orivon's, never edited by hand: `SOURCE.json` records the Orivon
commit and the hash of each file. Change the types in Orivon, then refresh the copy:

```sh
node scripts/sync-contracts.mjs <an Orivon checkout>
```

`npm run check:contracts-copy` fails on any file that differs from its recorded hash.

## Contributing

```sh
npm ci
npm run typecheck
npx vitest run src/shim/net     # a folder at a time; plain `npm test` runs everything
npm run check:natives           # no dependency may need a compiler
npm run check:page-globals      # no page global is locked against replacement
npm run check:contracts-copy    # the contracts copy matches SOURCE.json
npm run check:links             # every relative Markdown link resolves in this repository
npm run check:support           # support.json's electron modules follow from the support rows
npm run check:electron-exports  # the electron module's exports follow from electron-exports.json, which follows from the excerpt of electron.d.ts
npm run check:root-certificates # the root certificates of tls are the list of the Node CI runs
npm run build:dist              # dist/, the compiled modules; npm pack builds it too
```

Dependencies are JavaScript and WebAssembly only, so that `npm install` works on Windows, macOS and
Linux without a compiler. The unit tests need Node 24 (its JSPI runs the `child_process` and Worker tests);
bundling with the package needs only 22.13. Two tests run `@seald-io/nedb`'s storage layer, which is no dependency
of this repository: `ORIVON_NEDB_DIR=<the folder of an installed @seald-io/nedb>` runs them, and without it they skip.
`electron` is no dependency either: the tests hold the shim's Electron exports to the excerpt of its `electron.d.ts` that
is committed, and `ORIVON_ELECTRON_DTS=<the electron.d.ts of an installed electron package>` also holds the excerpt to the
file it was read from. What the type file does not say is recorded from a running Electron:
`ORIVON_ELECTRON=<the folder of an installed electron package> node scripts/record-electron-facts.ts` (under a virtual
display, since its cases open windows).
CI runs the typecheck, the tests, the four guards and the three checks of
generated files on all three systems,
and `npm run smoke:pack`: it serves the packed tarball to npm as a registry would, installs it into a
scratch project, bundles the example, and checks that the package holds no `npm-shrinkwrap.json` and that
none of its `devDependencies` is installed beneath it. `node scripts/pack-smoke.mjs --git` runs the same
check on a `git+file://` install of this checkout. `package-lock.json` is this repository's lockfile, for
`npm ci`; npm never publishes it. [`orivon-e2e.yml`](.github/workflows/orivon-e2e.yml) installs the package of the
pull request into Orivon's `main` and runs the end-to-end specs Orivon selects for a new version of this package; its
`orivon-e2e` job is the status to require before a merge.
[`RELEASING.md`](RELEASING.md) says how a version reaches npm.

Some files are generated, and a test or a check fails when one is stale. Rewrite it with its switch (set for a
test run) or its command, then review the diff; never edit it by hand:

| Switch or command | Rewrites |
|---|---|
| `ORIVON_WRITE_PLUGIN_JS=1` | `src/shim/bundler/index.js` and `index.d.ts`, the package's entry, from `esbuild-plugin.ts` and the files it imports from its folder |
| `ORIVON_WRITE_ALIAS_TABLE=1` | `src/shim/bundler/alias-table.generated.json`, from `module-map.ts` |
| `ORIVON_WRITE_SHARED_NAMES=1` | `src/shim/bundler/shared-names.generated.json`, the names an `import` of a shared module is given, from the modules' own exports and `node-builtin-exports.generated.json` |
| `ORIVON_WRITE_SHIM_REFUSALS=1` | each `generated/` folder's refusal stand-ins; with `src/shim/tests/refused-names.test.ts`, the names each refusing proxy answers (`src/shim/refused-names.generated.ts`, `src/shim-electron/generated/refused-members.ts`) |
| `ORIVON_WRITE_NODE_BUILTIN_EXPORTS=1` | `src/shim/node-builtin-exports.generated.json` |
| `ORIVON_WRITE_PROCESS_IDENTITY=1` | `src/shim/process-identity.generated.json`, what Node says of its own build (`process.release`, `versions`, `config`, `features`, `moduleLoadList`, the flags of `allowedNodeEnvironmentFlags`), recorded from the Node that runs the test |
| `ORIVON_WRITE_ZSTD_ENGINE=1` | `src/shim/zstd/engine-wasm.generated.ts` and `LICENSE.zstd` beside it: the zstd library compiled to WebAssembly by `scripts/build-zstd-engine.ts` (`WASI_SDK_PATH` names a wasi-sdk) |
| `ORIVON_WRITE_LLHTTP_ENGINE=1` | `src/shim/llhttp/engine-wasm.generated.ts` and `LICENSE-llhttp.txt` beside it: llhttp compiled to WebAssembly by `scripts/build-llhttp-engine.ts` (`WASI_SDK_PATH` names a wasi-sdk) |
| `ORIVON_WRITE_NGHTTP2_ENGINE=1` | `src/shim/http2/engine-wasm.generated.ts` and `LICENSE.nghttp2` beside it: nghttp2 and `src/shim/http2/glue.c` compiled to WebAssembly by `scripts/build-nghttp2-engine.ts` (`WASI_SDK_PATH` names a wasi-sdk) |
| `ORIVON_WRITE_WORKER_RUNTIME=1` | `src/shim/worker/runtime.generated.json`, `runtime-wasix.generated.json`, `runtime-wasix-window.generated.json`, `runtime-notices.generated.js` |
| `ORIVON_WRITE_CRYPTO_KEYS_ENGINE=1` | `src/shim/crypto-engine/keys-wasm.generated.ts`: OpenSSL as WebAssembly for keys, MACs and derivation, linked by `scripts/build-crypto-keys-engine.ts`; needs `WASI_SDK_PATH` |
| `ORIVON_WRITE_ZLIB_ENGINE=1` | `src/shim/zlib/engine.generated.ts`, Node's zlib (Chromium's fork) as WebAssembly, rebuilt from the Node release source; needs `WASI_SDK_PATH` ([`src/shim/zlib/README.md`](src/shim/zlib/README.md)) |
| `ORIVON_WRITE_BROTLI_ENGINE=1` | `src/shim/brotli/engine.generated.ts`, the Brotli library as WebAssembly, rebuilt from its C sources; needs `WASI_SDK_PATH` and `BROTLI_SRC` ([`src/shim/brotli/README.md`](src/shim/brotli/README.md)) |
| `ORIVON_WRITE_LINUX_ANSWERS=1` | `src/shim/fs/tests/cased-names-linux.generated.ts`, what Node on Linux says to the programs of `cased-names.test.ts`, for the systems whose disks fold case; on Linux alone |
| `node scripts/build-support.ts` | the `electron.*` modules and `missing.electron` of `src/shim/support.json`, from `src/shim-electron/support-rows.ts` (`npm run check:support`) |
| `node scripts/electron-exports.mjs <electron.d.ts>` | `scripts/data/electron-dts-excerpt.txt`, the lines of the `electron.d.ts` of the Electron the shim follows that the script reads, and from it `src/shim-electron/generated/electron-exports.json` and `exports.ts` (`npm run check:electron-exports`) |
| `node scripts/root-certificates.mjs` | `src/shim/net/root-certificates.generated.ts`, the list `tls.rootCertificates` holds in the Node that runs it (`npm run check:root-certificates`, which compares only under the Node release the file names) |
| `node scripts/wasix-functions.mjs <commit of WebAssembly/WASI> <commit of wasix-org/wasix-witx>` | `src/shim/wasi/wasix-functions.json`, every function a WASIX program can import, from the definitions at those commits (`--check` reads them again; needs the network) |

Each folder under `src/` has a `README.md`: what is in it, what it may depend on, what it must
never import.

## Licence

MIT, see [`LICENSE`](LICENSE). The notices of the third-party code the package ships (Node.js's and the code it
carries, Electron's, the C libraries compiled to WebAssembly, the shell's engine and Mozilla's root certificates) are in [`NOTICE`](NOTICE). The plugin adds the MIT notice to every bundle that holds the shim's code, as an esbuild
legal comment: keep esbuild's default `legalComments`, or `external` and ship the `.LEGAL.txt` it writes. A site built
with another bundler ships the compiled modules of `dist/`, and each of their files that holds the shim's code carries
the same comment; Vite drops it when it minifies (Vite 7 always), so such a build adds it back
([the details](src/shim/bundler/README.md)).
