// A worker's cluster: Node's `internal/cluster/child`. `_setupWorker()` is the worker's start: it makes `cluster.worker`,
// says `online` to the primary and answers its messages. A `net.Server#listen` in the worker then asks the primary for
// the port (net/cluster-hook.ts) and accepts what the primary relays (relay.ts, relay-socket.ts), where Node's worker
// receives a handle.

import { EventEmitter } from 'events'
import type { TcpServer, TcpSocket } from '../../contracts/handles.js'
import { codedError } from '../node-errors.js'
import { type SharedListenRequest, setClusterListen } from '../net/cluster-hook.js'
import { relayedSocket } from './relay-socket.js'
import { createIntercom } from './utils.js'
import { createWorkerClass, type ClusterWorker, type WorkerClass, type WorkerProcess } from './worker.js'

/** What the worker reads and does of its own process. */
export interface ChildProcessLike extends WorkerProcess {
  readonly env: Record<string, string | undefined>
  connected: boolean
  disconnect (): void
  exit (code?: number): void
  nextTick (callback: (...args: never[]) => void, ...args: unknown[]): void
}

export interface ChildCluster extends EventEmitter {
  isWorker: boolean
  isMaster: boolean
  isPrimary: boolean
  worker: ClusterWorker | null
  Worker: WorkerClass
  _setupWorker (): void
}

/** One server this worker has listening through the primary. */
interface SharedServer {
  readonly owner: SharedListenRequest['server']
  readonly accept: (message: Record<string, unknown>) => void
  readonly close: () => Promise<void>
  closing: boolean
}

const ENOUGH_TO_NEVER_FIRE = 2 ** 31 - 1

