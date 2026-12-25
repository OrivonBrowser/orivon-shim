// What a cluster's primary and workers say to each other, held to Node's: the same scenario (support/two-workers.cjs)
// runs as a real cluster of two processes, and as the shim's primary and two workers in one process; the events each
// worker raised, and what the cluster raised, are the same lists.

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { createPrimary } from '../primary.js'
import { installPage, primaryProcess, until, workerModule } from './support/realm.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const scenarioPath = fileURLToPath(new URL('./support/two-workers.cjs', import.meta.url))
const scenario = createRequire(import.meta.url)(scenarioPath) as {
  primary (cluster: unknown, done: (record: EventRecord) => void): void
  worker (cluster: unknown, net: unknown, proc: unknown): void
}
interface EventRecord { global: string[], byWorker: Record<string, string[]> }

let page: ReturnType<typeof installPage>
beforeEach(() => { page = installPage() })
afterEach(() => { page.dispose() })

describe.skipIf(!hasJspi)('the events of a cluster of two workers', () => {
  it('are the events Node raises for the same scenario', async () => {
    const real = JSON.parse(execFileSync(process.execPath, [scenarioPath], { encoding: 'utf8', timeout: 60_000 })) as EventRecord
    workerModule('/server.js', ({ cluster, net, scope }) => {
      const mine = cluster.createCluster(scope.process as never)
      ;(mine as unknown as { _setupWorker (): void })._setupWorker()
      scenario.worker(mine, net, scope.process)
    })
    let shim: EventRecord | undefined
    scenario.primary(createPrimary(primaryProcess(['node', '/server.js'])), (record) => { shim = record })
    await until(() => shim !== undefined, 15_000)
    expect(shim).toEqual(real)
  })
})
