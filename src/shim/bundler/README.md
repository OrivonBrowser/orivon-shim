# `src/shim/bundler/`: the esbuild plugin a port bundles with

**What lives here.** [`esbuild-plugin.ts`](esbuild-plugin.ts), an esbuild plugin that points a
bundle's Node builtins (`fs`, `net`, `http`, `child_process`, `events`, ...) at this shim;
[`plugin-options.ts`](plugin-options.ts), what its options add for the bundles of a built Electron app;
[`source-pass.ts`](source-pass.ts), the one `onLoad` over an app's sources that every change to them is a step of;
[`context-step.ts`](context-step.ts) and [`context-transform.ts`](context-transform.ts), the `asyncContext` option;
[`replace.ts`](replace.ts), the `replace` option;
[`alias-table.generated.json`](alias-table.generated.json), the table it reads;
[`shared-names.generated.json`](shared-names.generated.json), the names it gives an `import` of a shared module;
[`page-electron.ts`](page-electron.ts), the `electron` of a bundle that holds its own modules; and
[`shared-runtime.ts`](shared-runtime.ts), the entry of the script those bundles share their modules through;
[`resolve-cache.ts`](resolve-cache.ts) and [`package-look.ts`](package-look.ts), which keep the plugin's questions to
esbuild few. The
plugin is tied to no Electron API: it runs in the build tool's Node, never in a page. Five files here are what it
puts in a page: `page-electron.ts`, `shared-runtime.ts` and [`frame-globals.ts`](frame-globals.ts), its first module, and the stand-in
modules `empty.cjs` and `remote-main.cjs`.

## The programs a WASIX program may ask for

A program that calls `system`, `popen`, `wordexp` or runs a `#!` script needs `/bin/sh` and the utilities. The package
carries them (`../wasix/programs/`), and a build of a site that holds `child_process` lays them in `orivon-programs/`
beside its pages: the esbuild plugin copies them into the output folder, `orivon-shim/vite` emits them and serves
them in development, and `orivon-shim/webpack` emits them. A site fetches one only when a program first asks for it.
Where the output folder is not the site's root, or with no plugin, copy the folder to the site and name it:
`spawn(program, args, { programs: '/assets/orivon-programs/' })`.

## Vite and webpack

[`vite.js`](vite.js) and [`webpack.js`](webpack.js) give those two what a site needs most of this plugin, over the
compiled modules of `dist/`; [`other-builds.ts`](other-builds.ts) is what they take from its steps. A site with either:

- starts its program once the page's helper, the threads it waits on or the SQLite engine is up, by the same reading of
  names as here (`needsOf` in [`sync-agent.ts`](sync-agent.ts)). Vite loads each module script of a page through one that
  waits (`?orivon-hold`), whose styles and scripts the page still asks for as it loads; webpack puts the wait before its
  entries. A page another tool writes, which names no script in an HTML file of Vite's, is not held in its dev server;
- has a bundle under `orivon-child/` for each child and thread `forkTargets` finds. Vite's share chunks with the page,
  webpack's are one file each, since a child's Worker is a module and loads no chunk of webpack's;
- reads `process.env` as the program runs in a build of Vite's, which writes `{}` for it otherwise;
- serves the helper's files, `orivon-node.js` and `orivon-programs/` from its root, in Vite's dev server too.

`scripts/tests/fixtures/bundled-site/` is one site that all of them build; `scripts/tests/support/build-sites.mjs` builds it.
What this plugin does and those two do not:

| Only with esbuild | With Vite or webpack |
|---|---|
| The words that bring a module in (below): `getBuiltinModule`, `dlopen`, `loadEnvFile`, `process.binding`, `getEventListeners` | the member works only where the page imports what serves it |
| `import()` of a name made at run time, `node:` names among them, `require.resolve`, `require.cache` | the bundler's own rules |
| `process.argv[1]`, `require.main`, `import.meta.main` | not the program's |
| A child holds the program's other scripts, for a pool's worker (`piscina`, `workerpool`), and a pino transport's `target` is found in a package | a pool of a package needs its worker's file served |
| `replace`, `deferAddons`, `apart`, `standIns`, `forks`, `workerRuntime: 'file'` | the bundler's own aliases; the Worker runtime is in the bundle |
| A module missing from the shim fails the build by name | left to the bundler |

## A napi-rs package's WebAssembly half

A napi-rs package's `-wasm32-wasi` half runs in a page through its own browser loader, over `@napi-rs/wasm-runtime` and
emnapi. The plugin, `orivon-shim/vite` and the `orivon-shim/webpack` loader give emnapi what a page's bundle of it needs
(`napi-runtime.ts`): its question whether the realm is Node, which the shim's `process` would answer yes to, so that it
called `once` on a web Worker, is answered no, and its runtime gets the shim's `Buffer`. Both go by what a file holds, so
a copy of emnapi inside a package (`@rolldown/browser`) is given them too. The plugin and Vite also take `@emnapi/core` and
`@emnapi/runtime`, as the half asks for them, from where its `@napi-rs/wasm-runtime` does: a half that asks for a
version of its own would otherwise make its context with one and be instantiated by another. Webpack does not.

## Using it from a port

```js
import { build } from 'esbuild'
import { orivonShimPlugin, virtualRoot } from 'orivon-shim'
```

The package's main export is [`index.js`](index.js): [`esbuild-plugin.ts`](esbuild-plugin.ts) and
[`plugin-options.ts`](plugin-options.ts) as one file with their types removed, and `index.d.ts`, the plugin's
declarations, beside it, because Node strips no types from a file below `node_modules`, where an installed package
lives. `tests/plugin-js.test.ts` fails when either is stale; `ORIVON_WRITE_PLUGIN_JS=1` rewrites them. A checkout of
this repository serves the same plugin by path (`src/shim/bundler/index.js`), or the `.ts` itself under
Node 22.18 or later (type stripping is on by default) or `--experimental-strip-types`.
[`package.json`](package.json) beside the plugin marks this directory an ES module, so Node loads it without a
module-type warning. Then:

```js
await build({
  entryPoints: ['server/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  plugins: [orivonShimPlugin()]
})
```

`virtualRoot` is `/orivon/app`, the one directory every Node-shaped path in an app agrees on.

### `node:sqlite`

An app that opens a database imports `orivon-node-shim/sqlite-ready` first, before any code that
requires `node:sqlite`; the plugin resolves that name to [`../sqlite/ready.ts`](../sqlite/ready.ts),
whose top-level `await` finishes the engine's asynchronous start-up. The bundle is therefore an ES
module (`format: 'esm'`), and a forked child imports it as one.

