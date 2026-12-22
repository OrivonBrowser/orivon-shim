// A module that imports a shared memory is a WASIX program: it is run by the kernel (../wasix/), which needs the
// module's own bytes beside what was compiled from them.

import type { SpawnProgram } from '../worker/protocol.js'
import { readModuleInfo } from '../wasix/module-info.js'

export function threadedProgram (url: string, module: WebAssembly.Module, bytes: Uint8Array): SpawnProgram | undefined {
  let info
  try {
    info = readModuleInfo(bytes)
  } catch {
    // What this reader cannot follow is left to the preview1 host, as before.
    return undefined
  }
  const shared = info.imports.some((entry) => entry.kind === 'memory' && entry.limits.shared)
  return shared ? { kind: 'threaded', module, bytes, path: new URL(url).pathname } : undefined
}
