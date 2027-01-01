# Changelog

What changes for a developer using this package, newest first.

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