```js
// server/index.ts
import 'orivon-node-shim/sqlite-ready'
import './main.js' // and whatever else requires 'node:sqlite'
```

The plugin also bundles the engine's browser build (`@sqlite.org/sqlite-wasm/dist/index.mjs`) under
`platform: 'node'`; the package's `node` condition names a build that reads the disk with Node's `fs`.
The engine fetches `sqlite3.wasm` at `new URL('sqlite3.wasm', import.meta.url)`: **relative to the
module that holds its code, which is the bundle file itself**. The bundle of a forked child, in `orivon-child/`, asks for
the page's copy, in the folder above. Copy each file `shimAssets()` lists into the bundle's directory, with the name it gives:

```js
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { shimAssets } from 'orivon-shim'

for (const { name, path } of shimAssets()) copyFileSync(path, join(outDir, name))
```
The site's manifest lists each in `assets`. `orivon-shim-sync-agent.js` is the helper for synchronous file calls past the
page's cap ([`../fs/README.md`](../fs/README.md), "Large files on the page"). The helper needs a turn of the event loop to
start, which a program's first lines do not give, so the plugin holds an entry of a page until it answers: it follows the entry's
imports and reads which names the program's own files and packages use (`sync-agent.ts`, `SYNC_NAMES`). A synchronous child or database holds every load; a call
on large files holds only where the site is known to hold one. An ES module entry waits with a top-level `await`, a
classic script runs from a callback, and either still hears `DOMContentLoaded` and `load`. A program that names none is
built as without this. A program that both calls `Atomics.wait` and imports `worker_threads`, in the same files or
across them, is held the same way until the Worker that makes its threads is up, since a page that waits cannot start one
([`../worker/README.md`](../worker/README.md)); `inject` puts the page's own `Atomics.wait` where a bundle names it.
The plugin writes the helper's file beside the bundle and warns where the app's manifest does not
list it. With `write: false` it writes none and warns of every one, naming the path the caller has to place it at. A file of the program that names
`loadEnvFile` is given `fs` and `util` (`named-features.ts`). A program that names a synchronous child also gets
`orivon-shim-sync-run.js` written beside its bundle, the module the helper loads to run `spawnSync`, `execSync` and
`execFileSync`; the manifest lists it too.

A file that names a member Node has on a global and a page lacks is given it ([`../node-globals/`](../node-globals/)):
`named-features.ts` imports the file that adds it, and `global-bindings.ts`, in a file that names `brotli`, binds
`CompressionStream` and `DecompressionStream` to classes that take it.

A Worker the app starts itself (`new Worker(url)`) has none of Node's globals: nothing installed them there. In a
page's bundle, each module of the shim and of its dependencies that reads `process`, `global`, `Buffer` or
`setImmediate` imports what installs them where there is no `window` (`bare-globals-step.ts`):
[`../bare-buffer.ts`](../bare-buffer.ts) for `Buffer`, [`../bare-globals.ts`](../bare-globals.ts) for the whole
process, and [`../bare-process-lite.ts`](../bare-process-lite.ts) for the modules listed there, which ask for little of
it, so that a page of `path`, `util` or `events` alone does not carry the whole. A bundle with a module that needs the
whole process has it in place of the lite one.

A file of the app's own, or of one of its packages, is given the same imports by what it names, so it has them from its
first line. `process.env`, `platform`, `arch`, `cwd()`, `nextTick`, `version`, `versions.node`, `argv` and `execArgv`
are the lite process's. Any other member, `process` as a value or a computed member takes the whole process, `Buffer`
takes `bare-buffer.ts`, and `global`, `setImmediate` and `clearImmediate` take the whole. `typeof` of a bare name takes
nothing. The builds of a child take nothing for these files: its host installs the globals.

A bundle split into chunks needs the file beside the chunk that holds the engine; a single-file
bundle needs it beside that file. `loadSqliteEngine({ wasmBinary })` in a ready module of the app's
own replaces the fetch.

**Orivon keeps one copy of that file for every site that declares it.** The entry `shimAssets()` lists for
`sqlite3.wasm` also carries `library`, the declaration the port's manifest adds to its `integrations`
(`sqliteLibraryDeclaration()`: id `sqlite3`, library `lib.sqlite3@<version of the engine package>`, the file's
SHA-256, and `module`, the path the file has in the bundle: `sqlite3.wasm`, or whatever is passed to
`sqliteLibraryDeclaration` when the port serves it from a directory). A pinned site that declares it is served
the file from the one copy Orivon keeps for that hash, and from its own file when none is kept yet (which Orivon then
keeps for the next site), The port still ships the file; a port that leaves the declaration out is served only its own.

```js
const { shimAssets } = await import(pathToFileURL(plugin).href)
for (const { name, path, library } of shimAssets()) {
  copyFileSync(path, join(outDir, name))
  if (library !== undefined) (manifest.integrations ??= []).push(library)
}
```

### `better-sqlite3`

An import or `require` of the npm package `better-sqlite3` resolves to the shim's adapter over
`node:sqlite` ([`../sqlite/better-sqlite3.ts`](../sqlite/better-sqlite3.ts)), so the port's code is
unchanged and the package's native addon is never bundled. The `node:sqlite` set-up above applies: the
entry imports `orivon-node-shim/sqlite-ready` first and the bundle ships `sqlite3.wasm`. A `require()` of
it is the `Database` function itself, as the package's `module.exports = Database` is.

### Options for what the build knows: `replace`, `deferAddons` and `apart`

A build can answer an npm package with a module of its own, and give a native add-on package a binding that does not
stop the program on its first load ([`replace.ts`](replace.ts)).

```js
orivonShimPlugin({
  replace: { 'made-up-db': '/path/to/made-up-plugin/db.js', 'made-up-swarm': { file: '/path/to/made-up-plugin/swarm.js', since: 4 } },
  deferAddons: ['made-up-native'],
  apart: ['/path/to/app/workers/main.js']
})
```

- `replace` maps the name code imports to a module's file (a relative one is taken from the build's working folder).
  The real package is not bundled. A name is matched whole, so a path inside a package is a row of its own.
- A `require()` of a replaced package answers the module's default export where that is a function or an object, and
  the namespace otherwise. An `import` gets the module.
- With `since`, the row holds only where the version of the package installed for the importing file has that major
  version or a later one: an earlier one, or none installed, is bundled as the build finds it.
- An import written in the replacing file's own package is not replaced, so a module can wrap the package it stands
  for. Where that file is part of the app's own package, only the file itself is left out.
- A name the shim answers itself (a Node builtin, `electron`, `better-sqlite3`) is an error, as is a row whose file
  does not exist.
