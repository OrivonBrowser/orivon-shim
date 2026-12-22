// The `Worker` class both roles share: an EventEmitter that stands for one worker, with `process` the child's IPC
// channel in the primary and the worker's own process in the worker. A function constructor, as Node's: `Worker(options)`
// without `new` works. The role adds `disconnect` and `destroy` to the class it was given (primary.ts, child.ts).

import { EventEmitter } from 'events'

export interface WorkerProcess extends EventEmitter {
  readonly connected: boolean
  readonly exitCode?: number | null
  readonly signalCode?: string | null
  send (message: unknown, ...rest: unknown[]): boolean
}

export interface WorkerOptions {
  id?: number
  state?: string
  process?: WorkerProcess
}

export interface ClusterWorker extends EventEmitter {
  exitedAfterDisconnect: boolean | undefined
  state: string
  id: number
  process: WorkerProcess
  kill (...args: unknown[]): void
  send (...args: unknown[]): boolean
  isDead (): boolean
  isConnected (): boolean
  disconnect (): ClusterWorker
  destroy (signal?: string): void
}

export interface WorkerClass {
  new (options?: WorkerOptions): ClusterWorker
  (options?: WorkerOptions): ClusterWorker
  prototype: ClusterWorker
}

export function createWorkerClass (): WorkerClass {
  function Worker (this: ClusterWorker | undefined, options?: WorkerOptions): ClusterWorker | undefined {
    if (!(this instanceof (Worker as unknown as new () => ClusterWorker))) return new (Worker as unknown as new (options?: WorkerOptions) => ClusterWorker)(options)
    Reflect.apply(EventEmitter, this, [])
    const given = options !== null && typeof options === 'object' ? options : {}
    this.exitedAfterDisconnect = undefined
    this.state = given.state || 'none'
    this.id = (given.id as number) | 0
    if (given.process) {
      this.process = given.process
      this.process.on('error', (code: unknown, signal: unknown) => this.emit('error', code, signal))
      this.process.on('message', (message: unknown, handle: unknown) => this.emit('message', message, handle))
    }
    return undefined
  }
  // A bundler renames this binding when it collides with another module's (`Worker4`) and a minifier renames every one: the property keeps Node's name.
  Object.defineProperty(Worker, 'name', { value: 'Worker', configurable: true })
  Object.setPrototypeOf(Worker.prototype, EventEmitter.prototype)
  Object.setPrototypeOf(Worker, EventEmitter)
  const prototype = Worker.prototype as unknown as ClusterWorker
  prototype.kill = function (this: ClusterWorker, ...args: unknown[]) { Reflect.apply(this.destroy, this, args) }
  prototype.send = function (this: ClusterWorker, ...args: unknown[]) { return Reflect.apply(this.process.send, this.process, args) as boolean }
  prototype.isDead = function (this: ClusterWorker) { return this.process.exitCode != null || this.process.signalCode != null }
  prototype.isConnected = function (this: ClusterWorker) { return this.process.connected }
  return Worker as unknown as WorkerClass
}
