// The Worker runtime's own launcher, standing where ./launch.ts stands in the runtime's bundle (the runtime build,
// tests/runtime-bundle.test.ts, resolves `launch.js` to this file). launch.ts holds the runtime's text, which the
// runtime cannot hold a copy of; a thread started from inside a thread (the `worker_threads` and `child_process`
// modules a run-time `require` returns there) starts from the URL this runtime was started from.

import { endsWhenOver } from './end-later.js'

export function childWorkerUrl (): string {
  return self.location.href
}

export function createChildWorker (name: string): Worker {
  return endsWhenOver(new Worker(childWorkerUrl(), { type: 'module', name }))
}

/** The script is already loaded: nothing to wait for. */
export function loadChildRuntime (): undefined {
  return undefined
}

export function childRuntimeMissing (): undefined {
  return undefined
}
