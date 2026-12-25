// The `apart` option (esbuild-plugin.ts, README.md): files of the app that run apart from the page. Like the plugin,
// this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, realpathSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const realPath = (file: string): string => {
  try { return realpathSync(file) } catch { return file }
}

/**
 * Whether a file is one `apart` names, by real path. A relative path is taken from the build's working folder, and one
 * that is no file is an error that says so.
 */
export function apartFiles (apart: readonly string[] | undefined, workingDir: string): (file: string) => boolean {
  const files = new Set((apart ?? []).map((given) => {
    const path = resolve(workingDir, given)
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`apart: no file ${given}`)
    return realpathSync(path)
  }))
  return files.size === 0 ? () => false : (file) => files.has(realPath(file))
}
