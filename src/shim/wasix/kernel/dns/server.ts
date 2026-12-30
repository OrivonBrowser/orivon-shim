// A name server of the kernel at 127.0.0.53, port 53, over UDP and TCP, for programs with a resolver of their own.
// It asks `orivon.net.resolve` (../browser-members.ts) and serves only where the browser has it. A program of the family that
// takes the address or the port itself is reached instead.

import { LIMITS } from '../limits.js'
import { type DnsQuery, dnsSource, hasResolver } from '../browser-members.js'
import type { Endpoint } from '../sockets/address.js'
import type { FamilyNet, Target } from '../sockets/family.js'
import { Groups } from '../sockets/groups.js'
import type { Reachable } from '../sockets/udp.js'
import { streamsOf } from '../sockets/link.js'
import type { Listener } from '../sockets/tcp.js'
import { RCODE, emptyReply, readQuery, replyFrom, type Query, MOST_MESSAGE } from './message.js'

export const NAME_SERVER: Endpoint = { address: { tag: 'ipv4', val: [127, 0, 0, 53] }, port: 53 }

/** How long an answer is waited for; a resolver that asks again after this is told SERVFAIL first. */
const ANSWER_MS = 4500

class NameServer {
  #asking = 0

  constructor (private readonly net: FamilyNet) {}

  async #ask (query: Query, dns: DnsQuery): Promise<Uint8Array | undefined> {
    const { name, type } = query.question!
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(resolve, ANSWER_MS, undefined) })
    try {
      return await Promise.race([dns(name, type), late])
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  /** The reply to one message, or none to what is no query. */
  async answer (bytes: Uint8Array, datagram: boolean): Promise<Uint8Array | undefined> {
    const query = readQuery(bytes)
    if (query === undefined) return undefined
    if (query.opcode !== 0) return emptyReply(query, RCODE.NOTIMP)
    if (query.question === undefined) return emptyReply(query, RCODE.FORMERR)
    if (query.question.class !== 1) return emptyReply(query, RCODE.REFUSED)
    const dns = await dnsSource(this.net.net)
    if (dns === undefined || this.#asking >= LIMITS.dnsQueries) return emptyReply(query, RCODE.SERVFAIL)
    this.#asking++
    const found = await this.#ask(query, dns).finally(() => { this.#asking-- })
    const made = found === undefined ? undefined : replyFrom(query, found)
    const reply = made === undefined || made.length > MOST_MESSAGE ? emptyReply(query, RCODE.SERVFAIL) : made
    return datagram && reply.length > query.udpLimit ? emptyReply(query, reply[3]! & 15, true) : reply
  }

  /** One TCP connection: each message behind its length in two bytes, answered in the order they finish. */
  async serve (readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>): Promise<void> {
    const reader = readable.getReader()
    const writer = writable.getWriter()
    let held = new Uint8Array(0)
    const pending = new Set<Promise<void>>()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const joined = new Uint8Array(held.length + value.length)
        joined.set(held)
        joined.set(value, held.length)
        held = joined
        while (held.length >= 2 && held.length >= 2 + ((held[0]! << 8) | held[1]!)) {
          const length = (held[0]! << 8) | held[1]!
          const message = held.slice(2, 2 + length)
          held = held.slice(2 + length)
          const one: Promise<void> = this.answer(message, false).then(async (reply) => {
            if (reply === undefined) return
            const framed = new Uint8Array(2 + reply.length)
            framed.set([reply.length >> 8, reply.length & 0xff])
            framed.set(reply, 2)
            await writer.write(framed)
          }).catch(() => {}).finally(() => { pending.delete(one) })
          pending.add(one)
        }
      }
      await Promise.all(pending)
    } catch {} finally {
      await writer.close().catch(() => {})
    }
  }
}

export function serveNames (net: FamilyNet): void {
  if (!hasResolver(net.net)) return
  const server = new NameServer(net)
  const base: Target = { protocol: 'udp', local: NAME_SERVER, owner: server, reusePort: false, onlyV6: false, fallback: true }
  const udp: Reachable = {
    ...base,
    groups: new Groups(),
    multicastAll: () => false,
    deliver: (data, from) => {
      void server.answer(data, true).then((reply) => {
        if (reply !== undefined) net.find<Reachable>('udp', from)?.deliver(reply, NAME_SERVER, { at: Date.now() })
      })
    }
  }
  const tcp: Listener = {
    ...base,
    protocol: 'tcp',
    queue: { offer: async (end) => {
      const { readable, writable } = streamsOf(end, net.budget)
      void server.serve(readable, writable)
    } }
  }
  const withdraw = [net.offer(udp), net.offer(tcp)]
  // A Worker's `orivon.net` answers every name, so that the page lacks this one is learned from its first answer.
  void dnsSource(net.net).then((dns) => { if (dns === undefined) for (const gone of withdraw) gone() })
}
