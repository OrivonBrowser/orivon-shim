# `@orivon/shim`

Node's builtins and `electron`, rebuilt on `window.orivon`, for apps that run in the
[Orivon browser](https://github.com/OrivonBrowser/orivon-mvp). An ordinary Node server or
Electron app is bundled together with this package, and its `require('net')`, `require('fs')`,
`require('http')`, `require('child_process')`, `import ... from 'electron'` and the rest then
land on code that asks the browser, through the capabilities the app declares, instead of the
operating system.

The package is the shim's source, a hash-checked copy of Orivon's `src/contracts/` (the types of
`orivon.*`), and the tables of what works. Node 22.13 or later builds with it.

## Install

```sh
npm install --save-dev @orivon/shim esbuild
```

`esbuild` 0.25 or later is the one bundler with a plugin here; [`esbuild@0.25.12`](package.json) is the
version these tests run with.

The package ships no lockfile and no `npm-shrinkwrap.json`: the project's own `package-lock.json` pins the
versions of the shim's dependencies, and an install brings the shim's `dependencies` and none of its
`devDependencies`.

## Bundle with esbuild

```js
import { build } from 'esbuild'
import { orivonShimPlugin, shimAssets, virtualRoot } from '@orivon/shim'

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
bare and `node:`-prefixed) now resolves to it. Any other builtin (`cluster`, `v8`, ...) fails the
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

### Electron apps

`electron` is a row of the same table: `import { app, dialog, ipcRenderer } from 'electron'`
resolves to [`src/shim-electron/`](src/shim-electron/README.md), which rebuilds Electron's `app`,
`dialog`, `safeStorage`, `clipboard`, `shell` and the rest on `orivon.*`, or refuses a member by
name. [Which APIs work](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/planning/compatibility/table-2b-electron.md)
is Orivon's Electron table. Bundle with the plugin as above.

## Other bundlers

The plugin is esbuild's. With another bundler, alias each specifier **exactly**, `node:` forms
included (webpack: `util$`): a prefix alias also captures subpaths and sends the shim's own imports
back into the shim. The table is `@orivon/shim/bundler/alias-table.generated.json`: one entry per
specifier, a `local` one naming a file under `src/shim/` (`./polyfills/util.js` is
`@orivon/shim/polyfills/util.js`, which the package's `exports` map to the `.ts` source), a
`package` one naming an npm package. A row marked `prefixOnly` (`sqlite`) is only the `node:`
form: the bare name is another npm package.

## What is supported

[`src/shim/support.json`](src/shim/support.json) is the one table of what works: every member of every Node
module and every export of `electron`, each with its level (full, partial, different, security or
unsupported), a note and the short line a build prints beside a use. The package serves it as
`@orivon/shim/support.json`, and `src/shim/tests/support-table.test.ts` holds every row to the real module.
[`docs/compatibility/`](docs/compatibility/) keeps the reasons and the measurements behind a row. Start at
[`table-2a-node-modules.md`](docs/compatibility/table-2a-node-modules.md), which has a row for each
of Node's modules and points to the table of its topic: files, network, crypto and compression,
streams and events, running code (`child_process`, `worker_threads`, WebAssembly, native addons),
globals and `process`. A member the shim does not build throws a named `OrivonShimError` when
called, never when read, so feature detection keeps working.

## This repository and Orivon

This repository is the shim's source of truth. Orivon pins a version of `@orivon/shim`, and an app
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
```

Dependencies are JavaScript and WebAssembly only, so that `npm install` works on Windows, macOS and
Linux without a compiler. The unit tests need Node 24 (its JSPI runs the `child_process` and Worker tests);
bundling with the package needs only 22.13. CI runs the typecheck, the tests and the four guards on all three systems,
and `npm run smoke:pack`: it serves the packed tarball to npm as a registry would, installs it into a
scratch project, bundles the example, and checks that the package holds no `npm-shrinkwrap.json` and that
none of its `devDependencies` is installed beneath it. `node scripts/pack-smoke.mjs --git` runs the same
check on a `git+file://` install of this checkout. `package-lock.json` is this repository's lockfile, for
`npm ci`; npm never publishes it. [`orivon-e2e.yml`](.github/workflows/orivon-e2e.yml) installs the package of the
pull request into Orivon's `main` and runs the end-to-end specs Orivon selects for a new version of this package; its
`orivon-e2e` job is the status to require before a merge.
[`RELEASING.md`](RELEASING.md) says how a version reaches npm.

Some files are generated, and a test fails when one is stale. Rewrite it with its switch, then
review the diff; never edit it by hand:

| Switch | Rewrites |
|---|---|
| `ORIVON_WRITE_PLUGIN_JS=1` | `src/shim/bundler/index.js` and `index.d.ts`, from `esbuild-plugin.ts` |
| `ORIVON_WRITE_ALIAS_TABLE=1` | `src/shim/bundler/alias-table.generated.json`, from `module-map.ts` |
| `ORIVON_WRITE_SHIM_REFUSALS=1` | each `generated/` folder's refusal stand-ins |
| `ORIVON_WRITE_NODE_BUILTIN_EXPORTS=1` | `src/shim/node-builtin-exports.generated.json` |
| `ORIVON_WRITE_WORKER_RUNTIME=1` | `src/shim/worker/runtime.generated.json` |

Each folder under `src/` has a `README.md`: what is in it, what it may depend on, what it must
never import.

## Licence

MIT, see [`LICENSE`](LICENSE). The plugin adds the MIT notice to every bundle that holds the shim's code, as an esbuild
legal comment: keep esbuild's default `legalComments`, or `external` and ship the `.LEGAL.txt` it writes
([the details](src/shim/bundler/README.md)).
