// ./launch.ts for a bundle built with the plugin's `workerRuntime: 'file'`: the scripts are files beside the
// bundle (the plugin writes them), and the bundle holds only where they are, so a page that starts no child loads
// neither. A Worker takes its script's address as it takes a blob:, and `worker-src 'self'` allows it.

import { endsWhenOver } from './end-later.js'
import { RUNTIME_FILE, WASIX_RUNTIME_FILE, WASIX_WINDOW_RUNTIME_FILE } from 'orivon-shim-worker-files'

/** Where this bundle's own script was loaded from: the plugin injects it. */
declare const __orivonBundleUrl: string

const addressOf = (file: string): string => new URL(file, __orivonBundleUrl).href

const missing = (address: string): string =>
  `the child's Worker could not be loaded from ${address}: serve ${address.slice(address.lastIndexOf('/') + 1)} there, as the build wrote it, and list it in the manifest's assets`

export function childWorkerUrl (): string {
  return addressOf(RUNTIME_FILE)
}

export function createChildWorker (name: string, wasix = false, window = false): Worker {
  const address = addressOf(!wasix ? RUNTIME_FILE : window ? WASIX_WINDOW_RUNTIME_FILE : WASIX_RUNTIME_FILE)
  const worker = endsWhenOver(new Worker(address, { type: 'module', name }))
  // A script that does not load is an `error` with no message. This listener comes before any handler of the child's,
  // and gives the event the reason they report.
  worker.addEventListener('error', (event) => {
    if (!(event as Partial<ErrorEvent>).message) Object.defineProperty(event, 'message', { value: missing(address), configurable: true, enumerable: true, writable: true })
  })
  return worker
}

/** Nothing is unpacked: the script is the browser's to load. */
export function loadChildRuntime (): undefined {
  return undefined
}

export function childRuntimeMissing (): string {
  return missing(childWorkerUrl())
}
