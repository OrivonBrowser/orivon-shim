// A listen or bind on a port that is really held, by another program or by another server of the page, through each
// module a page imports. Node 24 (24.11.1 and 24.22.2, Linux, real loopback ports) reports it as one 'error' event
// in the turn the bind fails, before any timer and before setImmediate: `code` EADDRINUSE, `errno` -98, `syscall`
// 'listen' or 'bind', the address and port asked for, and the message a program matches; the server never listens.
// Here the bind is the broker's, so the earliest the error can come is the turn the broker's refusal arrives in, and
// it comes then, after one request: a refusal that names the port as taken is the broker's answer, never asked again.

import { afterEach, describe, expect, it } from 'vitest'
import { createServer as netCreateServer } from '../net.js'
import { createServer as tlsCreateServer } from '../tls.js'
import { createSocket } from '../dgram.js'
import { createServer as httpCreateServer } from '../../http/http.js'
import { createServer as httpsCreateServer } from '../../http/https.js'
import { createFakePortBroker, type FakePortBroker } from '../../tests/support/fake-port-broker.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { EventEmitter } from 'events'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'

type Coded = Error & { code?: string, errno?: number, syscall?: string, address?: string, port?: number }
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/**
 * Puts `broker` where the modules find `orivon`. Each refusal it sends marks its turn: `refusedThisTurn()` is true
 * from the refusal until the next task, so an error heard while it is true came in the turn the refusal arrived in.
 */
function install (broker: FakePortBroker): { refusedThisTurn: () => boolean } {
  let fresh = false
  const marked = <A, T>(open: (options: A) => Promise<T>) => async (options: A): Promise<T> => {
    try {
      return await open(options)
    } catch (error) {
      fresh = true
      setTimeout(() => { fresh = false }, 0)
      throw error
    }
  }
  const listen = marked(broker.listen)
  ;(globalThis as GlobalWithOrivon).orivon = { net: { listen, listenSecure: listen, udpBind: marked(broker.udpBind) } } as unknown as Orivon
  return { refusedThisTurn: () => fresh }
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
})

interface Opened { readonly emitter: EventEmitter & { listening?: boolean } }

interface Way {
  readonly kind: 'tcp' | 'udp'
  /** Starts the listen or bind on `port`. */
  readonly open: (port: number) => Opened
  /** What Node's 'error' carried for the same call on a held port. */
  readonly node: (port: number) => Partial<Coded>
}

const listenRefused = (address: string) => (port: number): Partial<Coded> => ({
  code: 'EADDRINUSE', errno: -98, syscall: 'listen', address, port, message: `listen EADDRINUSE: address already in use ${address}:${port}`
})
const bindRefused = (address: string) => (port: number): Partial<Coded> => ({
  code: 'EADDRINUSE', errno: -98, syscall: 'bind', address, port, message: `bind EADDRINUSE ${address}:${port}`
})
const TLS_OPTIONS = { cert: certs.SERVER_CERT, key: certs.SERVER_KEY }

const WAYS: Record<string, Way> = {
  "net.createServer().listen(port, '127.0.0.1')": {
    kind: 'tcp', node: listenRefused('127.0.0.1'), open: (port) => ({ emitter: netCreateServer().listen(port, '127.0.0.1') })
  },
  "net.createServer().listen({ port, host: '127.0.0.1' })": {
    kind: 'tcp', node: listenRefused('127.0.0.1'), open: (port) => ({ emitter: netCreateServer().listen({ port, host: '127.0.0.1' }) })
  },
  "net.createServer().listen(port, '0.0.0.0')": {
    kind: 'tcp', node: listenRefused('0.0.0.0'), open: (port) => ({ emitter: netCreateServer().listen(port, '0.0.0.0') })
  },
  "http.createServer().listen(port, '127.0.0.1')": {
    kind: 'tcp', node: listenRefused('127.0.0.1'), open: (port) => ({ emitter: httpCreateServer().listen(port, '127.0.0.1') })
  },
  "https.createServer(options).listen(port, '127.0.0.1')": {
    kind: 'tcp', node: listenRefused('127.0.0.1'), open: (port) => ({ emitter: httpsCreateServer(TLS_OPTIONS).listen(port, '127.0.0.1') })
  },
  "tls.createServer(options).listen(port, '127.0.0.1')": {
    kind: 'tcp', node: listenRefused('127.0.0.1'), open: (port) => ({ emitter: tlsCreateServer(TLS_OPTIONS).listen(port, '127.0.0.1') })
  },
  "dgram.createSocket('udp4').bind(port, '127.0.0.1')": {
    kind: 'udp', node: bindRefused('127.0.0.1'), open: (port) => ({ emitter: createSocket('udp4').bind(port, '127.0.0.1') })
  },
  "dgram.createSocket('udp4').bind(port)": {
    kind: 'udp', node: bindRefused('0.0.0.0'), open: (port) => ({ emitter: createSocket('udp4').bind(port) })
  }
}

interface Heard { readonly events: string[], readonly error: Promise<{ error: Coded, log: string[], sameTurn: boolean }> }

/** Writes what `emitter` emits into `events`, and answers its first 'error' with the broker's log and turn when it came. */
function hear (emitter: EventEmitter, broker: FakePortBroker, refusedThisTurn: () => boolean): Heard {
  const events: string[] = []
  emitter.on('listening', () => events.push('listening'))
  const error = new Promise<{ error: Coded, log: string[], sameTurn: boolean }>((resolve) => {
    emitter.on('error', (error: Coded) => {
      events.push(`error ${String(error.code)}`)
      resolve({ error, log: [...broker.log], sameTurn: refusedThisTurn() })
    })
  })
  return { events, error }
}

const asked = (kind: 'tcp' | 'udp', port: number): string => `${kind} ${kind === 'tcp' ? 'listen' : 'bind'} ${port}`

describe('a port another program holds', () => {
  for (const [name, way] of Object.entries(WAYS)) {
    it(`${name}: one 'error' as Node's, in the turn of the broker's one refusal`, async () => {
      const broker = createFakePortBroker()
      const { refusedThisTurn } = install(broker)
      broker.occupy(way.kind, 9000)
      const { emitter } = way.open(9000)
      const { events, error } = hear(emitter, broker, refusedThisTurn)
      const heard = await error

      expect(heard.error).toMatchObject(way.node(9000))
      expect(heard.log).toEqual([asked(way.kind, 9000), `${way.kind} refused 9000`])
      expect(heard.sameTurn).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(events).toEqual(['error EADDRINUSE'])
      expect(broker.log).toHaveLength(2)
      if (way.kind === 'tcp') expect(emitter.listening).toBe(false)
    })
  }
})

describe('a port another server of the page holds', () => {
  for (const [name, way] of Object.entries(WAYS)) {
    it(`${name}: one 'error' as Node's, in the turn of the broker's one refusal`, async () => {
      const broker = createFakePortBroker()
      const { refusedThisTurn } = install(broker)
      const first = way.open(9000).emitter
      await new Promise((resolve) => first.once('listening', resolve))
      const { emitter } = way.open(9000)
      const { events, error } = hear(emitter, broker, refusedThisTurn)
      const heard = await error

      expect(heard.error).toMatchObject(way.node(9000))
      expect(heard.log.slice(2)).toEqual([asked(way.kind, 9000), `${way.kind} refused 9000`])
      expect(heard.sameTurn).toBe(true)
      expect(events).toEqual(['error EADDRINUSE'])
    })
  }
})