- The bundle names a replacing module by its package and the place in it, not by where it lies on the disk.
- `deferAddons` names packages that reach their binding through `require-addon`: each gets one that throws when it is
  called and not when it is required ([`../addon/`](../addon/README.md)). A package whose users catch the failed
  `require` and take another way is not one to name.
- `apart` names files of the app that run apart from the page, such as a program the app starts by its path. A
  `require.resolve` of one, from any file, answers its path, and no bundle holds it: nor is it built as a child, or
  read for what the app uses. A `require` of it that esbuild bundles still carries it. A path that is no file is an
  error. A relative one is taken from the build's working folder. A file not named is bundled as any other.

## What the plugin does

- Every `ready` row of `module-map.ts` matches its specifier whole, bare and `node:`-prefixed; a
  `prefixOnly` row (`sqlite`) matches `node:sqlite` alone, since the bare name is another npm package.
  A `local` row resolves to the `.ts` file of this package, a `package` row to the copy of the package that Node
  finds from the plugin's own directory (beside the shim in the port's `node_modules`, where npm hoists it, or below
  the shim), whatever directory the port builds from.
- The package `better-sqlite3` resolves to a module in `sqlite/`, apart from the table: a row of `module-map.ts` is a
  Node builtin, or a name of `electron`. A build adds packages of its own with `replace` (above).
- A package of the shim's own tree that asks for a second implementation of what a row already answers gets the row's
  module instead, so a bundle carries one of each. `process/`, the trailing-slash escape readable-stream uses for the
  npm package, is the `process` row, the page's global (the package's `process/browser.js` is a stand-in whose
  `nextTick` waits for a timer and whose `stdout` is not the page's). `string_decoder/`, which the same package asks for
  to decode `setEncoding`, is the `string_decoder` row, so every name Node decodes (`base64url` among them) decodes and
  an unknown one is `ERR_UNKNOWN_ENCODING`. `readable-stream`, which browserify-sign
  (`createSign`, `createVerify`) and hash-base (`createHash('ripemd160')`) extend, is the `stream` row, so their
  streams are the page's `Writable` and `Transform` and not those of a second copy of the package (npm nests a
  readable-stream 2 below each). Only an importer in the shim's own tree is answered: an app that writes one of these names asked
  for that package and gets it.
- `electron` has seven names, each a row that names one file: `electron`, `electron/main`, `electron/renderer`,
  `electron/common`, `electron/utility`, `@electron/remote` and `@electron/remote/renderer`. A bundle holds the
  Electron module once, however many of them it imports. `@electron/remote/main` is not that module and is no row: it
  resolves to [`remote-main.cjs`](remote-main.cjs), whatever package of that name the port has installed. Main and
  the page share a realm, so its `initialize` and `enable` do nothing. Another bundler maps it, by `aliases.json`, to
  `orivon-shim/electron/remote-main`, the same module compiled.
- Any other Node builtin (`cluster`, `v8`, `inspector`, ...) fails the build with
  an error naming the specifier and the file that imported it. Left to esbuild, `platform: 'node'`
  would keep it as an external `import`, and the bundle would fail only when run.
- An unmapped builtin's error reads exactly `'<name>' is a Node builtin the Orivon shim has no
  module for (imported from <file>); see src/shim/module-map.ts`; a port parses it, so the wording
  is stable.
- It registers an `onLoad` for this package's own `.ts` files, filtered to the package's folder. It compiles each (see "A file of the
  package is compiled one way" below) and adds the MIT notice to it (see "The MIT notice travels with every bundle"
  below).
- It registers one `onLoad` over the app's files and its installed packages (`source-pass.ts`), which answers only for
  a file it changes: one with a non-literal `import()`, a `register('<literal>')` of `module`, or a word of "What a
  file's words add to its bundle" below. Every other file is left to the build.

esbuild runs the `onLoad` callbacks in plugin order and the first to return contents takes the file. A port that has
its own `onLoad` lists its plugin **before** `orivonShimPlugin()`: listed after, it never sees a file the shim's plugin
changes. Its callback then has the file, and what the shim would have changed in it is not changed. For one of the
package's own files the notice goes with the file.

## What a build asks the plugin

Each `onResolve` and `onLoad` whose filter matches is a round trip between esbuild's process and the plugin's, and under
`esbuild-wasm` those round trips are most of a build. So a filter names what its hook can answer and no more, and
[`resolve-filters.ts`](resolve-filters.ts) holds what they share: the hooks that ask about a package name share one
`onResolve`, the browser field is asked about package names and the file names some field lists, and the sync hold about
the build's entry points. Where only the importer or the kind decides (a relative `require()` of an ES module, a
thread pool's own imports), the pass over the app's sources marks the specifier and the hook matches the mark. A relative
`require()` in a file that the pass does not read, such as another plugin's own module, is therefore left as esbuild
answers it.

The sync helper's scan of the app's files compiles only a JavaScript file that names one of the calls it looks for,
and follows no import of a built-in.

The package's own `.ts` files are compiled ahead into `dist/plugin/` when `dist/` is built, and the plugin takes one
where the hash of its source matches and no source map is asked for ([`precompiled.ts`](precompiled.ts)); otherwise it
compiles the file as the build runs. A checkout with no `dist/` compiles every file.

`node scripts/plugin-bench.mjs` prints the seconds and the calls of a build for each `modules` and `role`, and
`tests/round-trips.test.ts` bounds the calls for a page of one line.

### Asking where a name goes

A hook that has to know where a name goes asks esbuild (`build.resolve`), which makes a new resolver for each question:
it lists the folders and parses every `tsconfig.json` above the importer again. [`resolve-cache.ts`](resolve-cache.ts)
stands between every hook of this plugin and that call, and [`package-look.ts`](package-look.ts) reads what the
installed packages say. Both keep what they read for one build: a rebuild starts afresh.

- The wrappers for `require()` of an ES module and for a default export only Node lacks are not asked about at all
  where no file the name can go to, in any `node_modules` folder above the importer, is an ES module (`.mjs`, or `.js`
  under `"type": "module"`), or lies in a package with a `node` condition.
- An answer is kept by what it depends on: the package folders found, by their real paths, for a package name; the
  importer's folder for a relative one.
- A name that something may send elsewhere is asked about for each folder that imports it: one that `alias` names; one
  a `paths` pattern of any `tsconfig.json` or `jsconfig.json` above the importer matches, or that has an entry in its
  `baseUrl` (with `extends` followed, and `tsconfig` and `tsconfigRaw` read); one the `browser` map of a package above
  the importer names; that package's own name and `#` imports; anything under Yarn's PnP; and any name where a config
  cannot be read. `external` needs no look.
