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
  identity: { electron: string, chrome: string, identify: boolean }
  /** `/orivon/app/.orivon/install/app`. */
  appPath: string
  mainDirname: string
}
