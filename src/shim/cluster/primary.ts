// The primary's cluster: Node's `internal/cluster/primary`, over `child_process.fork`. A worker is a forked module with
// NODE_UNIQUE_ID in its env, and what the workers ask of the primary travels the fork's IPC channel as `NODE_CLUSTER`
// messages. A port a worker listens on is shared by a relay (relay.ts) in place of a handle passed to the worker.

import { EventEmitter } from 'events'
import { fork as forkWorker } from '../child-process/fork.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { RelayHandle, type RelayWorker } from './relay.js'
import { createIntercom } from './utils.js'
import { createWorkerClass, type ClusterWorker, type WorkerClass, type WorkerProcess } from './worker.js'

export const SCHED_NONE = 1
export const SCHED_RR = 2

/** What the primary reads of its own process. */
export interface PrimaryProcess {
  readonly env: Record<string, string | undefined>
  readonly argv: readonly string[]
  readonly execArgv: readonly string[]
  readonly platform: string
  nextTick (callback: (...args: never[]) => void, ...args: unknown[]): void
}

type ForkFn = (modulePath: string, args: readonly string[], options: Record<string, unknown>) => WorkerProcess & { kill (signal?: string | number): boolean }

export type Settings = Record<string, unknown>

export interface PrimaryCluster extends EventEmitter {
  isWorker: boolean
  isMaster: boolean
  isPrimary: boolean
  Worker: WorkerClass
  workers: Record<string, ClusterWorker>
  settings: Settings
  SCHED_NONE: number
  SCHED_RR: number
  schedulingPolicy: number
  setupPrimary (options?: Settings): void
  setupMaster (options?: Settings): void
  fork (env?: Record<string, string>): ClusterWorker
  disconnect (callback?: () => void): void
}

