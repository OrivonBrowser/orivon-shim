// The modules of an extension's own contexts and content scripts, read from its folder and linked in the context
// (esm-link.ts), and `import()` in its classic scripts.

import { createLinker, type Linker } from '../esm-link.js'
import type { ExtensionEnv, Loaded } from './host.js'
import { extensionPath } from './pages.js'

/** The address of the file at `path` of `loaded`. */
export const urlOf = (loaded: Loaded, path: string): string =>
  `${loaded.extension.url}${path.slice(loaded.extension.path.length).replace(/^\//, '')}`

/** Links the modules of one context, `evaluate` being its indirect `eval`. */
export function extensionLinker (env: ExtensionEnv, loaded: Loaded, evaluate: (code: string) => unknown, refuse?: () => unknown): Linker | undefined {
  const toolkit = env.modules()
  if (toolkit === undefined) return undefined
  return createLinker(toolkit, {
    read: (url) => {
      const path = extensionPath(url, loaded)
      return path === undefined ? undefined : env.files.read(path)
    },
    evaluate,
    ...(refuse === undefined ? {} : { refuse }),
    outside: (url) => url.startsWith(loaded.extension.url)
      ? undefined
      : (evaluate('(function (address) { return import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ address) })') as (address: string) => Promise<Record<string, unknown>>)(url)
  })
}

/** `code` with each `import()` calling `name`, or as it is when it holds none. */
export function withImports (env: Pick<ExtensionEnv, 'modules'>, code: string, name: string): { code: string, imports: boolean } {
  let rewritten: string | undefined
  try { rewritten = env.modules()?.rewriteDynamicImports(code) } catch { rewritten = undefined }
  return rewritten === undefined ? { code, imports: false } : { code: rewritten.replaceAll('__ovImport', name), imports: true }
}
