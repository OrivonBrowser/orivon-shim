// A module that imports a shared memory, the WASIX calls or the older `wasi_unstable` is a WASIX program: it is run by the
// kernel (../wasix/), which takes the module's own bytes (and what was compiled from them). A program built before threads has a
// memory of its own and still imports one of the other two, which the preview1 host does not answer.

import type { SpawnProgram } from '../worker/protocol.js'
import { type ModuleInfo, readModuleInfo } from '../wasix/module-info.js'

const KERNEL_ONLY: ReadonlySet<string> = new Set(['wasix_32v1', 'wasix_64v1', 'orivon_32v1', 'wasi_unstable'])

/** What a WASIX program says of itself; undefined for any other module. */
export function wasixInfo (bytes: Uint8Array): ModuleInfo | undefined {
  let info
  try {
    info = readModuleInfo(bytes)
  } catch {
    // What this reader cannot follow is left to the preview1 host, which says why it cannot run it.
    return undefined
  }
  const wasix = info.imports.some((entry) => (entry.kind === 'memory' && entry.limits.shared) || KERNEL_ONLY.has(entry.module))
  return wasix ? info : undefined
}

export function threadedProgram (url: string, bytes: Uint8Array): Extract<SpawnProgram, { kind: 'threaded' }> | undefined {
  return wasixInfo(bytes) === undefined ? undefined : { kind: 'threaded', bytes, path: new URL(url).pathname }
}
