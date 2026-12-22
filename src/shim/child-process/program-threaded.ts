// A module that imports a shared memory, the WASIX calls or the older `wasi_unstable` is a WASIX program: it is run by the
// kernel (../wasix/), which needs the module's own bytes beside what was compiled from them. A program built before
// threads has a memory of its own and still imports the other two, which the preview1 host does not answer.

import type { SpawnProgram } from '../worker/protocol.js'
import { readModuleInfo } from '../wasix/module-info.js'

const KERNEL_ONLY: ReadonlySet<string> = new Set(['wasix_32v1', 'wasix_64v1', 'wasi_unstable'])

export function threadedProgram (url: string, module: WebAssembly.Module, bytes: Uint8Array): SpawnProgram | undefined {
  let info
  try {
    info = readModuleInfo(bytes)
  } catch {
    // What this reader cannot follow is left to the preview1 host, as before.
    return undefined
  }
  const wasix = info.imports.some((entry) => (entry.kind === 'memory' && entry.limits.shared) || KERNEL_ONLY.has(entry.module))
  return wasix ? { kind: 'threaded', module, bytes, path: new URL(url).pathname } : undefined
}
