// What the table says tls.connect cannot do: the browser runs the handshake, so the options that would shape it
// (`minVersion`, `maxVersion`, `ciphers`, `ecdhCurve`, `sigalgs`, `honorCipherOrder`, `secureProtocol`) are dropped
// without an error and never reach the call that opens the connection, which means a pin such as
// `minVersion: 'TLSv1.3'` is not enforced here; and the TLSSocket methods that report or change the handshake read
// `undefined` (`getCipher`, `exportKeyingMaterial` and the rest), where Node's has each. What the socket does report
// is held in tls.test.ts.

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
      connect: async () => { throw new Error('not used') },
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
    maxVersion: 'TLSv1.3',
    ciphers: 'TLS_AES_256_GCM_SHA384',
    ecdhCurve: 'P-384',
    sigalgs: 'rsa_pss_rsae_sha256',
    honorCipherOrder: true,
    secureProtocol: 'TLSv1_3_method'
  }

  it('drops each of them, connects, and asks the browser for nothing but the host and the port', async () => {
    const secureCalls = installBroker()
    const tls = await import('../tls.js')
    const socket = tls.connect({ host: 'pinned.example', port: 443, ...SHAPING })
    expect(await connected(socket)).toBe('secureConnect')
    expect(secureCalls).toEqual([{ host: 'pinned.example', port: 443, signal: expect.any(AbortSignal) }])
    socket.destroy()
  })

  it('drops one of them alone just as silently', async () => {
    for (const [name, value] of Object.entries(SHAPING)) {
      const secureCalls = installBroker()
      const tls = await import('../tls.js')
      const socket = tls.connect({ host: 'pinned.example', port: 443, [name]: value })
      expect(await connected(socket), name).toBe('secureConnect')
      expect(Object.keys(secureCalls[0] ?? {}).sort(), name).toEqual(['host', 'port', 'signal'])
      socket.destroy()
      vi.resetModules()
    }
  })

  it('does not read them: a minVersion Node refuses as invalid connects here, so a pin is not even checked for form', async () => {
    expect(() => nodeTls.connect({ host: 'pinned.example', port: 443, minVersion: 'TLSv9' as never })).toThrow(/not a valid minimum TLS protocol version/)
    installBroker()
    const tls = await import('../tls.js')
    const socket = tls.connect({ host: 'pinned.example', port: 443, minVersion: 'TLSv9' as never })
    expect(await connected(socket)).toBe('secureConnect')
    socket.destroy()
  })
})

describe('the methods of a TLSSocket', () => {
  const UNDEFINED = [
    'getCipher', 'exportKeyingMaterial', 'getSharedSigalgs', 'getEphemeralKeyInfo', 'getFinished', 'getPeerFinished', 'getTLSTicket',
    'getX509Certificate', 'getPeerX509Certificate', 'setKeyCert', 'setMaxSendFragment', 'setServername', 'setSession', 'renegotiate',
    'disableRenegotiation', 'enableTrace'
  ]

  it('that report or change the handshake read undefined on a connected socket, where Node\'s TLSSocket has each', async () => {
    installBroker()
    const tls = await import('../tls.js')
    const socket = tls.connect({ host: 'pinned.example', port: 443 }) as unknown as Record<string, unknown> & NodeJS.EventEmitter
    expect(await connected(socket)).toBe('secureConnect')
    expect(UNDEFINED.filter((name) => !(name in nodeTls.TLSSocket.prototype))).toEqual([])
    expect(UNDEFINED.filter((name) => socket[name] !== undefined)).toEqual([])
    ;(socket as unknown as { destroy: () => void }).destroy()
  })

  it('that the browser can answer are there', async () => {
    installBroker()
    const tls = await import('../tls.js')
    const socket = tls.connect({ host: 'pinned.example', port: 443 }) as unknown as Record<string, unknown> & NodeJS.EventEmitter
    expect(await connected(socket)).toBe('secureConnect')
    for (const name of ['getPeerCertificate', 'getProtocol', 'getSession', 'isSessionReused', 'getCertificate']) {
      expect(typeof socket[name], name).toBe('function')
    }
    ;(socket as unknown as { destroy: () => void }).destroy()
  })
})
