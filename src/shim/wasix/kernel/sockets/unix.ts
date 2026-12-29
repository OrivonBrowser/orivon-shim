// A Unix socket: a stream, datagrams, or SOCK_SEQPACKET's connected messages, all inside the family. Each socket has one
// queue of input; a connected pair writes into each other's. A listener holds the server ends of connections not yet
// accepted, as Linux does. A stream's other end may also be another part of the app (site-names.ts): its bytes are then
// carried to and from there (carry.ts), and no descriptor can go with them.

import { writeInPieces } from '../pieces.js'
import type { Budget } from '../budget.js'
import type { Call, Caller, OpenFile, Readiness } from '../types.js'
import { type Attached, CAPACITY, Conduit, type SendOptions, type Taken } from '../waiting/conduit.js'
import type { LocalSocket } from '../waiting/local-socket.js'
import { Ancillary, type Credentials, credentialsOf } from './ancillary.js'
import { E, fail, failWith } from './errnos.js'
import { FamilyNet } from './family.js'
import { SOCK } from './linux-numbers.js'
import { DEFAULT_BUFFER, Option, SocketOptions } from './options.js'
import { type ReceiveFlags, type Received, type SendFlags, NONBLOCK, SOCKET_DGRAM, SOCKET_STREAM, STATUS, Socket } from './socket.js'
import type { UnixName } from './sockaddr.js'
import type { LocalConnection } from '../../../net/local/bus.js'
import { live } from '../call.js'
import { errnoIn } from '../vfs/errno.js'
import { carry, lastBytes } from './carry.js'
import { STALL_MS } from '../../../wasi-p2/release.js'
import { reachSite, serveSite, siteKeys } from './site-names.js'
import { autoName, claim, isThere, lookup } from './unix-names.js'
import { type PageConnection, pageServerAt } from './page-server.js'
import { USER } from '../../../user.js'

export type UnixType = 'stream' | 'dgram' | 'seqpacket'

/** Linux's `net.core.somaxconn`. */
const MOST_BACKLOG = 4096
const SIGPIPE = 13
/** `SOL_SOCKET`, `SO_PASSCRED` as sockopt.ts keys them. */
const PASSCRED = `${0x7fffffff}:${0x10000 + 16}`
const UNNAMED: UnixName = { kind: 'unnamed' }

export class UnixSocket extends Socket implements LocalSocket {
  readonly filetype: number
  readonly local = true as const
  readonly #input: Conduit
  #output: Conduit | undefined
  #peer: UnixSocket | undefined
  /** Who was on the other end when the two were joined: SO_PEERCRED. */
  peerCredentials: Credentials | undefined
  #name: UnixName = UNNAMED
  /** The name `getpeername` answers, which outlives the peer. */
  #peerName: UnixName = UNNAMED
  #listening = false
  #backlog: UnixSocket[] = []
  #backlogMost = 0
  #connected = false
  #releaseName: (() => void) | undefined
  #autobound = false
  /** Takes this listener out of the app's table. */
  #leaveSite: (() => void) | undefined
  /** Set where the other end is in another realm: settles once what was written has gone. */
  #carried: Promise<void> | undefined
  /** Set where the other end is the page's server (page-server.ts). */
  #page: PageConnection | undefined
  readonly #stops: Array<() => void> = []
  /** Stops hearing the queue a datagram socket connected by name sends into. */
  #stopTarget: (() => void) | undefined
  #shutRead = false
  /** A datagram socket shut for writing refuses its own sends and tells its peer nothing, as Linux does. */
  #shutWrite = false

  constructor (net: FamilyNet, readonly type: UnixType, options?: SocketOptions) {
    super(net, 'unix', options)
    this.filetype = type === 'stream' ? SOCKET_STREAM : SOCKET_DGRAM
    this.#input = new Conduit(type !== 'stream', net.budget)
    // What SO_SNDBUF says by default: a message must fit whole, and a stream that holds less makes a large write wake
    // both ends once for every pipe's worth.
    this.#input.capacity = DEFAULT_BUFFER
    this.#watch(this.#input)
    this.#stops.push(net.budget.onChange(() => { this.newRoom() }))
  }

