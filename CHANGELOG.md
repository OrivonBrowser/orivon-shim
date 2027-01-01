# Changelog

What changes for a developer using this package, newest first.

## 0.17.1 - 2027-01-01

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
