// Finding a program by the path a program gave: here, a file the site serves at an absolute path.

import { readModuleInfo } from '../../module-info.js'
import { E, fail } from '../errno.js'
import type { Kernel, Program } from '../types.js'

/** A module compiled and read once for its bytes. */
export async function programOf (kernel: Kernel, path: string, bytes: Uint8Array): Promise<Program> {
  let module: WebAssembly.Module
  try {
    module = await kernel.options.wasm.compile(bytes as Uint8Array<ArrayBuffer>)
  } catch {
    throw fail(E.NOEXEC)
  }
  return { path, module, info: readModuleInfo(bytes), bytes }
}

export async function findProgram (kernel: Kernel, name: string, options: { readonly cwd: string, readonly searchPath?: string | undefined, readonly args: readonly string[] }): Promise<{ readonly program: Program, readonly args: readonly string[] }> {
  if (!name.startsWith('/')) throw fail(E.NOENT)
  const bytes = await kernel.options.fetchFile(name)
  if (bytes === undefined) throw fail(E.NOENT)
  return { program: await programOf(kernel, name, bytes), args: options.args }
}
