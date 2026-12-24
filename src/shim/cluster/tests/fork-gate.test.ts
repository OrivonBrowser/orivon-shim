// The gate: `child_process.fork(process.argv[1])` can start the app's own entry file in a Worker, and that file, run again
// there, takes the worker branch. One entry file, the usual `if (cluster.isPrimary) { fork } else { ... }`, serves both.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrivonShimError } from '../../errors.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { createPrimary } from '../primary.js'
import { installPage, primaryProcess, until, workerModule } from './support/realm.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

let page: ReturnType<typeof installPage>
beforeEach(() => { page = installPage() })
afterEach(() => { page.dispose() })

describe.skipIf(!hasJspi)('cluster.fork() with the default exec', () => {
  it('starts process.argv[1] in a Worker, where the same file takes the worker branch', async () => {
    const seen: string[] = []
    // The one entry file: the primary forks, a worker finds itself a worker.
    const entry = (cluster: { isPrimary: boolean, worker?: { id: number } | null }, argv: readonly string[]): void => {
      if (cluster.isPrimary) seen.push('primary')
      else seen.push(`worker ${String(cluster.worker?.id)} of ${argv[1]}`)
    }
    workerModule('/server.js', ({ cluster, scope }) => {
      const mine = cluster.createCluster(scope.process as never)
      ;(mine as unknown as { _setupWorker (): void })._setupWorker()
      entry(mine as never, scope.process?.argv ?? [])
      seen.push(`NODE_UNIQUE_ID after set-up: ${String(scope.process?.env.NODE_UNIQUE_ID)}`)
    })
    const primary = createPrimary(primaryProcess(['node', '/server.js']))
    entry(primary, ['node', '/server.js'])
    const worker = primary.fork()
    await until(() => seen.length === 3)
    expect(seen).toEqual(['primary', 'worker 1 of /server.js', 'NODE_UNIQUE_ID after set-up: undefined'])
    await until(() => worker.state === 'online')
    expect(Object.keys(primary.workers)).toEqual(['1'])
    worker.kill()
  })

  it('refuses by name when the page has no process.argv[1], and says to name the worker', () => {
    const primary = createPrimary(primaryProcess(['node']))
    let thrown: unknown
    try { primary.fork() } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(OrivonShimError)
    expect(thrown).toMatchObject({ api: 'cluster.fork' })
    expect(String((thrown as Error).message)).toContain("setupPrimary({ exec: '/worker.js' })")
  })

  it('starts the module setupPrimary({ exec }) names, with the args and env it is given', async () => {
    let started: { argv: string[], extra: string | undefined, id: string | undefined } | undefined
    workerModule('/worker.js', ({ scope }) => {
      started = { argv: [...(scope.process?.argv ?? [])], extra: scope.process?.env.EXTRA, id: scope.process?.env.NODE_UNIQUE_ID }
    })
    const primary = createPrimary(primaryProcess(['node']))
    primary.setupPrimary({ exec: '/worker.js', args: ['--flag'] })
    const worker = primary.fork({ EXTRA: 'yes' })
    await until(() => started !== undefined)
    expect(started).toEqual({ argv: [process.execPath, '/worker.js', '--flag'], extra: 'yes', id: '1' })
    worker.kill()
  })
})
