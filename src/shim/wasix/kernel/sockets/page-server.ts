// Unix socket paths the page serves (`inPage.sockets`): a program that connects to one has its bytes and files carried
// over the path's MessagePort (page-protocol.ts). The path is there before the program's first instruction, for every
// process of the family.

import { arrived } from '../../../fs/outside.js'
import { live } from '../call.js'
import { Changes } from '../changes.js'
import { USER } from '../../../user.js'
import type { Call, Caller, Kernel } from '../types.js'
import type { Conduit, SendOptions } from '../waiting/conduit.js'
import { Ancillary } from './ancillary.js'
import { fail } from './errnos.js'
import { flightsOf } from './flights.js'
import type { Holder } from '../shared/own-memory.js'
import { type Lent, passFile, refuseFiles, takeFile } from './page-files.js'
import { type FromHost, type PageSocket, type PassedFile, READ_MOST, type ToHost, UNTAKEN_LIMIT } from './page-protocol.js'

const SIGPIPE = 13
/** What may wait unread from the server before it is taken that the program reads no more, as a compositor gives up on a client. */
const MOST_UNREAD = 8 * 1024 * 1024
const MOST_CONNECTIONS = 1024
/** How long `munmap` waits for a server that is behind, in milliseconds. */
const MOST_BEHIND_MS = 100

/** One path: its port, and what is connected over it. */
export class PageServer {
  readonly #port: MessagePort
  readonly #connections = new Map<number, PageConnection>()
  readonly #lent = new Map<number, PageConnection>()
  #numbers = 0

