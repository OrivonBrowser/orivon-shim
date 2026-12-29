// Starts a child Worker from a prebuilt runtime: runtime.ts, bundled into runtime.generated.json, or for a WASIX
// program the much smaller runtime-wasix.ts, bundled into runtime-wasix.generated.json, with the window part before it
// (runtime-wasix-window.generated.json) where the start needs that (window-part.ts). A blob: URL needs no bundler support for workers
// and passes the served CSP's `worker-src 'self' blob:`. Each script is held packed (raw deflate, base64) and unpacked
// once for the realm, at the first start of a child, into the blob itself: no copy of its text stays in memory.

import runtime from './runtime.generated.json'
// The licence notices of the code inside the packed scripts, which a reader of a bundle must still find.
import './runtime-notices.generated.js'
import { createChildWorker as createWasixWorker, loadChildRuntime as loadWasixRuntime } from './launch-wasix.js'
import { endsWhenOver } from './end-later.js'
import { loaded, type Script, urlOf } from './packed-script.js'

const full: Script = { packed: () => [runtime.packed] }

/**
 * Settles once a child can start with no unpacking on this thread; `undefined` where it can now. Where the platform's
 * own unpacking fails, the start that follows unpacks here instead.
 */
export function loadChildRuntime (wasix = false, window = false): Promise<void> | undefined {
  return wasix ? loadWasixRuntime(true, window) : loaded(full)
}

/** The runtime's address, for a realm that starts a child Worker of this one's (thread-maker.ts). */
export function childWorkerUrl (): string {
  return urlOf(full)
}

/** `wasix`: the Worker takes nothing but a WASIX program's spawn. `window`: it needs the window part. */
export function createChildWorker (name: string, wasix = false, window = false): Worker {
  return wasix ? createWasixWorker(name, true, window) : endsWhenOver(new Worker(urlOf(full), { type: 'module', name }))
}

/** What says why a Worker did not load, where the browser does not: nothing here, the script is in the bundle. */
export function childRuntimeMissing (): string | undefined {
  return undefined
}