export function createChild (proc: ChildProcessLike): ChildCluster {
  const cluster = new EventEmitter() as ChildCluster
  const intercom = createIntercom()
  const Worker = createWorkerClass()
  const handles = new Map<string, SharedServer>()
  const indexes = new Map<string, { nextIndex: number, set: Set<number> }>()

  cluster.isWorker = true
  cluster.isMaster = false
  cluster.isPrimary = false
  cluster.worker = null
  cluster.Worker = Worker

  const send = (message: Record<string, unknown>, callback?: (reply: Record<string, unknown>) => void): boolean =>
    intercom.sendHelper(proc, message, null, callback)

  cluster._setupWorker = function (): void {
    if (cluster.worker !== null) return
    const worker = new Worker({ id: Number(proc.env.NODE_UNIQUE_ID) | 0, process: proc, state: 'online' })
    cluster.worker = worker
    // The worker's own set-up is the one place the id is read: a process it starts must not take it for its own.
    delete proc.env.NODE_UNIQUE_ID
    proc.once('disconnect', () => {
      worker.emit('disconnect')
      // The primary went, or some such: nobody is left to serve, so the worker ends at once.
      if (!worker.exitedAfterDisconnect) proc.exit(0)
    })
    proc.on('internalMessage', intercom.internal(worker, onmessage))
    setClusterListen(listen)
    send({ act: 'online' })

    function onmessage (message: Record<string, unknown>): void {
      if (message.act === 'newconn') onconnection(message)
      else if (message.act === 'disconnect') Reflect.apply(disconnectWorker, worker, [true])
    }
  }

  /** A listen of this worker, answered by the primary's relay. */
  async function listen (request: SharedListenRequest): Promise<TcpServer> {
    const address = request.host ?? null
    const indexesKey = [address, request.port, 4, undefined].join(':')
    let indexSet = indexes.get(indexesKey)
    if (indexSet === undefined) {
      indexSet = { nextIndex: 0, set: new Set() }
      indexes.set(indexesKey, indexSet)
    }
    const index = indexSet.nextIndex++
    indexSet.set.add(index)
    const message: Record<string, unknown> = { act: 'queryServer', index, data: null, address, port: request.port, addressType: 4, fd: undefined, flags: 0 }
    const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
      if (!send(message, resolve)) reject(codedError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed'))
    })
    if (typeof reply.errno === 'number' && reply.errno !== 0) {
      removeIndexesKey(indexesKey, index)
      throw Object.assign(new Error(String(reply.reason ?? 'listen failed')), {
        ...(typeof reply.code === 'string' ? { code: reply.code } : {}), errno: reply.errno, syscall: 'listen', address: address ?? '::', port: request.port
      })
    }
    const key = reply.key as string
    const sockname = (reply.sockname ?? {}) as { address?: string, port?: number }
    const bound = { address: sockname.address ?? address ?? '0.0.0.0', port: sockname.port ?? request.port }

    // The worker stays alive while a server listens through the primary, as a handle in Node does.
    let keepAlive: ReturnType<typeof setInterval> | undefined = setInterval(() => {}, ENOUGH_TO_NEVER_FIRE)
    const queue: TcpSocket[] = []
    let wake: (() => void) | undefined
    let ended = false
    const connections = new ReadableStream<TcpSocket>({
      async pull (controller) {
        while (queue.length === 0 && !ended) await new Promise<void>((resolve) => { wake = resolve })
        const next = queue.shift()
        if (next !== undefined) controller.enqueue(next)
        else controller.close()
      }
    }, { highWaterMark: 0 })
    let resolveClosed!: () => void
    const closed = new Promise<void>((resolve) => { resolveClosed = resolve })
    const shared: SharedServer = {
      owner: request.server,
      closing: false,
      accept: (offered) => {
        const socket = relayedSocket(offered.channel as string, {
          remoteAddress: String(offered.remoteAddress), remotePort: Number(offered.remotePort),
          localAddress: String(offered.localAddress), localPort: Number(offered.localPort)
        })
        queue.push(socket)
        wake?.()
      },
      close: async () => {
        if (shared.closing) { await closed; return }
        shared.closing = true
        if (keepAlive !== undefined) clearInterval(keepAlive)
        keepAlive = undefined
        send({ act: 'close', key })
        handles.delete(key)
        removeIndexesKey(indexesKey, index)
        ended = true
        wake?.()
        resolveClosed()
      }
    }
    handles.set(key, shared)
    request.server.once('listening', () => {
      // Short-lived servers may be closed by now.
      if (!indexes.has(indexesKey) || cluster.worker === null) return
      cluster.worker.state = 'listening'
      send({ ...message, act: 'listening', port: bound.port || request.port })
    })
    return { id: `cluster-shared:${key}`, closed, close: shared.close, connections, localAddress: bound.address, localPort: bound.port }
  }

  function removeIndexesKey (indexesKey: string, index: number): void {
    const indexSet = indexes.get(indexesKey)
    if (indexSet === undefined) return
    indexSet.set.delete(index)
    if (indexSet.set.size === 0) indexes.delete(indexesKey)
  }

  /** A connection the primary relays: said to be taken, then given to the server that listens on the key. */
  function onconnection (message: Record<string, unknown>): void {
    const server = handles.get(message.key as string)
    const accepted = server !== undefined && !server.closing
    send({ ack: message.seq, accepted })
    if (accepted) server.accept(message)
  }

  function disconnectWorker (this: ClusterWorker, primaryInitiated?: boolean): void {
    this.exitedAfterDisconnect = true
    let waitingCount = 1
    const checkWaitingCount = (): void => {
      waitingCount--
      if (waitingCount === 0) {
        // A disconnect the worker started waits for the primary's answer, so the primary knows it was asked for.
        if (primaryInitiated === true) proc.disconnect()
        else send({ act: 'exitedAfterDisconnect' }, () => { proc.disconnect() })
      }
    }
    for (const handle of [...handles.values()]) {
      waitingCount++
      handle.owner.close(checkWaitingCount)
    }
    handles.clear()
    checkWaitingCount()
  }

  // The methods only a worker's own `cluster.worker` has.
  Worker.prototype.disconnect = function (this: ClusterWorker): ClusterWorker {
    if (this.state !== 'disconnecting' && this.state !== 'destroying') {
      this.state = 'disconnecting'
      Reflect.apply(disconnectWorker, this, [])
    }
    return this
  }
  Worker.prototype.destroy = function (this: ClusterWorker): void {
    if (this.state === 'destroying') return
    this.exitedAfterDisconnect = true
    if (!this.isConnected()) {
      proc.exit(0)
    } else {
      this.state = 'destroying'
      send({ act: 'exitedAfterDisconnect' }, () => { proc.disconnect() })
      proc.once('disconnect', () => { proc.exit(0) })
    }
  }

  return cluster
}
