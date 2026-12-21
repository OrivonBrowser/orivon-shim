// A DNS server in the test process: a UDP socket (and, on request, a TCP listener on the same port) that answers each
// question from a handler, with the messages built by dns-packet. A test points Node's own `dns.Resolver` and the
// shim's at it, and compares what each gives back and what the server saw each of them ask.

import { createSocket } from 'node:dgram'
import { createServer, type AddressInfo, type Server as TcpServer } from 'node:net'
import dnsPacket from 'dns-packet'
import type { EncodableAnswer, Packet, Question } from 'dns-packet'

/** What a handler answers: records, an rcode, header flags (`TRUNCATED_RESPONSE`), or `'drop'` to stay silent. */
export interface Reply {
  readonly rcode?: number
  readonly flags?: number
  readonly answers?: EncodableAnswer[]
  readonly authorities?: EncodableAnswer[]
  readonly additionals?: EncodableAnswer[]
}

export type Handler = (question: Question, query: Packet, protocol: 'udp' | 'tcp') => Reply | 'drop'

export interface Asked {
  readonly protocol: 'udp' | 'tcp'
  readonly type: string
  readonly name: string
  readonly flags: number
  readonly id: number
  readonly at: number
}

export interface TestDnsServer {
  readonly port: number
  /** Every question received, in order. */
  readonly asked: Asked[]
  close (): Promise<void>
}

function messageFor (query: Packet, reply: Reply): Buffer {
  const rcode = reply.rcode ?? 0
  return dnsPacket.encode({
    type: 'response',
    id: query.id,
    flags: dnsPacket.RECURSION_AVAILABLE | dnsPacket.RECURSION_DESIRED | (reply.flags ?? 0) | rcode,
    questions: query.questions,
    answers: reply.answers ?? [],
    authorities: reply.authorities ?? [],
    additionals: reply.additionals ?? []
  })
}

/**
 * Starts a server on a loopback port; `tcp` also listens on it over TCP, where the same handler answers with `'tcp'`.
 * `tcpFirstChunk` writes a TCP answer in two parts, that many bytes first and the rest after a pause, as a network may deliver it.
 */
export async function startDnsServer (handler: Handler, options: { tcp?: boolean, tcpFirstChunk?: number | undefined } = {}): Promise<TestDnsServer> {
  const asked: Asked[] = []
  const started = Date.now()
  // TCP takes its port first, when it is asked for: Windows keeps ranges of ports from TCP (EACCES), and the ports it gives
  // UDP can run through such a range many times in a row, while a port it gives TCP is one TCP may have. UDP then binds the
  // same port, and another is tried when UDP already holds it (EADDRINUSE) or may not have it (EACCES).
  for (let attempt = 1; ; attempt += 1) {
    const tcp = options.tcp === true ? tcpServer(handler, asked, started, options.tcpFirstChunk) : undefined
    let wanted = 0
    if (tcp !== undefined) {
      const notListening = await listenOrRefusal(tcp, 0)
      if (notListening !== undefined) throw notListening
      wanted = (tcp.address() as AddressInfo).port
    }
    const udp = createSocket('udp4')
    udp.on('message', (message, from) => {
      const query = dnsPacket.decode(message)
      const question = query.questions[0] as Question
      asked.push({ protocol: 'udp', type: question.type, name: question.name, flags: query.flags, id: query.id, at: Date.now() - started })
      const reply = handler(question, query, 'udp')
      if (reply !== 'drop') udp.send(messageFor(query, reply), from.port, from.address)
    })
    const refused = await bindOrRefusal(udp, wanted)
    if (refused === undefined) {
      return {
        port: udp.address().port,
        asked,
        close: async () => {
          udp.close()
          await closeTcp(tcp)
        }
      }
    }
    udp.close()
    await closeTcp(tcp)
    if (attempt === 20 || (refused.code !== 'EACCES' && refused.code !== 'EADDRINUSE')) throw refused
  }
}

async function closeTcp (tcp: TcpServer | undefined): Promise<void> {
  await new Promise<void>((resolve) => { if (tcp === undefined) resolve(); else tcp.close(() => { resolve() }) })
}

/** Binds `socket` to `port` on loopback; answers the error when the system refuses it, undefined once it is bound. */
async function bindOrRefusal (socket: ReturnType<typeof createSocket>, port: number): Promise<NodeJS.ErrnoException | undefined> {
  return await new Promise((resolve) => {
    const refused = (error: NodeJS.ErrnoException): void => { resolve(error) }
    socket.once('error', refused)
    socket.bind(port, '127.0.0.1', () => { socket.off('error', refused); resolve(undefined) })
  })
}

/** A TCP listener that answers with `handler`, each answer framed with its length, as DNS over TCP is. */
function tcpServer (handler: Handler, asked: Asked[], started: number, firstChunk: number | undefined): TcpServer {
  return createServer((socket) => {
    let received = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk])
      const query = dnsPacket.streamDecode(received)
      if (query === null) return
      received = Buffer.alloc(0)
      const question = query.questions[0] as Question
      asked.push({ protocol: 'tcp', type: question.type, name: question.name, flags: query.flags, id: query.id, at: Date.now() - started })
      const reply = handler(question, query, 'tcp')
      if (reply !== 'drop') {
        const body = messageFor(query, reply)
        const framed = Buffer.alloc(body.length + 2)
        framed.writeUInt16BE(body.length, 0)
        body.copy(framed, 2)
        if (firstChunk === undefined) {
          socket.write(framed)
        } else {
          socket.write(framed.subarray(0, firstChunk))
          setTimeout(() => { socket.write(framed.subarray(firstChunk)) }, 40)
        }
      }
    })
  })
}

/** Listens on `port`; answers the error when the system refuses it, undefined once it listens. */
async function listenOrRefusal (server: TcpServer, port: number): Promise<NodeJS.ErrnoException | undefined> {
  return await new Promise((resolve) => {
    const refused = (error: NodeJS.ErrnoException): void => { resolve(error) }
    server.once('error', refused)
    server.listen(port, '127.0.0.1', () => { server.off('error', refused); resolve(undefined) })
  })
}