- A package `replace` answers is asked about for each importer: the module that stands for it may import the package itself.
- **Plugins placed before this one** need no look either: the plugin is asked about a name only after they have declined
  it, and they decline the same question again. One exception: the walk that looks for waits in an app's program asks
  about names nothing has declined yet, and a plugin that sends one package name to different places by which file of
  the same installed packages imports it is taken at its first answer there.
- **A plugin placed after this one** may answer what this one declines, by who imports: then nothing is kept across
  files and everything is asked. Put `orivonShimPlugin()` last where a build is slow.

## Browser builds in a program written for Node

With `builds` left out, a page bundle whose own files import a system built-in (`fs`, `net`, `readline`,
`child_process` and the like) and that holds a package's `browser` build warns once, naming those packages
([`browser-builds.ts`](browser-builds.ts)). `builds: 'node'` takes their Node builds; setting either value ends the warning.

## A forked module is bundled for the child

A `fork` of a file the build can read, and a `spawn` or `execFile` of `process.execPath` (or `node`) with such a file first in its arguments (a literal path, `__dirname` or `import.meta.dirname` joins, `require.resolve`,
`new URL(..., import.meta.url)`, or a name holding one) is built as an ES module under `orivon-child/` beside the
output ([`child-modules.ts`](child-modules.ts)); list each in the manifest's `assets` (the `children` option gives
them). Two files that differ only in their extension keep it in the child's name (`worker.cjs.mjs`), and a classic script loaded from another folder than its page asks for its children beside itself, also from code that runs later. A name is read as the binding seen where it is used ([`constant-value.ts`](constant-value.ts)): one that is never given another value takes the place of the argument; where it may hold several, each script is bundled and the call is left as written. `forks` names the files a program forks by a path it makes as it runs, and `forks: false` leaves every child to
a build tool that bundles them itself. A build with `dirname` (an Electron app's) makes none.

The same holds for the script of a thread: `new Worker` in a file that imports `worker_threads` or `threads`, and, in a file that runs threads or children, a `__dirname` join, `require.resolve('./x')`, `new URL('./x', import.meta.url)` or `fileURLToPath(import.meta.url + '/../x')` naming a script, in the app or in a package (a pool's own worker). The address `new URL` makes is replaced by the script's `file:` one only where the file imports `worker_threads`, `child_process` or a pool package, or is read by `fileURLToPath`: elsewhere, and right inside a `new Worker` of a file that imports no `Worker` of Node's, it is the page's own Worker or service worker that loads it, and it stays as written; the bundle also notes that the address stands for the script, so a `new Worker` of Node's started in another file finds it. A pino transport's `target` is bundled too, where it can be read without running the program: a string, a constant holding one, `{ target }` in shorthand, or either side of a condition. Each child holds the other scripts found, unrun, so a pool's worker loads the program's handler with `require` or `import()` by its path. A script read this way that does not bundle is a warning, not a failed build.

## The Worker runtime as a file

A child, a fork and a thread start from the Worker runtime, which a bundle that can start one holds packed
(7.6 MB of its size) and unpacks at the first start. `orivonShimPlugin({ workerRuntime: 'file' })` writes it
beside the output instead, as `orivon-shim-worker.js` and, for a WASIX program's Worker,
`orivon-shim-worker-wasix.js` (with `orivon-shim-worker-wasix-window.js` for a program started with `inPage.sockets`,
`inPage.devices`, files with a `size` or `ORIVON_MEMFD_OWN=1`), and the bundle holds only where they are: a page that starts
no child never loads them. The site serves them beside the bundle and lists them in its manifest's `assets`, which the
build says while the manifest does not. Where one is missing the child fails with an error that names the file. A
child's own bundle (`orivon-child/`) names the same files. A bundle under `modules: 'shared'` holds no
runtime of its own, and the option does nothing there ([`worker-runtime-file.ts`](worker-runtime-file.ts)).

## Which build of a package a bundle takes

The plugin's `builds` option is `'browser'` by default, so a `platform: 'browser'` build takes a package's browser build, and `builds: 'node'` (what a page with Node integration, or a Node program built for the browser, needs, and what `role: 'main'` and `'process'` mean) takes its Node build, as `platform: 'node'` does. In a browser build `axios`, `node-fetch` 2 and `agentkeepalive` ignore the program's `agent`, `ws` cannot serve and `pino` has no `pino.destination`; `unicorn-magic` gives its Node export in every build, since its browser export lacks the `toPath` that `execa` imports.

**Thread pools.** The plugin builds a thread's script for Node, so where `builds` is left out the page takes `workerpool`'s and `threads`' Node builds too: their browser builds speak only to a web Worker ([`program-platform.ts`](program-platform.ts)). A pool made with no script of its own starts the package's worker file, bundled under `orivon-child/` like any other. An optional dependency a package asks for and that is not installed is a module that throws `MODULE_NOT_FOUND` where it is required, not a build error.

## Options

`orivonShimPlugin()` with no argument does what the list above says and nothing more, and
writes the bytes it wrote before it took options (`tests/plugin-options.test.ts`). Each option adds one thing for a
build that turns an Electron app into a page, where the app's main process, its preload and its page's own scripts are
bundles of one page, started by a boot script ([`src/shim-electron/`](../../shim-electron/README.md)):

```js
const standIns = []
await build({
  entryPoints: ['src/main/index.js'],
  bundle: true,
  platform: 'node',
  format: 'iife',
  plugins: [orivonShimPlugin({ modules: 'shared', role: 'main', dirname: 'source-folder', appRoot: projectDir, standIns })]
})
for (const { kind, name, file, line } of standIns) console.warn(`${file}:${line}: ${name} (${kind}) throws when required`)
```

| Option | Values | Left out |
|---|---|---|
| `modules` | `'bundled'`, `'shared'` | `'bundled'`: the shim's modules are in the bundle |
| `role` | `'page'`, `'main'`, `'preload'`, `'process'` | `'page'`; read only with `modules: 'shared'` |
| `dirname` | `'main-folder'`, `'source-folder'` | `__dirname` and `__filename` are the file's place below the app's folder under `/orivon/app`; a CommonJS output, and any but an ES module for `platform: 'node'`, keeps the free names |
| `appRoot` | a folder | the build's working folder |
| `standIns` | an array the plugin fills | a package's unmapped builtin fails the build |
| `asyncContext` | `'auto'` (the default when `modules` is `'bundled'`; `true` is the default when `'shared'`, since one bundle cannot see what another imports): an app that asks for `async_hooks`, `domain` or `node:test` has its async functions rewritten, so a store follows an `await` ([`../async-context/`](../async-context/README.md)); `true` rewrites any app, `false` none. The build prints a warning for each file and function it could not, and none is rewritten without `bundle: true` | `'auto'` |
| `builds` | `'node'`, `'browser'` | `'node'` under `role: 'main'` and `'process'`, `'browser'` otherwise |
| `workerRuntime` | `'bundle'` or `'file'` | where the Worker runtime is: packed in the bundle, or a file beside it (above) |
| `forks`, `children` | a list of files or `false`; an array the plugin fills | every `fork` the build can read is bundled |
| `replace`, `deferAddons`, `apart` | a module for a package; a list of add-on packages; a list of files (see "Options for what the build knows" above) | every package and file is bundled as it is |

**`modules: 'shared'`: the bundle holds no builtin and no `electron`.** Every row of the table, and
`@electron/remote/main`, resolves to a stub whose whole body is
`module.exports = globalThis.__orivonElectron.runtime.require('<specifier>')`, one stub a row
whichever of its two names (`fs`, `node:fs`) an import wrote. `globalThis.__orivonElectron` is the one global of the
Electron runtime ([`seams.ts`](../../shim-electron/seams.ts)), and its `runtime` is the script the page's boot loads
before main: so main, the preload and the page get the same `fs`, the same `events` and the same `electron`. The stub
is CommonJS. A `require()` therefore gets the module object itself, and esbuild reads each name of
`import { readFileSync } from 'fs'` off that object where the code uses it, in `iife` and `esm` output alike. A stub
asks the runtime when the first module that needs it starts, never as the bundle loads. It asks by the name the
runtime holds a module under: the bare one, which answers the `node:` form too. One row stays in the bundle:
`node:sqlite`, with its engine, `orivon-node-shim/sqlite-ready` and the `better-sqlite3` adapter, because the engine
starts asynchronously and fetches `sqlite3.wasm` beside the module that holds it, and a classic script can do
neither. An unmapped builtin fails the build as it does without the option.

**An `import` gets the names a module object answers without owning them.** esbuild gives an `import` of a CommonJS
module the names its object owns, and a module of the shim answers more than it owns: a member it refuses
(`http2.connect`) is a function the object makes when the name is read, which throws by name when called.
[`shared-names.generated.json`](shared-names.generated.json) lists those names by module: each is a name of Node's
module ([`node-builtin-exports.generated.json`](../node-builtin-exports.generated.json)) that the module's namespace
exports in a bundle that carries the module, and that the object the runtime holds does not own. Under `read` are
the names the object answers with a value of the kind the namespace has; under `none`, those the namespace exports
with no value (`stream.compose`), whatever the object answers. An `import` of a module with any,
written `import` or `import()`, resolves to an ES module over the stub (`http2` inside it is the stub, so the runtime
is still asked once):

```js
export * from 'http2'
export default require('http2')
export const { connect, createServer /* , each other name to read for http2 */ } = require('http2') ?? {}
export const constants = void 0 /* , each other name with no value */
```

So `import { connect } from 'http2'` is a function as the importing module starts, and the call throws by
name, as in a bundle that carries the module; and `compose` is a name of `import * as stream from 'stream'`, with
no value. A name to read is read off the object once, as the first module that imports it starts. Every other name
is read off the object where the code uses it, and the default import and `require()` are the object itself: a
member one bundle replaces (`fs.readFile = wrapped`) is what the others read. A module with no listed name
(`events`, `string_decoder`) resolves to the stub alone. So does `electron`, under each of its names: the runtime's
module owns every name its namespace exports, `getOrivon` and `ElectronShimError` among them. So does `process`: an
import of it reads the `process` of the bundle's role. Main is given `electron` through one object of its own, which reads and writes
through and has no `ipcRenderer`, `contextBridge`, `webFrame` or `webUtils`: a package tells by them that it runs in a page. A name Node's module does not have is not listed, and an
import of it reads `undefined`: a module's namespace holds Node's names and a few helpers one file of the shim exports for
another (`tls.connectTls`), which `tests/namespace-names.test.ts` lists and fails on any other. `tests/shared-names.test.ts` reads every name of every module in a
shared bundle and in one that carries the modules, calls each name to read, and fails when the file is stale;
`ORIVON_WRITE_SHARED_NAMES=1` rewrites it after a module gains or loses an export.

**`role`: whose `process` the bundle sees.** With shared modules the free name `process`, in every file of the
bundle, and the modules `process` and `node:process`, are `globalThis.__orivonElectron.runtime.process('<role>')`. The
runtime answers main an object that inherits from the page's `process` and carries its own `type`, `argv` and
`resourcesPath`, and every other role the `process` of the realm it runs in; the values are the runtime's, set as the
page boots, never the build's. The bundle asks once, as it starts, and a bundle that never names `process` does not
ask. It is esbuild's `inject`: the plugin adds one entry to the build's `inject` list, so a `define` of
`process.env.NODE_ENV` still wins, and `globalThis.process` written out in full is the page's own.

For the role `main`, the free name `console` is injected the same way. An import's binding cannot be assigned, so a file
that assigns the name has those assignments, and nothing else, rewritten to a property that writes it
([`main-console.ts`](main-console.ts)): what every file of main reads is what was assigned, and the text of a function
holds `console` as it was written, which is what runs when main sends it elsewhere.

**`dirname`: what `__dirname` and `__filename` answer.** Under `platform: 'node'` esbuild leaves both as free
names, which a page does not have. With the option, each module that reads one starts with a declaration of it, placed
after a hashbang and a `'use strict'` so the directive stays one, and on the line the module's code starts on so no
line moves. The values are expressions over `globalThis.__orivonElectron.env.config`, the config the page's boot was
given, evaluated when the module starts: the bundle holds no app path.

- `'main-folder'`: `config.mainDirname` in every module, and that folder with the module's own file name for
  `__filename`. It is for an app whose own build writes main as one file: every module of it saw that file's folder. A module is kept in
  `require.cache` under its place in the app instead, since every package's `index.js` would be one there.
- `'source-folder'`: `config.appPath` with the module's folder as it lies below `appRoot`, so `src/main/lib/x.js`
  reads `<appPath>/src/main/lib`, and a package's module `<appPath>/node_modules/<package>/...`. A file outside
  `appRoot` has the name [A file's name](#a-files-name) gives it.

Which names a module reads is esbuild's own answer (a `transform` of the file with a `define` for each name, which
replaces a name only where nothing binds it): a module that declares `__dirname` itself keeps its own, and a
parameter of that name is left alone. It is a step of the one pass over the app's sources
([`source-pass.ts`](source-pass.ts)), which takes a file for this only when the file reads one of the two names.

**`standIns`: a package's missing module throws when required, and is listed.** An unmapped builtin, or a `.node`
file, that a file below a `node_modules` folder imports resolves to a module that throws by name:
`'cluster' is a Node builtin the Orivon shim has no module for`, or
`'<package>/build/Release/addon.node' is a native addon, which a bundle does not hold`. The error's `code` is
`MODULE_NOT_FOUND`, Node's for a module that is not installed, so a package that requires an optional module inside
`try` takes its other path. A `require()` throws where it is called; an `import` throws as the importing module
starts. Each is added to the array once per importing file, as `{ kind: 'builtin' | 'addon', name, file, line }`:
the specifier as written, the importing file's absolute path, and the line that first names it (0 where it was not
found). The array is emptied when a build starts and sorted by file and line when it ends, so it always holds the
stand-ins of the build that ran last. In the port's own files nothing changes: an unmapped builtin is the error
above, in the same words, and a `.node` file is esbuild's own error. An addon a package finds by a computed path
(`bindings`, `node-gyp-build`) is never seen by a build, and is not listed.

### The program knows its own name

With every option, and with none, a bundle gives a program the names Node gives it
([`program-identity.ts`](program-identity.ts); a `role: 'preload'` bundle is left out). A module's file is its place
below `appRoot` (the build's working folder where left out) under `/orivon/app` ([A file's name](#a-files-name)), or the values of `dirname` where that
is set:

- The entry point sets `process.argv[1]` to its file before the first module runs, and `argv[0]` to `execPath`
  (`/usr/local/bin/node` where that is empty). The first bundle of a realm names the program. It also remembers where
  its script is served, so `fork(process.argv[1])`, `new Worker(__filename)` and `cluster.fork()` load that script.
- `import.meta.filename`, `dirname` and `main`, and `require.main`, answer for the module, `require.main === module`
  being true in the entry point only.
- `import.meta.url` reads as the module's `file:` URL where `fileURLToPath` or `createRequire` is given it, where it
  stands beside `pathToFileURL` or `process.argv` in a comparison, and in `fileURLToPath(new URL('.', import.meta.url))`.
  Everywhere else it is left, so `new URL('./asset', import.meta.url)` names the served asset. At run time,
  `fileURLToPath` and `createRequire` read an address of the page's own origin as the file at its path below
  `/orivon/app`.
- A classic script (`iife`, `cjs`) has no `import.meta`, so there every other read of it answers an object of the
  shim's: `url` the address the script is served at (a page's script element, else the path a forked child was started
  with, else the Worker's own address), `filename`, `dirname`, `main` and `resolve`. A member the build's `define` sets
  is left to the build.
- `createRequire(import.meta.url)` called with one string, directly or through the constant that holds it, is a
  bundled `require`. Where the constant is named `require`, its own method names and `export const require` stay as
  written. A request the build cannot resolve stays a call at run time, and so does one made where a
  parameter of the same name takes over.
- In a CommonJS file with no `module` of its own, `module.parent` is `null` in the entry point and the program's
  `module` record elsewhere, and `require.main.require` of one string is a bundled `require` from the program's folder.
- A file that reads `console.Console` loads the `console` module, which puts the class on the global console.

The step reads the text with comments and strings blanked ([`source-mask.ts`](source-mask.ts)), and moves no line. It
takes a file only when it changes it, so a port's own `onLoad` listed after the plugin does not get a file the step
changed. A build with one entry point names it through esbuild's `inject` and leaves the entry file alone; with
several, each entry file is one the step changes.

### A file's name

`__filename`, `__dirname`, `import.meta`, `process.argv[1]`, `require.resolve`, a child's script and the names
esbuild writes above and on a module's wrapper all name a file the same way ([`places.ts`](places.ts)), and none
names a folder of the computer that built it above the file's own project.

| The file lies | It is named |
|---|---|
| inside `appRoot` | by its path from there: `src/main.js` |
| outside, below a `node_modules` | from the first `node_modules` in its path: `node_modules/<package>/...`, wherever that folder is |
| outside, anywhere else | `outside/<8 hex>/<path in its project>`: the project is the nearest folder above the file with a `package.json` that has a `name`, else the file's own folder; the hex is a hash of the way from `appRoot` to it |
| in this package, linked in from elsewhere | `node_modules/orivon-shim/...` |

The files of one project keep their places relative to each other, so `path.join(__dirname, '..', 'data')` finds a
neighbour. The hash is the same on every computer that lays the folders out alike. A package of a folder further
out than `appRoot`'s own of the same name is named as a file outside. Two packages of one name and path in two
`node_modules` folders that no lookup from `appRoot` reaches share a name.

esbuild itself names a module from the build's working folder. Where that is not the file's name, the plugin
rewrites the comment and the wrapper key in the outputs, and so turns `metafile` on. The `metafile` keeps esbuild's
names, and so does a source map's `sources`, which must reach the real files: a build that publishes its maps
publishes the folders between the output and each source.

### `require` beside calling it

esbuild answers a `require` of a string and throws for everything else. The plugin
([`require-members.ts`](require-members.ts), [`../polyfills/bundle-require.ts`](../polyfills/bundle-require.ts)) gives a
CommonJS file with no `require` of its own the rest of Node's:

- `require.resolve` of one string is the path of the file below `/orivon/app`, and the bundle carries that file, so
  `require` of the answer is the bundled module. In a file that runs threads or children, such a lookup of an ES module from another ES module is replaced by the path alone. `fork`, `new Worker` and `fs.readFile` of it need the site to serve
  that file.
- A file `apart` names is answered by its path and not carried. One named at run time
  (`require.resolve('..' + specifier)`) is answered from the worker entries the page's runtime knows
  ([`../../shim-electron/README.md`](../../shim-electron/README.md)).
- A request made at run time, `require.resolve` of one, `resolve.paths`, `cache` and `extensions` are `module`'s own
  over the site's files. A file it loads must be in the site, listed in the manifest's assets, with the `package.json`
  files that say how it resolves. A `require` esbuild bundles itself, such as `'./locales/' + name + '.js'`, stays
  esbuild's and needs the extension.
- A file that hands `require.resolve` on as a value, such as a default parameter, is answered for the requests it gives
  its own calls as a first string: the path of each file the build finds, which the bundle does not carry.
- A file with a computed `require` carries each module its data names by a relative path, such as the list a loop
  requires one by one. A path that is an argument of a call is left out, since a call may name the script of a child.
- Where a file of the program reads `require.cache`, each CommonJS file the bundle holds is a module of that cache:
  `delete` then `require` runs it again. A `.json` file stays as it was first read. A `require.extensions` handler sees
  only the files loaded from the site at run time, since a bundled file was compiled by the build.
- `import.meta.resolve` of a builtin or a package the build finds answers as Node does.

A build whose files use none of this holds none of it. A library that finds its caller from an error's stack
(`import-fresh`, `caller-path`) reads the bundle's own address, and `proxyquire` needs the `dirname` option for its
`__filename`.

### The shared runtime

[`shared-runtime.ts`](shared-runtime.ts) is the entry of the script that `modules: 'shared'` stubs read. Bundled with
`orivonShimPlugin()`, with no option, as a classic script (`format: 'iife'`), it gives the runtime at
`globalThis.__orivonElectron.runtime` every builtin of the table but `node:sqlite`, each under its bare name, with
one `runtime.define('<name>', require('<name>'))` a row: the plugin resolves each `require()`, so the runtime holds
what `require()` answers in Node. `electron`, under each of its names, is the runtime's own to answer. Every builtin
is evaluated as the script loads. `tests/shared-runtime.test.ts` holds the list equal to the table, and runs a main
and a preload built with shared modules against the script.

The boot of a hidden window's page loads the same script in the window's frame, which gets a runtime of its own: its
first module, [`frame-globals.ts`](frame-globals.ts), gives the frame Node's globals before any builtin is evaluated
(a browser gives a frame none), and the builtins the script then evaluates are the frame's own, as each window of
Electron has its own.

## Design notes

**The plugin loads without this repository's TypeScript setup.** It is erasable TypeScript, imports
only `node:` modules, `import type` from esbuild and [`plugin-options.ts`](plugin-options.ts) by the name the file
has, and reads its alias table as JSON, because a
port loads it by absolute path under Node's type stripping: no `.js` specifier that names a `.ts`
file, no tsconfig paths, no `enum`. `tests/esbuild-plugin.test.ts` loads it that way from a
temporary directory. `tests/alias-table.test.ts` fails when the JSON is stale;
`ORIVON_WRITE_ALIAS_TABLE=1` rewrites it after a `module-map.ts` edit.

**A package the shim depends on keeps its `browser` field, even under `platform: 'node'`.**
`crypto-browserify` and what it stands on (`create-hash`, `randombytes`, `browserify-sign`, ...)
each ship a Node entry point that requires the very builtin they implement; through this plugin
that is the shim's `crypto` again, and the cycle leaves `createHash` undefined. esbuild applies a
`browser` field only for `platform: 'browser'`, so the plugin applies it, for the files of the shim
and of the packages `orivon.shimPackages` in this package's `package.json` names and those reach, and for those only: the port's own
packages, and every other package in the same `node_modules`, resolve as a Node bundle does. Provisional: it
reimplements the part of esbuild's `browser` handling the shim's tree needs (a string that replaces
`main`, whether `main` is written `lib/index.js` or `./lib`; `"./file": "./other"` and `"lib/file": "lib/other"`,
with or without an extension; `"name": false`), and a nested `package.json` with no `name` (only a `type`)
belongs to the package above it. Through the plugin, every consumer's esbuild does this work on the shim's source; `dist/`
([`scripts/build-dist.ts`](../../../scripts/build-dist.ts)) is the same tree with it done once, for every other bundler.
Those packages are found the way Node finds them from the plugin's directory, by their real paths, the ones esbuild
reports: pnpm keeps each package and its own dependencies under `node_modules/.pnpm/`, and a worktree's `node_modules`
may be a link, so the names under `node_modules/` alone miss them and `createHash` is undefined again. Installed as
`node_modules/orivon-shim/`, the shim's dependencies sit beside it, not below it, so nothing is looked up under the
package's own directory alone (`tests/esbuild-plugin.test.ts`, "installed as a dependency").

**The MIT notice travels with every bundle.** A port bundles this package's code into its app, and the MIT License asks
for its copyright and permission notice in every copy or substantial portion of it. The plugin appends one legal comment
to each of the package's own `.ts` files, in a checkout and installed alike, whether esbuild resolved the file or the
plugin did: `orivon-shim`, `MIT License`, the copyright line of [`LICENSE`](../../../LICENSE) and the URL of its full
text. esbuild keeps a legal comment where the build's `legalComments` says and writes identical ones once, so a bundle
holds the notice once however many of the package's files are in it: at the end of the bundle by default, in a
`.LEGAL.txt` beside it with `legalComments: 'external'`. Below `node_modules` esbuild lists it in its "Bundled license
information" block, with `*/` written `*)`. A bundle with none of the package's code carries none. What it does not
reach:

- `legalComments: 'none'` drops it, as it drops every other package's notice: a port that ships the bundle keeps the
  default, or ships the `.LEGAL.txt` that `external` writes. `inline` keeps it at the top of each file instead of once.
- A port's own `onLoad` that takes a file of the package replaces its contents, and the notice with them.
- A JSON table of the package takes no comment, so the notice rides on the module that imports it; the plugin's `index.js`
  and the empty stand-in module `empty.cjs` take none.

`tests/license-notice.test.ts` builds both layouts and holds the notice's copyright line equal to `LICENSE`'s;
`scripts/pack-smoke.mjs` asserts it in the bundle of the packed package.

**The notices of the third-party code do not travel with a bundle: [`NOTICE`](../../../NOTICE) holds them.** The modules
ported from Node.js carry Node's notice as a `//` comment, which `legalComments` does not keep (it keeps `/*!`, `//!`
and `@license` comments, and of a `//!` run only its first line), so a bundle holds Node's notice nowhere; the Brotli and
Zstandard engines carry theirs as `/*!` comments, which it keeps. A bundle of this package's code carries the MIT notice
above; an app that ships one ships `NOTICE` beside it, as a collector of notices reads it from the package's root.
`scripts/tests/notice.test.ts` holds `NOTICE` to the third-party notices in the sources.

**A site built with another bundler ships the compiled modules, and the notice travels with them.** `dist/` is built
with this plugin, so each of its files that holds the package's code ends with the same legal comment
(`scripts/tests/build-dist.test.ts` holds that). Whether a site's own bundle keeps it is that bundler's rule: esbuild
keeps it; webpack keeps it unminified and, minified, writes it to the `.LICENSE.txt` beside the bundle; Vite 8 keeps it
unminified and drops it when it minifies; Vite 7 drops every legal comment. A build on Vite, minified or on Vite 7, adds
the notice back after its minifier has run.

**A file of the package is compiled one way.** esbuild reads a `tsconfig.json` for no file below `node_modules`, and
attaches one only to a file its own resolver found, never to a path a plugin returned from `onResolve`. It also loads a
module once, with what the route that reached it first gave it. A file the alias table and a relative import both reach
would therefore be compiled by whichever came first, and that order is not fixed from one build to the next. The plugin's
`onLoad` takes the decision away from esbuild: it hands every `.ts` file of the package, read from disk, to
`esbuild.transform` with `shimTsconfigRaw` (exported, and held equal to `tsconfig.json` by
`tests/tsconfig-options.test.ts`) and returns JavaScript, with an inline source map when the build writes maps, so a map
still names the original `.ts`. A checkout and an installed package compile alike, whatever route reached a file:

- `shimTsconfigRaw` carries `strict`, `target` ES2023 and `verbatimModuleSyntax`: the `"use strict"` directive, define
  semantics for class fields, and an import kept unless it is `import type`.
- esbuild writes the directive only inside the wrapper (`__esm`, `__commonJS`) of a module it wraps, the ones a
  `require()` or a CommonJS importer reaches; the rest of a bundle has none, and ES module output is strict as a whole.
- The compile is two steps, `esbuild.transform` and then the build's own, so esbuild numbers a local name that clashes
  with a top-level one (`decode22`) the same way in both layouts. `tests/installed-compile.test.ts` holds the checkout's
  bundle and the installed one equal, and the bundles of one file reached by two routes in either order equal.

Another build tool applies `shimTsconfigRaw`, the object esbuild takes as `tsconfigRaw`, to the `.ts` files below
`node_modules/orivon-shim/src/` and to no other. In Vite, `transformWithEsbuild(code, id, { tsconfigRaw: shimTsconfigRaw })`
gives such a file the directive and define-semantics class fields; Vite's own call, with no tsconfig below
`node_modules`, gives it neither.

**A package row named like a builtin is asked for with a trailing slash** (`name/`). Under
`platform: 'node'`, esbuild otherwise answers the name with the builtin.

**A CommonJS `require()` of a local module gets its default export.**
`require('assert')` is the function in Node, `require('process')` is the global, and `require('fs').x = y`
patches the one module every other file sees, while esbuild answers a `require()` of an ES module with
a copy of its namespace. The plugin answers a `require-call` of a local row with a small CommonJS
wrapper (the `orivon-shim-require` namespace) that exports the default when it is a function or an
object, and a copy of the namespace only when a module has no default.

**A bundle keeps the names of what a module exports only where the module pins them.** A function is named after
its binding, esbuild renames a binding that collides with another module's (`ok` becomes `ok2`, `Interface` becomes
`Interface2`) and a minified build renames every one, so `fn.name`, `util.inspect` of an instance and a stack frame
read wrong in a port's bundle. A module gives each function and class it exports Node's name with
[`pinNames`](../pin-names.ts), as a string no bundler touches. `tests/bundled-names.test.ts` bundles every module of
`module-map.ts` alone, plain and minified, with `keepNames` off, walks what it exports (functions, classes, their
static and prototype methods, the functions inside an exported object) and compares each `.name` with Node's, so
a module that adds an export it does not pin fails there, and so does a module added to the table. Where Node's own
name is an accident (an empty string, `deprecated`, `wrappedFn`) the shim's may be Node's or the member's key. A
module that legitimately differs is an entry of the test's `NODE_NAME_EXCEPTIONS`, with the reason and the
`support.json` row that says so.

