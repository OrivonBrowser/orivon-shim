// https.request, https.get and https.Agent take a `secureContext` from tls.createSecureContext, as tls.connect does
// (net/tests/tls-context.test.ts): the context's trust, certificate and key reach orivon.net.connectSecure in place of
// the request's own `ca`, `cert` and `key`, and one that is no SecureContext throws Node's own error from the call.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

function installFakeOrivon (): { secureCalls: Array<Record<string, unknown>> } {
  const secureCalls: Array<Record<string, unknown>> = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      connectSecure: async (opts: Record<string, unknown>) => { secureCalls.push(opts); return createFakeTcpSocket({ remotePort: 443 }).socket }
    }
  } as unknown as Orivon
  return { secureCalls }
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('https requests with a secureContext', () => {
  it('send the context\'s trust, certificate and key, and not the request\'s own', async () => {
    const { secureCalls } = installFakeOrivon()
    const https = await import('../https.js')
    const { createSecureContext } = await import('../../net/tls.js')
    const secureContext = createSecureContext({ ca: 'CONTEXT-CA', cert: certs.CLIENT_CERT, key: certs.CLIENT_KEY })
    const req = https.get({ host: 'example.test', path: '/', secureContext, ca: 'REQUEST-CA', cert: 'REQUEST-CERT', key: 'REQUEST-KEY', rejectUnauthorized: false })
    req.on('error', () => {})
    await vi.waitFor(() => expect(secureCalls).toHaveLength(1))
    expect(secureCalls[0]).toEqual({
      host: 'example.test', port: 443, signal: expect.any(AbortSignal),
      ca: ['CONTEXT-CA'], cert: certs.CLIENT_CERT, key: certs.CLIENT_KEY, rejectUnauthorized: false
    })
    req.destroy()
  })

  it('take the context of an agent over the request\'s, as Node merges them', async () => {
    const { secureCalls } = installFakeOrivon()
    const https = await import('../https.js')
    const { createSecureContext } = await import('../../net/tls.js')
    const agent = new https.Agent({ secureContext: createSecureContext({ ca: 'AGENT-CA' }) })
    const req = https.get({ host: 'example.test', path: '/', agent, secureContext: createSecureContext({ ca: 'REQUEST-CA' }) })
    req.on('error', () => {})
    await vi.waitFor(() => expect(secureCalls).toHaveLength(1))
    expect(secureCalls[0]).toMatchObject({ ca: ['AGENT-CA'] })
    req.destroy()
  })

  it('throw Node\'s ERR_TLS_INVALID_CONTEXT from the call for a secureContext that is none', async () => {
    const { secureCalls } = installFakeOrivon()
    const https = await import('../https.js')
    expect(() => https.request({ host: 'example.test', path: '/', secureContext: {} })).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_TLS_INVALID_CONTEXT' }))
    expect(secureCalls).toHaveLength(0)
  })

  it('send a context that trusts its own ca and the built-in roots as one ca list', async () => {
    const { secureCalls } = installFakeOrivon()
    const https = await import('../https.js')
    const { createSecureContext, rootCertificates } = await import('../../net/tls.js')
    const secureContext = createSecureContext({ ca: 'OWN-CA' })
    secureContext.context.addRootCerts()
    const req = https.get({ host: 'example.test', path: '/', secureContext })
    req.on('error', () => {})
    await vi.waitFor(() => expect(secureCalls).toHaveLength(1))
    expect((secureCalls[0] as { ca?: string }).ca).toBe([...rootCertificates, 'OWN-CA'].join('\n'))
    req.destroy()
  })
})
