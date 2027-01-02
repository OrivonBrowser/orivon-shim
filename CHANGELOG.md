# Changelog

What changes for a developer using this package, newest first.

## 0.18.0 - 2027-01-02

### Added

- A connected UDP socket is told that nobody listens where it sends, in a browser whose `orivon.net` UDP socket can be
  connected. A `dgram` socket emits `error` with `recvmsg ECONNREFUSED`, and a WebAssembly program's next call on the
  socket answers `ECONNREFUSED`, both as on Linux. On Windows, through a proxy or a tunnel, and in another browser,
  nothing is told, as before.

### Changed

- In such a browser, a connected `dgram` socket that sends to a closed port now gets an `error`. As in Node, an `error`
  with no listener ends a program: listen for it. What the socket sends after `connect` or `disconnect` is written once
  the browser has answered.

## 0.17.5 - 2027-01-02

### Added

- An `<iframe>` of another site in an Electron app's tab, which the page's policy blocks, is shown in a `<webview>` where
  `web.embed` covers its origin.
- The package holds `scripts/wasix-runnable.mjs`: whoever publishes a WebAssembly program prepares it with the shim that is
  installed, `node node_modules/orivon-shim/scripts/wasix-runnable.mjs <program.wasm>`.

### Fixed

- A WebSocket an Electron app's page opens to a server in the app's main process says `Origin: file://` there, as on a
  desktop, or the scheme and host its window was loaded with. It said the site's origin, and a server that lets in its own
  page alone refused it with 403.
- A project whose `tsconfig.json` sends every name somewhere (`"paths": { "*": ["./*"] }`) builds as fast as any other.

## 0.17.4 - 2027-01-02

### Fixed

- `app.getVersion()` answers the version in the app's own `package.json`, as Electron does, and the site's version only
  where that file says none or `0.0.0`. It answered the site's version, and an app whose updater holds it to semver
  (`electron-updater`) stopped at its start on a site of four numbers, `2.105.0.1`.
- `require('electron')` in an app's main process has no `ipcRenderer`, `contextBridge`, `webFrame` or `webUtils`, as in Electron. A
  package that tells by `ipcRenderer` that it runs in a page (`electron-store` up to 8.2) took main for one, and stopped it at
  `sendSync`.
- A `<webview>` the browser shows itself no longer reports `Cannot redefine property: src` in the page as it starts.
- With `dirname: 'main-folder'`, packages whose files have one name stay apart in a build whose program reads
  `require.cache`: each `index.js` was kept under one path, and a `require` was answered with another package's exports.
  `require.resolve()` of a bundled file answers its place in the app there.
- A large app builds much sooner with the esbuild plugin: it asked esbuild where about every import of the bundle went,
  and esbuild reads the folders and every `tsconfig.json` anew for each question. It asks once for each package now, and
  not at all where the package's manifest and files show there is nothing to change. The bundle is the same. A plugin
  that stands after it in `plugins` keeps every question.

## 0.17.3 - 2027-01-02

### Added

- Packages compiled with napi-rs run in a page, where the developer installs the package's `-wasm32-wasi` half beside it
  (or the package's `browser` field names it): `@node-rs/argon2`, `bcrypt`, `crc32`, `xxhash` and `jieba`, `snappy`,
  `@napi-rs/image`, `lzma` and `pinyin`, `oxc-parser` and more. A call failed with "e.once is not a function": their loader
  took the page for Node. The plugins for esbuild, Vite and webpack do it.

## 0.17.2 - 2027-01-02

### Changed

- A WASIX program's memory grows in few large steps: the engine's is grown ahead of what the program has, by an eighth,
  1 MB at the least and 32 MB at the most. On Windows and macOS an engine gives the whole memory its rights again at each
  growth, so a program that takes its memory in small pieces was slow there: 512 MB took 18.9 seconds on a Windows laptop
  and take 0.2. A program rewritten ahead by an earlier version gets this where it is run from a file; one that a page
  starts with `inPage` grows as it did until it is published again with this version's `wasix-runnable.mjs`, which takes a
  rewritten program too. A load or a call's pointer just past the program's own memory may read zeros where it ended the
  program or answered `EFAULT`.
- The script the kernel of each WASIX program starts from is 15 kB shorter.

### Fixed

- On Windows, `chmod`, `utimes` and a site's first hard link no longer fail because another tab or Worker of the site has
  one of the shim's own files open at that moment: they are asked for again, for a second at most.
- On Windows, two runs of `wasix-run` at once on one folder no longer end at their start with `EPERM` or `EBUSY`.
- `/etc/machine-id` is not written over with a new id where it cannot be read for a moment: it is asked for again for a
  second, and after that the program has an id of its own for as long as it runs.
- A program rewritten ahead that first shares memory (`MAP_SHARED`, `shm_open`) as it runs keeps its data: four bytes of it
  could be written over as its memory grew.

## 0.17.1 - 2027-01-01

### Changed

- `support.json`, for a tool that reads it: a member that loses something has the level `partial`, where it had
  `different`, and two new fields: `limit` says what you do not get, and `fix` whether that can be lifted (`can`, `core`,
  `browser`, `rule` or `unknown`). A member marked `different` loses nothing. The WebAssembly table has both fields too.
- A build's report names the members of Electron that only Windows or macOS has as limits.

### Added

- An audio worklet made from text, `addModule(URL.createObjectURL(new Blob([code])))`, as Tone.js,
  standardized-audio-context and RNNoise load theirs. The site carries `orivon-shim/worklet/page` and
  `orivon-shim/worklet/run`; the README says where they go. One that imports another module, or waits at its top level,
  does not load. A `<script>` and an `import()` of a `blob:` address stay refused.

### Fixed

- A file opened to be emptied and appended to at once (`O_APPEND | O_TRUNC`) is, as `localdrive` writes every file.
- A page's `fs` and the programs of its site give a file the same number (`ino`). A Corestore that one of them made was
  refused by the other ("Invalid device file, was modified").

## 0.17.0 - 2027-01-01

### Changed

- A view's empty page at another https origin (`loadURL` of a `data:` address with a `baseURLForDataURL`) is a context
  of `orivon.web` where the Web3site holds `web.contexts` for that origin, so it stands at that origin. Without the
  grant it stays a frame with an origin of its own. In a context, `executeJavaScript` runs one call after another, so a
  script that waits for what a later call does waits until the 60 second limit; the view's session (cookies, user agent,
  `webRequest`) does not reach it, and a context that ends by itself fires `render-process-gone`.
- A later `loadURL` of a view keeps its options, so `baseURLForDataURL` applies to every load.

### Fixed

- A package that assigns `console` in the main process (`console = {}` where it finds none, as Emscripten's output
  does) builds and runs: main's `console` is a name that can be assigned, as in Node.
- `webContents.browserWindowOptions` holds the options a window was made with, as Electron kept them up to 11: an app of
  that age (WebTorrent Desktop) tells its windows apart by them.
