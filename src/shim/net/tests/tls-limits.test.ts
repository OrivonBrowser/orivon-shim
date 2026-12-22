// Which options and members of tls.connect the browser's route has, and which move a connection to the shim's own
// TLS (../../tls-engine/route.ts), where they behave as Node's (../../tls-engine/tests/engine.test.ts). A version
// pin is never dropped. On the browser's route the members only the engine can answer read undefined.

import nodeTls from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import type { Orivon } from '../../../contracts/capability-api.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** A page whose connectSecure opens the fake socket and records the options it was given. */
function installBroker (): Array<Record<string, unknown>> {
  const secureCalls: Array<Record<string, unknown>> = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      connect: async () => { throw new Error('the plain dial') },
      connectSecure: async (opts: Record<string, unknown>) => { secureCalls.push(opts); return createFakeTcpSocket({ remotePort: 443 }).socket }
    }
  } as unknown as Orivon
  return secureCalls
}

const connected = (socket: NodeJS.EventEmitter): Promise<string> => new Promise((resolve) => {
  socket.once('secureConnect', () => resolve('secureConnect'))
  socket.once('error', (error: Error) => resolve(`error: ${error.message}`))
})

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('tls.connect with the options that shape a handshake', () => {
  const SHAPING = {
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.2',
    ciphers: 'TLS_AES_256_GCM_SHA384',
    ecdhCurve: 'P-384',
    sigalgs: 'rsa_pss_rsae_sha256',
    secureProtocol: 'TLSv1_2_method'
  }

  it('never gives one of them to the browser: each dials plain, for the shim\'s own TLS', async () => {
    for (const [name, value] of Object.entries(SHAPING)) {
      const secureCalls = installBroker()
      const tls = await import('../tls.js')
      const socket = tls.connect({ host: 'pinned.example', port: 443, [name]: value })
      expect(await connected(socket), name).toBe('error: the plain dial')
      expect(secureCalls, name).toEqual([])
      vi.resetModules()
    }
  })

  it('refuses a minVersion that is no version, at once, as Node does', async () => {
    const refusal = /not a valid minimum TLS protocol version/
    expect(() => nodeTls.connect({ host: 'pinned.example', port: 443, minVersion: 'TLSv9' as never })).toThrow(refusal)
    installBroker()
    const tls = await import('../tls.js')
    expect(() => tls.connect({ host: 'pinned.example', port: 443, minVersion: 'TLSv9' as never })).toThrow(refusal)
  })
})

describe('the methods of a TLSSocket the browser made', () => {
  const UNDEFINED = ['getCipher', 'getFinished', 'getPeerFinished', 'getTLSTicket']
  const MISSING = ['getX509Certificate', 'getPeerX509Certificate', 'setKeyCert', 'setServername']

  async function socketOf (): Promise<Record<string, () => unknown> & NodeJS.EventEmitter & { destroy: () => void }> {
    installBroker()
    const tls = await import('../tls.js')
    const socket = tls.connect({ host: 'pinned.example', port: 443 }) as never
    expect(await connected(socket)).toBe('secureConnect')
    return socket
  }

  it('that only the handshake\'s owner can answer say nothing', async () => {
    const socket = await socketOf()
    expect([...UNDEFINED, ...MISSING].filter((name) => !(name in nodeTls.TLSSocket.prototype))).toEqual([])
    expect(UNDEFINED.map((name) => socket[name]!())).toEqual(UNDEFINED.map(() => undefined))
    expect(MISSING.filter((name) => (socket as unknown as Record<string, unknown>)[name] !== undefined)).toEqual([])
    socket.destroy()
  })

  it('that the browser can answer are there', async () => {
    const socket = await socketOf()
    for (const name of ['getPeerCertificate', 'getProtocol', 'getSession', 'isSessionReused', 'getCertificate']) {
      expect(typeof socket[name], name).toBe('function')
    }
    socket.destroy()
  })
})
