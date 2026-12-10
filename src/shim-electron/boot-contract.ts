// What a build tells the boot script: the one argument of `globalThis.__orivonElectronBoot`. Types only. A build
// tool writes this object as JSON on the line after the boot script, so both sides are held to this declaration.

/** One bundle the boot loads: `iife` as a classic script, `esm` (a bundle with top-level await) through `import()`, which the boot awaits. */
export interface BundleRef {
  /** Relative to the site root, as every URL here. */
  url: string
  format: 'iife' | 'esm'
}

export interface BootConfig {
  schema: 1
  /** The one shared runtime, a classic script. */
  runtime: string
  /** The main process's bundle. A page with no main has no boot. */
  main: BundleRef
  preload: BundleRef | null
  /** The first is the tab. `require`: the page's scripts call `require`, so the boot installs `window.require`. */
  pages: { path: string, hidden: boolean, require: boolean }[]
  /** Source path as `orivon.json` lists it, to its bundle. */
  processes: Record<string, BundleRef>
  /** `true` while the developer's `start` serves the page: a main that opens no window is then shown in the page, not only warned of in the console. */
  dev: boolean
  files: { index: string, stamp: string } | null
  /**
   * The Electron identity, set before the runtime script: `process.versions.electron` and `.chrome`, `process.type`
   * (`'renderer'`; main's own `process` answers `'browser'`) and one `Electron/<electron>` token in
   * `navigator.userAgent` as the page reads it; the `User-Agent` header a server receives is the browser's own.
   * `chrome` `''`: the Chromium the tab runs, as its user agent names it. `identify: false`: none of them is set.
   */
  identity: { electron: string, chrome: string, identify: boolean }
  /** `/orivon/app/.orivon/install/app`. */
  appPath: string
  mainDirname: string
}

/**
 * The tag of the identity script (`@orivon/shim/electron/identity`), which a build places in place of the boot in a
 * page that imports `electron` and has no main, unless the app turns the identity off. It sets what
 * `BootConfig.identity` describes, with `identify` on, from these attributes of its own tag. The tag is the first
 * script of the page, ahead of every script of the page's own; a classic script by its `src`, with no `type`,
 * `async` or `defer`, and no inline script beside it:
 *
 *   <script src="/orivon-electron/identity.<hash>.js" data-orivon-electron="44.9.3" data-orivon-chrome=""></script>
 *
 * An attribute left out or empty takes the default: for `electron`, the Electron this package follows
 * (`generated/electron-exports.json`); for `chrome`, the Chromium the tab runs. The script also defines
 * `globalThis.__orivonElectronIdentity({ electron, chrome })`, which sets the identity again with other versions.
 */
export interface IdentityScriptAttributes {
  /** `process.versions.electron`, and the version of the user agent's `Electron/` token. */
  'data-orivon-electron'?: string
  /** `process.versions.chrome`. */
  'data-orivon-chrome'?: string
}
