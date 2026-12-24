// This package's TypeScript as compiled ahead, into `dist/plugin/` (scripts/build-dist.ts). Sending each file to
// esbuild's service and back is most of what a page's build costs under `esbuild-wasm`. A file is taken only where the
// source it was compiled from is byte for byte the one here, so a checkout with no `dist/`, or a changed file, is
// compiled as the build runs. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/** The folder of `dist/` that holds them, and the table in it: a file's path below `src/`, to the hash of its source. */
export const COMPILED_FOLDER = 'plugin'
export const COMPILED_TABLE = 'sources.json'
/** Not `.js`: no bundler or test that reads dist/'s modules takes one for a module of the package. */
export const COMPILED_SUFFIX = '.compiled'

export const sourceHash = (source: string): string => createHash('sha256').update(source).digest('base64')

/** Answers the compiled text of the file at `path`, whose text is `source`, where `dist` holds it. */
export function compiledAhead (sources: string, dist: string): (path: string, source: string) => string | undefined {
  let table: Readonly<Record<string, string>> | undefined
  const read = (path: string): string | undefined => {
    try { return readFileSync(path, 'utf8') } catch { return undefined }
  }
  return (path, source) => {
    table ??= JSON.parse(read(join(dist, COMPILED_FOLDER, COMPILED_TABLE)) ?? '{}') as Record<string, string>
    const name = relative(sources, path).split(sep).join('/')
    if (!Object.hasOwn(table, name) || table[name] !== sourceHash(source)) return undefined
    return read(join(dist, COMPILED_FOLDER, `${name}${COMPILED_SUFFIX}`))
  }
}
