// The roots a context on the engine trusts once an app has set its own with `tls.setDefaultCACertificates`: the list,
// and nothing beside it, as Node's. `NODE_EXTRA_CA_CERTS` stands in for the bundled roots here, being loaded with them,
// so that a server of this suite's can chain to one of them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import type * as nodeNet from 'node:net'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from './fixtures/certs.js'

type Shim = typeof import('../../net/tls.js')

let shim: Shim
let server: nodeTls.Server
let port: number

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('NODE_EXTRA_CA_CERTS', 'extra.pem')
  ;(globalThis as { orivon?: unknown }).orivon = {
    fs: { readFileSync: () => new TextEncoder().encode(certs.CA) },
    net: { connect: connectViaRealSocket() }
  } as unknown as Orivon
  shim = await import('../../net/tls.js')
  server = nodeTls.createServer({ key: certs.SERVER_KEY, cert: certs.SERVER_CERT }, (socket) => { socket.end() })
  server.on('tlsClientError', () => {})
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  port = (server.address() as nodeNet.AddressInfo).port
})

afterEach(() => {
  server.close()
  vi.unstubAllEnvs()
  delete (globalThis as { orivon?: unknown }).orivon
})

/** 'trusted', or the code the handshake failed with. `minDHSize` keeps it on the engine. */
async function verdict (): Promise<string> {
  return await new Promise((resolve) => {
    const socket = shim.connect({ port, host: 'localhost', minDHSize: 1024 }, () => { resolve('trusted'); socket.destroy() })
    socket.on('error', (error: Error & { code?: string }) => { resolve(error.code ?? error.message) })
  })
}

describe('the default roots of a context on the engine', () => {
  it('are the bundled and extra ones while the app has set none', async () => {
    expect(await verdict()).toBe('trusted')
  })

  it('are only the app\'s list once it has set one', async () => {
    shim.setDefaultCACertificates([certs.SELF_CERT])
    expect(await verdict()).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE')
    shim.setDefaultCACertificates([certs.CA])
    expect(await verdict()).toBe('trusted')
  })

  it('are none for an empty list', async () => {
    shim.setDefaultCACertificates([])
    expect(await verdict()).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE')
  })
})
