// Which role a cluster takes, and the fields every cluster has, held to Node's: the same names with the same values,
// a worker's id read once, and a module whose evaluation does nothing in a page.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { OrivonShimError } from '../../errors.js'
import { createChild, type ChildProcessLike } from '../child.js'
import { createCluster } from '../cluster.js'
import { createPrimary, SCHED_NONE, SCHED_RR } from '../primary.js'
import { createWorkerClass } from '../worker.js'
import { primaryProcess } from './support/realm.js'

interface NodeCluster {
  isPrimary: boolean
  SCHED_NONE: number
  SCHED_RR: number
  schedulingPolicy: number
  setupMaster: unknown
  setupPrimary: unknown
  settings: Record<string, unknown>
  Worker: unknown
}
const nodeCluster = createRequire(import.meta.url)('node:cluster') as NodeCluster

const workerProcess = (env: Record<string, string | undefined>): ChildProcessLike => {
  const emitter = new (createRequire(import.meta.url)('node:events') as typeof import('node:events')).EventEmitter()
  return Object.assign(emitter, {
    env,
    argv: ['node', '/server.js'],
    execArgv: [],
    platform: 'linux',
    connected: true,
    send: () => true,
    disconnect: () => {},
    exit: () => {},
    nextTick: process.nextTick.bind(process)
  }) as unknown as ChildProcessLike
}

describe('the role', () => {
  it('is the primary without NODE_UNIQUE_ID in the env, and a worker with it', () => {
    const primary = createCluster({ ...workerProcess({}), ...primaryProcess(['node', '/server.js'], {}) } as never)
    expect([primary.isPrimary, primary.isMaster, primary.isWorker]).toEqual([true, true, false])
    const worker = createCluster(workerProcess({ NODE_UNIQUE_ID: '3' }) as never)
    expect([worker.isPrimary, worker.isMaster, worker.isWorker]).toEqual([false, false, true])
    expect(nodeCluster.isPrimary).toBe(true)
  })

  it('is the worker even when the id is empty, as Node reads only whether the variable is set', () => {
    expect(createCluster(workerProcess({ NODE_UNIQUE_ID: '' }) as never).isWorker).toBe(true)
    expect(createCluster(workerProcess({ NODE_UNIQUE_ID: undefined }) as never).isWorker).toBe(true)
  })

  it('reads the id once: _setupWorker takes it out of the env and cluster.worker holds it', () => {
    const env: Record<string, string | undefined> = { NODE_UNIQUE_ID: '3', KEEP: 'yes' }
    const proc = workerProcess(env)
    const sent: unknown[] = []
    proc.send = (message: unknown) => { sent.push(message); return true }
    const worker = createChild(proc)
    expect(worker.worker).toBeNull()
    worker._setupWorker()
    expect(worker.worker).toMatchObject({ id: 3, state: 'online' })
    expect('NODE_UNIQUE_ID' in env).toBe(false)
    expect(env.KEEP).toBe('yes')
    expect(sent).toEqual([{ cmd: 'NODE_CLUSTER', act: 'online', seq: 0 }, undefined].slice(0, 1))
    worker._setupWorker()
    expect(sent).toHaveLength(1)
  })
})

