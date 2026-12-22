// Starts a child Worker from a prebuilt runtime: runtime.ts, bundled into runtime.generated.json, or for a WASIX
// program the much smaller runtime-wasix.ts, bundled into runtime-wasix.generated.json. A blob: URL needs no bundler support for workers
// and passes the served CSP's `worker-src 'self' blob:`.

import runtime from './runtime.generated.json'
import wasixRuntime from './runtime-wasix.generated.json'

let runtimeUrl: string | undefined
let wasixRuntimeUrl: string | undefined

const urlOf = (source: string): string => URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))

/** `wasix`: the Worker takes nothing but a WASIX program's spawn. */
export function createChildWorker (name: string, wasix = false): Worker {
  const url = wasix ? (wasixRuntimeUrl ??= urlOf(wasixRuntime.source)) : (runtimeUrl ??= urlOf(runtime.source))
  return new Worker(url, { type: 'module', name })
}
