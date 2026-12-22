// What the runner imports at run time (a test file, a reporter or a setup module named in a flag), through the shim's
// module loader, which is loaded only when something is to be imported.

import { isAbsolute } from 'path/posix'
import { pathToFileURL } from '../polyfills/url.js'

/** `import()` of `specifier` as a module in the directory `cwd` would import it: a path, a `file:` URL or a package's name. */
export async function importFrom (specifier: string, cwd: string): Promise<unknown> {
  const { importModuleFrom } = await import('../polyfills/module-import.js')
  const base = pathToFileURL(cwd.endsWith('/') ? cwd : `${cwd}/`).href
  return await importModuleFrom(isAbsolute(specifier) ? pathToFileURL(specifier).href : specifier, base)
}