  get socketType (): 'stream' | 'dgram' { return this.type === 'stream' ? 'stream' : 'dgram' }
  get connected (): boolean { return this.#connected }
  /** Its sends cross to the page whole, one message a `sendmsg`. */
  get toPage (): boolean { return this.#page !== undefined }
  get name (): UnixName { return this.#name }
  get peerName (): UnixName { return this.#connected ? this.#peerName : fail('NOTCONN') }

  override isListening (): boolean { return this.#listening }

  /** `SOCK_*` as `SO_TYPE` answers it. */
  get sockType (): number { return this.type === 'stream' ? SOCK.STREAM : this.type === 'dgram' ? SOCK.DGRAM : SOCK.SEQPACKET }

  #watch (conduit: Conduit): void {
    this.#stops.push(conduit.onChange(() => { this.notify() }))
  }

  /** Hears the room of the queue a datagram socket is connected to, so that a waiter for POLLOUT is told of it. */
  #follow (target: UnixSocket | undefined): void {
    this.#stopTarget?.()
    this.#stopTarget = undefined
    if (target !== undefined) {
      const input = target.#input
      let edge = input.outputEdge
      this.#stopTarget = input.onChange(() => {
        if (input.outputEdge !== edge) {
          edge = input.outputEdge
          this.outputEdge++
        }
        this.notify()
      })
    }
    this.newRoom()
  }

  /** Joins two new sockets, as `socketpair` does. */
  static pair (a: UnixSocket, b: UnixSocket, credentials: Credentials | undefined): void {
    a.#join(b, credentials)
    b.#join(a, credentials)
  }

  #join (peer: UnixSocket, credentials: Credentials | undefined): void {
    this.#peer = peer
    this.#connected = true
    this.#peerName = peer.#name
    this.#output = peer.#input
    this.peerCredentials = credentials
    this.#watch(peer.#input)
  }

  status (): number {
    if (this.released) return STATUS.CLOSED
    return this.#connected || this.#listening || this.#name.kind !== 'unnamed' ? STATUS.OPENED : STATUS.OPENING
  }

  async bind (_call: Call, _at: unknown): Promise<void> { fail('INVAL') }