**What it may depend on.** Node's own modules, and `import type` from `esbuild`.
**What it must never import.** Any other file of this repository, Orivon's [`src/broker/`](https://github.com/OrivonBrowser/orivon-mvp/tree/main/src/broker)
or `electron`. `is-shim-source.ts` treats this directory as build tooling: a module here resolves
`node:fs` to Node's own. [`shared-runtime.ts`](shared-runtime.ts) and [`frame-globals.ts`](frame-globals.ts) are the
files here that are not build tooling: they run in the page. The first composes the Electron runtime with
[`runtime.ts`](../../shim-electron/runtime.ts) over the real parts ([`factories.ts`](../../shim-electron/factories.ts)),
and reaches every builtin by a `require()` that the plugin resolves; no test imports it, it is only ever bundled. The
second gives a hidden window's frame Node's globals with [`../globals.ts`](../globals.ts) and the `buffer` package.

## Words that bring a module in

A file of an app or of an installed package that names one of these words loads the module that serves it, before the
rest of the file (`named-features.ts`), so a bundle holds the module exactly when its code asks. The file gets an `import`
where esbuild reads it as an ES module and a `require` otherwise, on the line its code starts on. Under
`modules: 'shared'` the runtime script holds them already, but for the recorder of listeners, which has to run as the
app's code does.

