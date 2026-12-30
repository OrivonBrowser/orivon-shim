// `spawnSync` on a page's main thread: the request is run by the synchronous helper (../fs/sync-agent.ts) and the page
// spins for the answer. What Node sends to the parent's own streams (`stdio: 'inherit'`, the stderr of `execSync`) comes
// back with the result and is written here, so the helper runs every child with its output captured.

import { Buffer } from 'buffer'
import { pageRunner, startSyncAgent } from '../fs/sync-agent.js'
import { trySyncFs } from '../fs/sync-orivon.js'
import { servedAddresses } from '../polyfills/page-file-url.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { letGoKeptLocks } from './host-locks.js'
import { decodeReply } from '../worker/sync-channel.js'
import type { SpawnSyncRequest, SpawnSyncWireResult } from './spawn-sync.js'

interface PageProcess { cwd?: () => string, stdout?: { write (chunk: Uint8Array): void }, stderr?: { write (chunk: Uint8Array): void } }

function pageProcess (): PageProcess {
  return (globalThis as { process?: PageProcess }).process ?? {}
}

/** A child's folder: the one asked for, against the page's own, which the helper does not share. */
function folderOf (cwd: string | undefined): string {
  const current = pageProcess().cwd?.()
  const base = current !== undefined && (current === VIRTUAL_ROOT || current.startsWith(`${VIRTUAL_ROOT}/`)) ? current : VIRTUAL_ROOT
  if (cwd === undefined) return base
  return cwd.startsWith('/') ? cwd : `${base}/${cwd}`
}

/** The page's way of running a synchronous child, or `undefined` where no helper can be asked. */
export function spawnSyncOnPage (): ((request: SpawnSyncRequest) => SpawnSyncWireResult) | undefined {
  const run = pageRunner()
  if (run === undefined) {
    // Forked now, so that a later call finds it: it answers only after a turn of the page.
    startSyncAgent()
    return undefined
  }
  return (request) => {
    letGoKeptLocks()
    const mode = request.stdio ?? 'pipe'
    const answer = run(trySyncFs()!, { ...request, cwd: folderOf(request.cwd), served: servedAddresses(), stdio: 'pipe', forwardStderr: false }, request.timeout)
    if (answer === 'timeout') {
      const command = request.command
      return {
        pid: undefined,
        stdout: mode === 'pipe' ? Buffer.alloc(0) : null,
        stderr: mode === 'pipe' ? Buffer.alloc(0) : null,
        status: null,
        signal: typeof request.killSignal === 'string' ? request.killSignal : 'SIGTERM',
        error: { name: 'Error', message: `spawnSync ${command} ETIMEDOUT`, code: 'ETIMEDOUT', errno: -110, syscall: `spawnSync ${command}`, path: command, spawnargs: [...request.args] }
      }
    }
    const result = decodeReply(answer) as SpawnSyncWireResult
    const own = pageProcess()
    if (mode === 'inherit' && result.stdout !== null && result.stdout.length > 0) own.stdout?.write(result.stdout)
    if ((mode === 'inherit' || request.forwardStderr === true) && result.stderr !== null && result.stderr.length > 0) own.stderr?.write(result.stderr)
    return mode === 'pipe' ? result : { ...result, stdout: null, stderr: null }
  }
}