  async bindName (call: Call, name: UnixName): Promise<void> {
    this.errorIfReleased()
    if (name.kind === 'unnamed') {
      // Asked for any name, one that has a name keeps it.
      if (this.#name.kind !== 'unnamed') return
      const chosen = autoName(call.kernel)
      this.#releaseName = await claim(call, chosen, this)
      this.#name = chosen
      this.#autobound = true
      return
    }
    if (this.#name.kind !== 'unnamed') {
      // Linux makes the file before it looks at the socket, so a path that is taken is told of first.
      if (name.kind === 'path' && await isThere(call, name)) fail('ADDRINUSE')
      fail('INVAL')
    }
    this.#releaseName = await claim(call, name, this)
    this.#name = name
  }

  override async listen (call: Call, backlog: number): Promise<void> {
    this.errorIfReleased()
    if (this.type === 'dgram') fail('NOTSUP')
    if (this.#connected) fail('INVAL')
    if (this.#name.kind === 'unnamed') fail('INVAL')
    if (!this.#listening) await this.#offerToSite(call)
    this.#listening = true
    this.#backlogMost = Math.min(backlog < 0 ? MOST_BACKLOG : backlog, MOST_BACKLOG)
    this.peerCredentials = undefined
    this.#listenerCredentials = call.process
    this.notify()
  }

  #listenerCredentials: Call['process'] | undefined

  /** A name the kernel chose is a counter's, the same in every family, so it is no name for the app's other parts. */
  async #offerToSite (call: Call): Promise<void> {
    if (this.type !== 'stream' || this.#autobound) return
    const keys = await siteKeys(call, this.#name, false)
    const stop = await serveSite(keys, (far) => { this.#admit(far, credentialsOf(call.process)) })
    if (stop === undefined) fail('ADDRINUSE')
    if (this.released) { stop(); fail('BADF') }
    this.#leaveSite = stop
  }

  #admit (far: LocalConnection, own: Credentials): void {
    if (!this.#listening) { far.close().catch(() => {}); return }
    const server = new UnixSocket(this.net, this.type, this.options.copy())
    server.#name = this.#name
    server.#joinFar(far, UNNAMED, own)
    this.#backlog.push(server)
    this.newInput()
  }

  /** Joins this socket to one of another realm. Its process is not of this family, which Linux tells as pid 0; its user is the site's one. */
  #joinFar (far: LocalConnection, name: UnixName, own: Credentials): void {
    const written = new Conduit(false, this.net.budget)
    this.#output = written
    this.#connected = true
    this.#peerName = name
    this.peerCredentials = { pid: 0, uid: own.uid, gid: own.gid }
    this.#watch(written)
    this.#carried = carry(far, written, this.#input)
  }

  #joinPage (page: PageConnection, name: UnixName, own: Credentials): void {
    this.#page = page
    this.#connected = true
    this.#peerName = name
    this.peerCredentials = { pid: 0, uid: USER.uid, gid: own.gid }
    this.#stops.push(page.onChange(() => { this.notify() }))
    this.notify()
  }

  async connect (_call: Call, _to: unknown): Promise<void> { fail('INVAL') }

  /** `connect` by name; an unspecified family undoes a datagram socket's peer. */
  async connectName (call: Call, name: UnixName | undefined, credentials: Credentials): Promise<void> {
    this.errorIfReleased()
    if (name === undefined) {
      if (this.type !== 'dgram') fail('INVAL')
      this.#peer = undefined
      this.#connected = false
      this.#follow(undefined)
      return
    }
    if (this.#listening) fail('INVAL')
    if (this.#connected && this.type !== 'dgram') fail('ISCONN')
    const served = this.type === 'stream' && name.kind === 'path' ? pageServerAt(call, name.path) : undefined
    if (served !== undefined) {
      this.#joinPage(served.open(call.process.pid, this.#input), name, credentials)
      return
    }
    let target: UnixSocket
    try {
      target = await lookup(call, name)
    } catch (error) {
      if (this.type !== 'stream' || (errnoIn(error) !== E.NOENT && errnoIn(error) !== E.CONNREFUSED)) throw error
      const far = await reachSite(await siteKeys(call, name, true))
      if (far === undefined) throw error
      if (this.released || this.#connected || call.thread.ended) far.close().catch(() => {})
      live(call)
      this.errorIfReleased()
      if (this.#connected) fail('ISCONN')
      this.#joinFar(far, name, credentials)
      return
    }
    // The look up took a while: the socket may have been closed, or its program ended.
    live(call)
    this.errorIfReleased()
    if (target.type !== this.type) failWith(E.PROTOTYPE as number)
    if (this.type === 'dgram') {
      this.#peer = target
      this.#connected = true
      this.#peerName = target.#name
      this.peerCredentials = undefined
      this.#follow(target)
      return
    }
    if (!target.#listening) fail('CONNREFUSED')
    const found = await this.waitFor(call, () => {
      if (target.released || !target.#listening) fail('CONNREFUSED')
      return target.#backlog.length <= target.#backlogMost ? true : undefined
    }, { timeoutMs: this.options.milliseconds(Option.SEND_TIMEOUT), also: target })
    if (!found) return
    live(call)
    this.errorIfReleased()
    if (this.#connected) fail('ISCONN')
    const server = new UnixSocket(this.net, this.type, target.options.copy())
    server.#name = target.#name
    server.#join(this, credentials)
    this.#join(server, target.#listenerCredentials === undefined ? undefined : credentialsOf(target.#listenerCredentials))
    this.#peerName = target.#name
    target.#backlog.push(server)
    target.newInput()
  }

  override async accept (call: Call, dontWait?: boolean): Promise<{ readonly file: UnixSocket, readonly peer: never }> {
    this.errorIfReleased()
    if (this.type === 'dgram') fail('NOTSUP')
    if (!this.#listening) fail('INVAL')
    const next = await this.waitFor(call, () => {
      if (!this.#listening) fail('INVAL')
      return this.#backlog.shift()
    }, { dontWait, timeoutMs: this.options.milliseconds(Option.RECV_TIMEOUT) })
    this.newRoom()
    return { file: next, peer: undefined as never }
  }

  async recv (call: Caller, max: number, flags: ReceiveFlags): Promise<Received> {
    this.errorIfReleased()
    if (this.#listening) fail('INVAL')
    if (this.type !== 'dgram' && !this.#connected) fail('INVAL')
    if (max === 0 && this.type === 'stream') return { data: new Uint8Array(0) }
    const wait = { dontWait: flags.dontWait, timeoutMs: this.options.milliseconds(Option.RECV_TIMEOUT) }
    const all = flags.waitAll === true && this.type === 'stream' && flags.peek !== true && flags.dontWait !== true && (this.flags & NONBLOCK) === 0
    const low = this.type === 'stream' ? Math.min(max, Number(this.options.sizes.get(Option.RECV_LOWAT) ?? 1n)) : 1
    const parts: Uint8Array[] = []
    let got = 0
    for (;;) {
      let taken: Taken
      try {
        taken = await this.waitFor(call, () => {
          const input = this.#input
          // What is queued is read first; the reset is told once there is nothing left.
          if (this.pending !== 0 && input.available === 0) failWith(this.takeError())
          if (!all && this.type === 'stream' && !input.ended && !input.broken && input.available > 0 && input.available < low && input.hasRoom) return undefined
          return input.take(max - got, flags.peek === true)
        }, wait)
      } catch (error) {
        if (got > 0) break
        throw error
      }
      parts.push(taken.data)
      got += taken.data.length
      const attached = taken.attached as Ancillary | undefined
      if (!all || got >= max || taken.data.length === 0 || attached !== undefined) {
        return {
          data: join(parts), attached, fromName: attached?.from, truncated: taken.truncated === true,
          length: taken.truncated === true ? taken.length : got
        }
      }
    }
    return { data: join(parts) }
  }

  async receive (call: Call, max: number, options: { readonly dontWait?: boolean, readonly peek?: boolean, readonly waitAll?: boolean }): Promise<Taken> {
    const got = await this.recv(call, max, options)
    return { data: got.data, truncated: got.truncated === true }
  }

  async send (call: Caller, data: Uint8Array, flags: SendFlags & Partial<SendOptions>): Promise<number> {
    if (this.#page !== undefined && flags.toName === undefined) {
      this.errorIfReleased()
      const timeoutMs = this.options.milliseconds(Option.SEND_TIMEOUT)
      return await this.#page.send(call, data, {
        dontWait: flags.dontWait === true || (this.flags & NONBLOCK) !== 0, noSignal: flags.noSignal === true,
        attached: flags.attached as Attached | undefined, until: timeoutMs === undefined ? undefined : performance.now() + timeoutMs
      })
    }
    let route: { conduit: Conduit, options: SendOptions }
    try {
      this.errorIfReleased()
      const named = this.type === 'dgram' && flags.toName !== undefined ? await lookup(call, flags.toName) : undefined
      route = this.#route(call, flags, named)
    } catch (error) {
      // What came with bytes that never reach a queue is let go here; a queue lets go of what it cannot take.
      flags.attached?.drop()
      throw error
    }
    const { conduit, options } = route
    try {
      return await conduit.send(call, data, options)
    } catch (error) {
      // A connected message socket whose other end is gone is a broken pipe, not a refused connection.
      if (this.type === 'seqpacket' && (error as { errno?: number }).errno === E.CONNREFUSED) {
        if (!options.noSignal) call.kernel.sendSignal(call.process, SIGPIPE, call.thread)
        fail('PIPE')
      }
      throw error
    }
  }

  /** The queue a send goes into, and how. */
  #route (call: Caller, flags: SendFlags & Partial<SendOptions>, named: UnixSocket | undefined): { conduit: Conduit, options: SendOptions } {
    const timeoutMs = this.options.milliseconds(Option.SEND_TIMEOUT)
    const dontWait = flags.dontWait === true || (this.flags & NONBLOCK) !== 0
    const options = { dontWait, noSignal: flags.noSignal === true, attached: flags.attached as Attached | undefined, until: timeoutMs === undefined ? undefined : performance.now() + timeoutMs }
    let output = this.#output
    if (this.type === 'dgram') {
      if (this.#shutWrite) fail('PIPE')
      const target = named ?? this.#peer
      if (target === undefined) fail('NOTCONN')
      if (target.type !== 'dgram') failWith(E.PROTOTYPE as number)
      if (target.released || target.#input.broken) fail('CONNREFUSED')
      if (target.#connected && target.#peer !== this) fail('PERM')
      output = target.#input
    } else {
      if (flags.toName !== undefined) return fail(this.#connected ? 'ISCONN' : 'NOTSUP')
      if (output === undefined) fail('NOTCONN')
    }
    // A descriptor cannot go to another realm.
    if (this.#carried !== undefined && options.attached instanceof Ancillary && options.attached.files.length > 0) fail('NOTSUP')
    const receiver = named ?? this.#peer
    // A receiver that asks for credentials, and a datagram's name, travel with the bytes.
    if (options.attached === undefined && (receiver?.wantsCredentials === true || this.type === 'dgram')) {
      options.attached = new Ancillary(credentialsOf(call.process), [], this.#name)
    }
    return { conduit: output as Conduit, options }
  }

  override async writableRoom (call: Call): Promise<number> {
    const page = this.#page
    if (page !== undefined) return await this.waitFor(call, () => page.writable ? CAPACITY : undefined, { timeoutMs: this.options.milliseconds(Option.SEND_TIMEOUT) })
    const output = this.#output ?? fail('NOTCONN')
    // With nobody left to read, the send that follows says so.
    return await this.waitFor(call, () => output.ended || output.broken ? CAPACITY : output.room > 0 ? output.room : undefined,
      { timeoutMs: this.options.milliseconds(Option.SEND_TIMEOUT) })
  }

  /** A datagram is one whole message; only a stream may be taken in parts. */
  override async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    if (this.type !== 'stream') return await this.write(call, slice(0, length))
    return await writeInPieces(length, slice, async (piece) => await this.write(call, piece))
  }

  override shutdown (read: boolean, write: boolean): void {
    if (read) {
      this.#shutRead = true
      this.#input.shutReading()
      this.newInput()
    }
    if (write) {
      this.#shutWrite = true
      if (this.type !== 'dgram') {
        this.#output?.end()
        this.#page?.shut()
      }
    }
    if (this.#listening && read) {
      this.#listening = false
      this.notify()
    }
  }

  override isBound (): boolean { return this.#name.kind !== 'unnamed' }

  override unsent (): number { return this.#output?.bytes ?? this.#page?.untaken ?? 0 }

  /** Whether what it receives is to say who sent it. */
  get wantsCredentials (): boolean { return this.options.kept.has(PASSCRED) && this.options.kept.get(PASSCRED) !== 0 }

  /** A plain read hears nothing of what came with the bytes, so it is let go. */
  override async read (call: Call, max: number): Promise<Uint8Array> {
    const got = await this.recv(call, max, {})
    got.attached?.drop()
    return got.data
  }

  readiness (): Readiness {
    const input = this.#input
    const output = this.#output
    const base = { inputEdge: this.type === 'stream' && this.#listening ? this.inputEdge : input.inputEdge, outputEdge: output?.outputEdge ?? this.outputEdge, error: this.pending }
    if (this.#listening) return { ...base, inputEdge: this.inputEdge, readable: this.#backlog.length > 0, writable: false, hangup: false, available: this.#backlog.length }
    if (this.type === 'dgram') {
      const room = this.#peer === undefined ? true : this.#peer.#input.hasRoom || this.#peer.released
      const outputEdge = this.#stopTarget === undefined ? base.outputEdge : this.outputEdge
      // As unix_dgram_poll: shut both ways is a hang-up.
      return { ...base, outputEdge, readable: input.hasInput || this.#shutRead, writable: room, hangup: this.#shutRead && this.#shutWrite, available: input.available, readClosed: this.#shutRead }
    }
    const page = this.#page
    if (page !== undefined) {
      const over = input.ended || input.broken
      return {
        ...base, outputEdge: page.outputEdge, readable: input.hasInput || input.broken || this.pending !== 0, writable: page.writable,
        readClosed: over, hangup: over && page.closed, available: input.available
      }
    }
    if (!this.#connected) return { ...base, readable: false, writable: true, hangup: true, available: 0 }
    const out = output as Conduit
    const over = input.ended || input.broken
    return {
      ...base,
      readable: input.hasInput || input.broken || this.pending !== 0,
      writable: out.hasRoom || out.ended,
      readClosed: over,
      hangup: over && (out.ended || out.broken),
      // SIOCINQ counts every message that waits on a seqpacket, and the first of a datagram.
      available: this.type === 'seqpacket' ? input.bytes : input.available
    }
  }

  /** The files waiting in its queue, and in those of the connections it has not accepted. */
  * carried (): Iterable<OpenFile> {
    for (const attached of this.#input.carried()) if (attached instanceof Ancillary) for (const { file } of attached.files) yield file
    for (const socket of this.#backlog) yield * socket.carried()
  }

  /** Throws away what waits in it: nobody can come to read it. */
  discardInput (): void {
    for (const socket of this.#backlog.splice(0)) socket.release()
    this.#input.breakOff()
  }

  release (): void {
    if (this.released) return
    // A peer with something unread from this socket that is closed with unread input hears a reset, as Linux says.
    if (this.#connected && this.type !== 'dgram' && this.#peer !== undefined && this.#input.available > 0 && !this.#peer.released) this.#peer.pending = E.CONNRESET as number
    this.released = true
    this.#releaseName?.()
    this.#leaveSite?.()
    if (this.#carried !== undefined) this.net.linger(lastBytes(this.#carried, this.#output as Conduit, STALL_MS))
    for (const socket of this.#backlog.splice(0)) socket.release()
    this.#listening = false
    this.#page?.close()
    for (const stop of this.#stops) stop()
    this.#stopTarget?.()
    if (this.type !== 'dgram') this.#output?.end()
    this.#input.breakOff()
    this.notify()
  }
}

function join (parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0] as Uint8Array
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** Two joined sockets, with no name and no kernel behind them: `socketpair(AF_UNIX)` and the standard streams. */
export function createSocketPair (type: UnixType | boolean, budget?: Budget, credentials?: Credentials): readonly [UnixSocket, UnixSocket] {
  const kind: UnixType = typeof type === 'boolean' ? (type ? 'dgram' : 'stream') : type
  const net = new FamilyNet(undefined, budget)
  const one = new UnixSocket(net, kind)
  const other = new UnixSocket(net, kind)
  UnixSocket.pair(one, other, credentials)
  return [one, other]
}