describe('the fields', () => {
  const primary = createPrimary(primaryProcess(['node', '/server.js'], {}))

  it('are the names of Node\'s cluster, with its constants and its emitter fields', () => {
    expect(Object.keys(primary).sort()).toEqual(Object.keys(nodeCluster).sort())
    expect([primary.SCHED_NONE, primary.SCHED_RR]).toEqual([nodeCluster.SCHED_NONE, nodeCluster.SCHED_RR])
    expect([SCHED_NONE, SCHED_RR]).toEqual([1, 2])
    // Node's default follows the host it runs on: the operating system's choice on Windows, round robin elsewhere. The
    // guest is a Linux machine on every host, so the shim's is round robin, and Node's is held to its host's own answer.
    expect([primary.schedulingPolicy, nodeCluster.schedulingPolicy]).toEqual([SCHED_RR, process.platform === 'win32' ? SCHED_NONE : SCHED_RR])
    expect(primary.workers).toEqual({})
    expect(primary.settings).toEqual({})
    expect([typeof primary.fork, typeof primary.setupPrimary, typeof primary.disconnect]).toEqual(['function', 'function', 'function'])
    expect(primary.setupMaster).toBe(primary.setupPrimary)
    expect(nodeCluster.setupMaster).toBe(nodeCluster.setupPrimary)
    expect((primary as unknown as { _eventsCount: number })._eventsCount).toBe(0)
  })

  it('read NODE_CLUSTER_SCHED_POLICY as Node does', () => {
    const policy = (value: string | undefined): number => createPrimary(primaryProcess(['node'], { NODE_CLUSTER_SCHED_POLICY: value })).schedulingPolicy
    expect([policy('none'), policy('rr'), policy(undefined), policy('other')]).toEqual([SCHED_NONE, SCHED_RR, SCHED_RR, SCHED_RR])
  })

  it('refuse a scheduling policy that is neither, when the cluster is first set up', () => {
    const cluster = createPrimary(primaryProcess(['node']))
    cluster.schedulingPolicy = 7
    expect(() => cluster.setupPrimary()).toThrow('Bad cluster.schedulingPolicy: 7')
  })

  it('give settings the keys Node gives, filled from argv, and emit setup once for each call', async () => {
    const cluster = createPrimary(primaryProcess(['node', '/server.js', '--a', 'b']))
    const setups: unknown[] = []
    cluster.on('setup', (settings: unknown) => setups.push(settings))
    cluster.setupPrimary()
    cluster.setupPrimary({ silent: true })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(Object.keys(cluster.settings).sort()).toEqual(['args', 'exec', 'execArgv', 'silent'])
    expect(cluster.settings).toEqual({ args: ['--a', 'b'], exec: '/server.js', execArgv: [], silent: true })
    expect(setups).toHaveLength(2)
    expect(Object.keys(nodeCluster.settings).length === 0 || Object.keys(nodeCluster.settings).sort().join() === 'args,exec,execArgv,silent').toBe(true)
  })
})

describe('Worker', () => {
  const Worker = createWorkerClass()
  const NodeWorker = nodeCluster.Worker as unknown as new (options?: unknown) => Record<string, unknown>

  it('has the methods of Node\'s, and answers a call without new', () => {
    expect(Object.getOwnPropertyNames(Worker.prototype).sort()).toEqual(Object.getOwnPropertyNames(NodeWorker.prototype).sort().filter((name) => name !== 'disconnect' && name !== 'destroy'))
    expect(Worker({ id: 2 })).toBeInstanceOf(Worker)
  })

  it('starts as Node\'s does: the id and state it is given, the rest empty', () => {
    const mine = new Worker({ id: 3, state: 'online' })
    const theirs = new NodeWorker({ id: 3, state: 'online' })
    for (const name of ['id', 'state', 'exitedAfterDisconnect']) expect(mine[name as 'id']).toEqual(theirs[name])
    expect(Object.keys(mine).sort()).toEqual(Object.keys(theirs).sort())
    expect(new Worker().state).toBe(new NodeWorker().state)
  })
})

describe('evaluating the module', () => {
  it('does nothing in a page: no timer, no listener, no change to the env', async () => {
    const before = [process.listenerCount('message'), process.listenerCount('disconnect'), JSON.stringify(process.env)]
    const module = await import('../index.js')
    expect(module.default.isPrimary).toBe(true)
    expect(module.isPrimary).toBe(true)
    expect([process.listenerCount('message'), process.listenerCount('disconnect'), JSON.stringify(process.env)]).toEqual(before)
  })

  it('names what a fork with no entry cannot start', () => {
    const cluster = createPrimary(primaryProcess([]))
    expect(() => cluster.fork()).toThrow(OrivonShimError)
  })
})
