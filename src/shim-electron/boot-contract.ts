// What a build tells the boot script: the one argument of `globalThis.__orivonElectronBoot`. Types only. A build
// tool writes this object as JSON on the line after the boot script, so both sides are held to this declaration.

export interface BootConfig {
  schema: 1
  /** URLs relative to the site root. */
  runtime: string
  main: string
  preload: string | null
  /** The first is the tab. */
  pages: { path: string, hidden: boolean }[]
  /** Source path as `orivon.json` lists it, to the bundle's URL. */
  processes: Record<string, string>
  files: { index: string, stamp: string } | null
  identity: { electron: string, chrome: string, identify: boolean }
  /** `/orivon/app/.orivon/install/app`. */
  appPath: string
  mainDirname: string
}