  constructor (readonly kernel: Kernel, { port }: PageSocket) {
    this.#port = port
    port.onmessage = ({ data }: MessageEvent<ToHost>) => { arrived(); this.#hear(data) }
  }

  post (message: FromHost, transfer: Transferable[] = []): void {
    this.#port.postMessage(message, transfer)
  }

  /** A new connection whose bytes from the server go into `input`. */
  open (pid: number, input: Conduit): PageConnection {
    if (this.#connections.size >= MOST_CONNECTIONS) fail('MFILE')
    const connection = new PageConnection(this, ++this.#numbers, input)
    this.#connections.set(connection.id, connection)
    this.post({ type: 'open', connection: connection.id, pid })
    return connection
  }

  lend (file: number, connection: PageConnection): void { this.#lent.set(file, connection) }
  forget (file: number): void { this.#lent.delete(file) }
  gone (connection: PageConnection): void { this.#connections.delete(connection.id) }

  #read ({ file, offset, length }: ToHost & { type: 'read' }): void {
    const connection = this.#lent.get(file)
    const sensible = Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(length) && length >= 0 && length <= READ_MOST
    // A file released meanwhile is answered too, so that a server never waits for nothing.
    const bytes = sensible ? connection?.read(file, offset, length) ?? new Uint8Array() : new Uint8Array()
    this.post({ type: 'bytes', file, offset, bytes }, [bytes.buffer])
    if (sensible || connection === undefined) return
    console.warn('orivon WASIX host: the page\'s server asked for bytes of a memory file that make no sense; the connection is closed')
    this.post({ type: 'close', connection: connection.id })
    connection.over()
  }

  #hear (message: ToHost): void {
    if (message === null || typeof message !== 'object') return
    if (message.type === 'release') {
      this.#lent.get(message.file)?.release(message.file)
      return
    }
    if (message.type === 'read') {
      this.#read(message)
      return
    }
    const connection = this.#connections.get(message.connection)
    // A connection the program has closed since: what was on its way is let go.
    if (connection === undefined) {
      if (message.type === 'data' && Array.isArray(message.files)) refuseFiles(this.kernel, message.files)
      return
    }
    if (message.type === 'data' && message.bytes instanceof Uint8Array && Array.isArray(message.files)) connection.arrived(message)
    else if (message.type === 'taken' && message.bytes > 0) connection.taken(message.bytes)
    else if (message.type === 'close') connection.over()
    else {
      console.warn('orivon WASIX host: the page\'s server sent a message that makes no sense; the connection is closed')
      this.post({ type: 'close', connection: connection.id })
      connection.over()
    }
  }
}

export class PageConnection extends Changes {
  #untaken = 0
  /** Bytes ever posted, and ever taken. */
  #sent = 0
  #taken = 0
  /** The server has closed it. */
  closed = false
  /** The program writes no more. */
  #shut = false
  readonly #lent = new Map<number, Lent>()
  outputEdge = 0
  #reporting = false

  constructor (readonly server: PageServer, readonly id: number, readonly input: Conduit) {
    super()
  }

  get writable (): boolean { return this.closed || this.#shut || this.#untaken < UNTAKEN_LIMIT }
  get untaken (): number { return this.#untaken }
  get sent (): number { return this.#sent }
  heard (mark: number): boolean { return this.closed || this.#taken >= mark }

  read (file: number, offset: number, length: number): Uint8Array<ArrayBuffer> | undefined {
    return this.#lent.get(file)?.read?.(offset, length)
  }

  /** One write or `sendmsg`, whole: it waits while the server has `UNTAKEN_LIMIT` bytes to take. */
  async send (call: Caller, data: Uint8Array, options: SendOptions): Promise<number> {
    const attached = options.attached as Ancillary | undefined
    try {
      const room = await call.wait([this], () => {
        if (this.closed || this.#shut) return false
        if (this.#untaken < UNTAKEN_LIMIT) return true
        if (options.dontWait) fail('AGAIN')
        return undefined
      }, options.until === undefined ? {} : { until: options.until })
      if (room === undefined) fail('AGAIN')
      if (!room) {
        if (options.noSignal !== true) call.kernel.sendSignal(call.process, SIGPIPE, call.thread)
        fail('PIPE')
      }
      // Linux sends no file without a byte on a stream.
      if (data.length === 0) return 0
      const files: PassedFile[] = []
      const transfer: Transferable[] = []
      for (const { file } of attached?.files ?? []) {
        const { passed, lent, transfer: port } = passFile(this.server.kernel, file, (message) => { this.server.post(message) }, this)
        files.push(passed)
        if (port !== undefined) transfer.push(port)
        if (lent !== undefined) {
          this.#lent.set(passed.file, lent)
          this.server.lend(passed.file, this)
        }
      }
      const bytes = data.slice()
      transfer.push(bytes.buffer)
      this.#untaken += bytes.length
      this.#sent += bytes.length
      this.server.post({ type: 'data', connection: this.id, bytes, files }, transfer)
      return data.length
    } finally {
      attached?.drop()
    }
  }

  /** Tells the server, each time the program takes bytes off this connection, how many. */
  #reportReads (): void {
    if (this.#reporting) return
    this.#reporting = true
    let queued = this.input.bytes
    this.input.onChange(() => {
      const now = this.input.bytes
      if (now < queued && !this.closed) this.server.post({ type: 'drained', connection: this.id, bytes: queued - now })
      queued = now
    })
  }

  arrived ({ bytes, files, report }: ToHost & { type: 'data' }): void {
    if (this.input.broken) { refuseFiles(this.server.kernel, files); return }
    if (report === true) this.#reportReads()
    const kernel = this.server.kernel
    if (this.input.bytes + bytes.length > MOST_UNREAD) {
      console.warn('orivon WASIX host: a program does not read what the page\'s server sends it; the connection is closed')
      refuseFiles(kernel, files)
      this.server.post({ type: 'close', connection: this.id })
      this.over()
      return
    }
    const opened = files.map((file) => takeFile(kernel, file)).filter((file) => file !== undefined)
    let attached: Ancillary | undefined
    if (opened.length > 0) attached = new Ancillary({ pid: 0, uid: USER.uid, gid: USER.gid }, opened, undefined, flightsOf(kernel))
    if (bytes.length === 0) {
      // Linux sends no file without a byte on a stream.
      if (attached !== undefined) console.warn('orivon WASIX host: the page\'s server sent files with no bytes; they are dropped')
      attached?.drop()
      return
    }
    this.input.deliver(bytes, attached)
  }

  taken (bytes: number): void {
    const was = this.writable
    this.#untaken = Math.max(0, this.#untaken - bytes)
    this.#taken = Math.min(this.#sent, this.#taken + bytes)
    if (!was && this.writable) this.outputEdge++
    this.changed()
  }

  /** The server's end is over. */
  over (): void {
    if (this.closed) return
    this.closed = true
    this.outputEdge++
    this.input.end()
    this.#releaseAll()
    this.changed()
  }

  shut (): void {
    this.#shut = true
    this.changed()
  }

  release (file: number): void {
    const lent = this.#lent.get(file)
    this.#lent.delete(file)
    this.server.forget(file)
    lent?.release()
  }

  #releaseAll (): void {
    for (const [file, { read }] of [...this.#lent]) {
      if (read !== undefined) { this.release(file); continue }
      // As a descriptor does, a passed pipe outlives the connection it came over: it ends as either side closes it.
      this.#lent.delete(file)
      this.server.forget(file)
    }
  }

  /** The program's socket is closed. */
  close (): void {
    if (!this.closed) this.server.post({ type: 'close', connection: this.id })
    this.closed = true
    this.#releaseAll()
    this.server.gone(this)
    this.changed()
  }
}

/**
 * Waits until each server has taken what was sent to it before now: what it then handles finds the program's memory as it
 * was, so a buffer may be unmapped and used again after. A server that stays behind is not waited for long.
 */
export async function caughtUp (call: Caller, behind: ReadonlyArray<Holder>): Promise<void> {
  const marks = behind.map((holder) => holder.sent)
  await call.wait(behind, () => behind.every((holder, at) => holder.heard(marks[at] as number)) || undefined, { until: performance.now() + MOST_BEHIND_MS })
}

const families = new WeakMap<Kernel, Map<string, PageServer>>()

/** A path as it is looked up: absolute, with no `.`, `..` or empty part. */
export function plainPath (cwd: string, path: string): string {
  const parts: string[] = []
  for (const part of (path.startsWith('/') ? path : `${cwd}/${path}`).split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

function serversOf (kernel: Kernel): Map<string, PageServer> | undefined {
  let servers = families.get(kernel)
  if (servers === undefined) {
    const sockets = kernel.options.sockets
    if (sockets === undefined) return undefined
    families.set(kernel, servers = new Map(sockets.map((socket) => [socket.path, new PageServer(kernel, socket)])))
  }
  return servers
}

/** The server the page has at `path`, and nothing where the site serves none. */
export function pageServerAt (call: Call, path: string): PageServer | undefined {
  const servers = serversOf(call.kernel)
  if (servers === undefined) return undefined
  live(call)
  return servers.get(plainPath(call.process.cwd, path))
}

/** A program of the family has bound the path: the family's own server answers from now on. */
export function pageSocketTaken (call: Call, path: string): void {
  if (call.kernel.options.sockets !== undefined) serversOf(call.kernel)?.delete(plainPath(call.process.cwd, path))
}