export function createPrimary (proc: PrimaryProcess, forkProcess: ForkFn = forkWorker as unknown as ForkFn): PrimaryCluster {
  const cluster = new EventEmitter() as PrimaryCluster
  const intercom = createIntercom()
  const events = new EventEmitter()
  const Worker = createWorkerClass()
  const handles = new Map<string, RelayHandle>()
  let ids = 0
  let initialized = false

  cluster.isWorker = false
  cluster.isMaster = true
  cluster.isPrimary = true
  cluster.Worker = Worker
  cluster.workers = {}
  cluster.settings = {}
  cluster.SCHED_NONE = SCHED_NONE
  cluster.SCHED_RR = SCHED_RR

  // The policy is read from the env as Node reads it. Node's platform default for Windows is the operating system's
  // choice, which a relay has no counterpart of, so every platform defaults to round robin.
  let schedulingPolicy: number
  const named = proc.env.NODE_CLUSTER_SCHED_POLICY
  if (named === 'rr') schedulingPolicy = SCHED_RR
  else if (named === 'none') schedulingPolicy = SCHED_NONE
  else schedulingPolicy = SCHED_RR
  cluster.schedulingPolicy = schedulingPolicy

  const setupSettingsNT = (settings: Settings): void => { cluster.emit('setup', settings) }

  cluster.setupPrimary = function (options?: Settings): void {
    const settings: Settings = {
      args: proc.argv.slice(2),
      exec: proc.argv[1],
      execArgv: proc.execArgv,
      silent: false,
      ...cluster.settings,
      ...options
    }
    cluster.settings = settings
    if (initialized) { proc.nextTick(setupSettingsNT as (...args: never[]) => void, settings); return }
    initialized = true
    schedulingPolicy = cluster.schedulingPolicy
    if (schedulingPolicy !== SCHED_NONE && schedulingPolicy !== SCHED_RR) throw new Error(`Bad cluster.schedulingPolicy: ${String(schedulingPolicy)}`)
    proc.nextTick(setupSettingsNT as (...args: never[]) => void, settings)
  }
  cluster.setupMaster = cluster.setupPrimary

  function createWorkerProcess (id: number, env: Record<string, string> | undefined): ReturnType<ForkFn> {
    const settings = cluster.settings
    if (typeof settings.exec !== 'string' || settings.exec === '') {
      throw refuseShim('cluster.fork', 'not-applicable',
        'cluster.fork() starts the module in process.argv[1] as the worker, and this page has no process.argv[1]: ' +
        'name the worker module, as cluster.setupPrimary({ exec: \'/worker.js\' }) does')
    }
    const workerEnv = { ...proc.env, ...env, NODE_UNIQUE_ID: `${id}` }
    if (settings.inspectPort === null) throw codedError(RangeError, 'ERR_SOCKET_BAD_PORT', 'Port should be >= 0 and < 65536. Received null.')
    return forkProcess(settings.exec, settings.args as string[], {
      cwd: settings.cwd,
      env: workerEnv,
      serialization: settings.serialization,
      silent: settings.silent,
      execArgv: [...(settings.execArgv as string[])],
      stdio: settings.stdio,
      ...(settings.gid === undefined ? {} : { gid: settings.gid }),
      ...(settings.uid === undefined ? {} : { uid: settings.uid })
    })
  }

  const send = (worker: ClusterWorker, message: Record<string, unknown>, handle?: unknown, callback?: (message: Record<string, unknown>) => void): boolean =>
    intercom.sendHelper(worker.process, message, handle, callback)

  function removeWorker (worker: ClusterWorker): void {
    delete cluster.workers[worker.id]
    if (Object.keys(cluster.workers).length === 0) {
      if (handles.size !== 0) throw new Error('Resource leak detected.')
      events.emit('disconnect')
    }
  }

  function removeHandlesForWorker (worker: ClusterWorker): void {
    for (const [key, handle] of handles) {
      if (handle.remove(worker as unknown as RelayWorker)) handles.delete(key)
    }
  }

  cluster.fork = function (env?: Record<string, string>): ClusterWorker {
    cluster.setupPrimary()
    const id = ++ids
    const workerProcess = createWorkerProcess(id, env)
    const worker = new Worker({ id, process: workerProcess })

    worker.on('message', function (this: ClusterWorker, message: unknown, handle: unknown) {
      cluster.emit('message', this, message, handle)
    })

    workerProcess.once('exit', (exitCode: number | null, signalCode: string | null) => {
      // Removed from the list only if it has disconnected; otherwise it may still be wanted.
      if (!worker.isConnected()) {
        removeHandlesForWorker(worker)
        removeWorker(worker)
      }
      worker.exitedAfterDisconnect = !!worker.exitedAfterDisconnect
      worker.state = 'dead'
      worker.emit('exit', exitCode, signalCode)
      cluster.emit('exit', worker, exitCode, signalCode)
    })

    workerProcess.once('disconnect', () => {
      // Its handles go now: it is not connected to the primary any more.
      removeHandlesForWorker(worker)
      // Removed from the list only if its process has exited as well.
      if (worker.isDead()) removeWorker(worker)
      worker.exitedAfterDisconnect = !!worker.exitedAfterDisconnect
      worker.state = 'disconnected'
      worker.emit('disconnect')
      cluster.emit('disconnect', worker)
    })

    workerProcess.on('internalMessage', intercom.internal(worker, onmessage))
    proc.nextTick((() => { cluster.emit('fork', worker) }) as (...args: never[]) => void)
    cluster.workers[worker.id] = worker
    return worker
  }

  cluster.disconnect = function (callback?: () => void): void {
    const workers = Object.values(cluster.workers)
    if (workers.length === 0) {
      proc.nextTick((() => { events.emit('disconnect') }) as (...args: never[]) => void)
    } else {
      for (const worker of workers) if (worker.isConnected()) worker.disconnect()
    }
    if (typeof callback === 'function') events.once('disconnect', callback)
  }

  const methodMessageMapping: Record<string, (worker: ClusterWorker, message: Record<string, unknown>) => void> = {
    close,
    exitedAfterDisconnect,
    listening,
    online,
    queryServer
  }

  function onmessage (this: ClusterWorker, message: Record<string, unknown>): void {
    const fn = methodMessageMapping[message.act as string]
    if (typeof fn === 'function') fn(this, message)
  }

  function online (worker: ClusterWorker): void {
    worker.state = 'online'
    worker.emit('online')
    cluster.emit('online', worker)
  }

  function exitedAfterDisconnect (worker: ClusterWorker, message: Record<string, unknown>): void {
    worker.exitedAfterDisconnect = true
    send(worker, { ack: message.seq })
  }

  function queryServer (worker: ClusterWorker, message: Record<string, unknown>): void {
    // Stop processing if the worker is already disconnecting.
    if (worker.exitedAfterDisconnect) return
    const key = `${String(message.address)}:${String(message.port)}:${String(message.addressType)}:${String(message.fd)}:${String(message.index)}`
    let handle = handles.get(key)
    if (handle === undefined) {
      const address = typeof message.address === 'string' ? message.address : null
      handle = new RelayHandle(key, address, message, intercom, schedulingPolicy === SCHED_RR)
      handles.set(key, handle)
    }
    handle.data ||= message.data
    // Set custom server data
    handle.add(worker as unknown as RelayWorker, (errno, reply) => {
      const data = handles.get(key)?.data
      if (errno !== 0) handles.delete(key) // Gives other workers a chance to retry.
      send(worker, { errno, key, ack: message.seq, data, ...reply })
    })
  }

  function listening (worker: ClusterWorker, message: Record<string, unknown>): void {
    const info = { addressType: message.addressType, address: message.address, port: message.port, fd: message.fd }
    worker.state = 'listening'
    worker.emit('listening', info)
    cluster.emit('listening', worker, info)
  }

  // A server in the worker is closing: its handle goes. It may have gone already, with the worker's disconnect.
  function close (worker: ClusterWorker, message: Record<string, unknown>): void {
    const key = message.key as string
    const handle = handles.get(key)
    if (handle?.remove(worker as unknown as RelayWorker) === true) handles.delete(key)
  }

  // The methods only the primary's workers have.
  Worker.prototype.disconnect = function (this: ClusterWorker): ClusterWorker {
    this.exitedAfterDisconnect = true
    send(this, { act: 'disconnect' })
    removeHandlesForWorker(this)
    removeWorker(this)
    return this
  }
  Worker.prototype.destroy = function (this: ClusterWorker, signo?: string): void {
    const signal = signo || 'SIGTERM'
    ;(this.process as unknown as { kill (signal: string): boolean }).kill(signal)
  }

  return cluster
}
