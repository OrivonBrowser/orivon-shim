// A browser socket and a bridge that hands them out, standing in for orivonIntegration.net in the host document.
import type { SendRefusal } from '../../../../contracts/handles.js'
import type { BridgeDatagram, BridgeServer, BridgeSocket, BridgeUdpSocket, ComponentNetBridge } from '../../integration-component-net.js'

export class FakeBridgeSocket implements BridgeSocket {
  remoteAddress = '93.184.216.34'
  remotePort = 80
  localAddress = '10.1.1.1'
  localPort = 50_000
  consumed = 0
  written: Uint8Array[] = []
  ended = false
  aborted = false
  closed = 0
  noDelay: boolean | undefined
  keepAlive: [boolean, number | undefined] | undefined
  failWrite: unknown
  /** Sends back what it is written, as an echo server does. */
  echo = false
  #data: Array<(chunk: Uint8Array) => void> = []
  #readEnd: Array<(code: string | undefined, platformCode?: string) => void> = []
  #fatal: Array<(code: string) => void> = []

  onData = (listener: (chunk: Uint8Array) => void): void => { this.#data.push(listener) }
  onReadEnd = (listener: (code: string | undefined, platformCode?: string) => void): void => { this.#readEnd.push(listener) }
  onFatal = (listener: (code: string) => void): void => { this.#fatal.push(listener) }
  reportConsumed = (bytes: number): void => { this.consumed += bytes }
  write = async (chunk: Uint8Array): Promise<void> => {
    if (this.failWrite !== undefined) throw this.failWrite
    this.written.push(chunk)
    if (this.echo) this.receive(...chunk)
  }

  endWrite = async (): Promise<void> => { this.ended = true }
  abortWrite = (): void => { this.aborted = true }
  close = async (): Promise<void> => { this.closed += 1 }
  setNoDelay = async (on: boolean): Promise<void> => { this.noDelay = on }
  setKeepAlive = async (on: boolean, delay?: number): Promise<void> => { this.keepAlive = [on, delay] }

  receive (...bytes: number[]): void { for (const listener of this.#data) listener(new Uint8Array(bytes)) }
  peerEnds (code?: string, platformCode?: string): void { for (const listener of this.#readEnd) listener(code, platformCode) }
  fail (code: string): void { for (const listener of this.#fatal) listener(code) }
}

/** A listener of the browser's: connections reach it as the broker's pump delivers them, one for each unit of demand. */
export class FakeBridgeServer implements BridgeServer {
  localAddress = '127.0.0.1'
  localPort = 8333
  /** The units of accept demand asked of the browser. */
  demanded = 0
  closed = 0
  #connection: Array<(socket: BridgeSocket) => void> = []
  #readEnd: Array<(code: string | undefined, platformCode?: string) => void> = []

  onConnection = (listener: (socket: BridgeSocket) => void): void => { this.#connection.push(listener) }
  onReadEnd = (listener: (code: string | undefined, platformCode?: string) => void): void => { this.#readEnd.push(listener) }
  reportAccepted = (): void => { this.demanded += 1 }
  close = async (): Promise<void> => { this.closed += 1 }

  /** A peer connected: delivers the connection, as the browser does once demand was asked. */
  accept (socket: BridgeSocket = new FakeBridgeSocket()): BridgeSocket {
    for (const listener of this.#connection) listener(socket)
    return socket
  }

  ends (code?: string, platformCode?: string): void { for (const listener of this.#readEnd) listener(code, platformCode) }
}

/** A datagram socket of the browser's. */
export class FakeBridgeUdp implements BridgeUdpSocket {
  localAddress = '127.0.0.1'
  localPort = 6881
  consumed: Array<[number, number]> = []
  sent: BridgeDatagram[] = []
  closed = 0
  #datagram: Array<(datagram: BridgeDatagram) => void> = []
  #readEnd: Array<(code: string | undefined, platformCode?: string) => void> = []
  #fatal: Array<(code: string) => void> = []
  #refusal: Array<(refusal: SendRefusal) => void> = []

  onRefusal = (listener: (refusal: SendRefusal) => void): void => { this.#refusal.push(listener) }
  onDatagram = (listener: (datagram: BridgeDatagram) => void): void => { this.#datagram.push(listener) }
  onReadEnd = (listener: (code: string | undefined, platformCode?: string) => void): void => { this.#readEnd.push(listener) }
  onFatal = (listener: (code: string) => void): void => { this.#fatal.push(listener) }
  reportConsumed = (datagrams: number, bytes: number): void => { this.consumed.push([datagrams, bytes]) }
  send = async (datagram: BridgeDatagram): Promise<void> => { this.sent.push(datagram) }
  close = async (): Promise<void> => { this.closed += 1 }

  receive (datagram: Partial<BridgeDatagram> = {}): void {
    for (const listener of this.#datagram) listener({ data: new Uint8Array([1]), address: '93.184.216.34', port: 6881, family: 'IPv4', ...datagram })
  }

  ends (code?: string, platformCode?: string): void { for (const listener of this.#readEnd) listener(code, platformCode) }
  fail (code: string): void { for (const listener of this.#fatal) listener(code) }
  /** The browser refused a datagram sent to this destination. */
  refuses (address: string, port: number, code: SendRefusal['code'] = 'denied'): void { for (const listener of this.#refusal) listener({ address, port, code }) }
}

export interface FakeBridge extends ComponentNetBridge {
  sockets: FakeBridgeSocket[]
  servers: FakeBridgeServer[]
  udps: FakeBridgeUdp[]
  connects: Array<{ host: string, port: number }>
  /** Every bind asked, as the browser was asked it. */
  binds: Array<{ op: 'listen' | 'udp-bind', port: number, scope?: 'local' | 'network' }>
  looked: string[]
  refuse: unknown
  /** The scopes the browser refuses as `denied`, as it does a bind no grant covers. */
  refuseScope: Set<'local' | 'network'>
}

export function fakeBridge (options: { echo?: boolean } = {}): FakeBridge {
  const bridge: FakeBridge = {
    sockets: [] as FakeBridgeSocket[],
    servers: [] as FakeBridgeServer[],
    udps: [] as FakeBridgeUdp[],
    connects: [] as Array<{ host: string, port: number }>,
    binds: [],
    looked: [] as string[],
    refuse: undefined as unknown,
    refuseScope: new Set(),
    netListen: async (opts) => {
      bridge.binds.push({ op: 'listen', ...opts })
      if (bridge.refuse !== undefined) throw bridge.refuse
      if (bridge.refuseScope.has(opts.scope ?? 'local')) throw Object.assign(new Error('no grant covers this bind'), { code: 'denied' })
      const server = new FakeBridgeServer()
      bridge.servers.push(server)
      return server
    },
    netUdpBind: async (opts) => {
      bridge.binds.push({ op: 'udp-bind', ...opts })
      if (bridge.refuse !== undefined) throw bridge.refuse
      if (bridge.refuseScope.has(opts.scope ?? 'local')) throw Object.assign(new Error('no grant covers this bind'), { code: 'denied' })
      const udp = new FakeBridgeUdp()
      bridge.udps.push(udp)
      return udp
    },
    netConnect: async (opts: { host: string, port: number }): Promise<BridgeSocket> => {
      bridge.connects.push(opts)
      if (bridge.refuse !== undefined) throw bridge.refuse
      const socket = new FakeBridgeSocket()
      socket.echo = options.echo === true
      bridge.sockets.push(socket)
      return socket
    },
    netLookup: async (opts: { hostname: string }) => {
      bridge.looked.push(opts.hostname)
      if (bridge.refuse !== undefined) throw bridge.refuse
      return [{ address: '93.184.216.34', family: 'IPv4' as const }]
    }
  }
  return bridge
}
