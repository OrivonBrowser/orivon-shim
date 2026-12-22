// What the page's synchronous helper loads for `spawnSync`, `execSync` and `execFileSync` (fs/sync-agent-worker.js):
// the same `spawn` every other child goes through, run in the helper's own thread while the page spins. The plugin
// writes it beside a bundle that names one of the three (bundler/sync-agent.ts), so it is the site's version of the
// shim, not the browser's.

import { addServedAddresses } from '../polyfills/page-file-url.js'
import { encodeReply } from '../worker/sync-channel.js'
import { spawn } from './spawn.js'
import { runSpawnSync, type SpawnSyncRequest } from './spawn-sync.js'

/** The child's whole result, as `decodeReply` reads it on the page. */
export async function run (request: SpawnSyncRequest): Promise<Uint8Array> {
  addServedAddresses(request.served ?? [])
  return encodeReply(await runSpawnSync(spawn, request))
}