| Word | What the bundle holds |
|---|---|
| `getBuiltinModule` | every built-in, each evaluated when asked for (`polyfills/cjs-builtins-all.ts`); `node:sqlite` where the file names it too |
| `dlopen` | the addon loader, which sets `process.dlopen` |
| `loadEnvFile` | `fs` and `util` |
| `process.binding` | the bindings that are data or plain calls (`polyfills/process-bindings.ts`) |
| `networkInterfaces`, in a file that names `os` | a question to the browser for the computer's addresses as the program starts (`polyfills/os-interfaces.ts`), also under `modules: 'shared'` |
| `getEventListeners` | a recorder of the listeners added to a platform `EventTarget` |

A word built while the program runs is not seen. The module is loaded before the file's first statement that names the
word, so after what the file requires and runs ahead of it, which may be what installs `process`; the recorder of
listeners is loaded before all of the file. A file with a `require` of its own has its body put inside a function (an ES
module gets an `import` at its end), so that the added call still reaches the build's `require`.

## `import()` of a name made at run time

[`runtime-imports.ts`](runtime-imports.ts), a step of the source pass that every build runs. An `import()` whose
argument is not a string literal, in the app's own files and in the packages it installed, calls the loader of
[`polyfills/module-import.ts`](../polyfills/module-import.ts): a `file:` URL, a `data:` URL, a builtin, and a path or
package the app holds as files load as in Node. A relative specifier and an `https:` URL stay the engine's own
`import()`, and so do a path or a package that names none of the app's files and a URL of a scheme the loader does not
serve (`ipfs:`, `web3:`). A `register('<literal>')` of `module` gets
the hook module it names bundled. A literal `import()`, a choice between two literals and a `./` or `../` pattern are
esbuild's, as without the plugin. A bundle that holds such a call holds the `module` module. A file is read by parsing
it, TypeScript and JSX as the JavaScript esbuild makes of them with the file's `tsconfig.json`; a change that would
leave a file that no longer parses is not made.

An `import()` in a string written as a literal and given to `Function` or `eval`, which a CommonJS package does to keep
a compiler from turning it into `require`, is handed an `import()` of the file that holds the string, so a relative
specifier resolves from that file. A specifier written in the string, or passed as a literal where the file calls what
the string makes, is bundled; any other goes to the loader. A string built while the program runs is left as written.
