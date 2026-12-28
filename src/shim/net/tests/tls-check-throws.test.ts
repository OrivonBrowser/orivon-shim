// A `checkServerIdentity` that throws.
//
// Node 24.22.2, measured on Linux against a local `tls.createServer` (a self-signed certificate for localhost, given
// to the client as `ca`), one process per case, with the default `rejectUnauthorized` and with `false`, and with an
// Error and a string thrown:
// - 'connect' and 'ready' come first. The handshake completes, `checkServerIdentity` runs from `onConnectSecure`, the
//   handshake-done callback of the event loop, and what it threw, as it threw it, is the process's
//   'uncaughtException' (origin 'uncaughtException'). With no listener the process prints it and exits with 1.
// - The socket emits no 'error' and never 'secureConnect'. It is not destroyed: `authorized` is false,
//   `authorizationError` is null, `encrypted` is true, and a byte written before 'secureConnect' reached the server.
// The shim reports it the same way. With a listener, under either `rejectUnauthorized`, the socket stays open and what
// was written before the check is written. With none, where Node's process would end and a page does not, the
// connection closes and no byte leaves. (A check that returns an error, or fails by default, is another
// case: tls-identity-failure.test.ts holds every case to Node's measurements.)

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { captureUncaught } from '../../tests/support/uncaught-capture.js'
import type { Orivon } from '../../../contracts/capability-api.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

function installFakeOrivon (): ReturnType<typeof createFakeTcpSocket> {
  const fake = createFakeTcpSocket({ remotePort: 50002 })
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: { connectSecure: async () => Object.assign(fake.socket, { authorized: true, peerCertificate: { subject: { CN: 'electrum.example' }, raw: new Uint8Array([48, 130, 1]) } }) }
  } as unknown as Orivon
  return fake
}

afterEach(() => { delete (globalThis as GlobalWithOrivon).orivon })

/** What a TLS socket emitted, in order, from its start until the shim has settled it. */
async function watched (options: Record<string, unknown>): Promise<{ events: string[], socket: import('../tls.js').TLSSocket, uncaught: unknown[], rejected: unknown[], windowOnly: unknown[], fake: ReturnType<typeof createFakeTcpSocket> }> {
  const fake = installFakeOrivon()
  const tls = await import('../tls.js')
  const capture = captureUncaught()
  try {
    const socket = tls.connect({ host: 'electrum.example', port: 50002, ...options })
    const events: string[] = []
    for (const name of ['connect', 'ready', 'secureConnect', 'error', 'close']) socket.on(name, () => { events.push(name) })
    socket.write('queued before the handshake')
    await capture.settle()
    await capture.settle()
    return { events, socket, uncaught: capture.uncaught, rejected: capture.rejected, windowOnly: capture.windowOnly, fake }
  } finally {
    capture.dispose()
  }
}

describe('a checkServerIdentity that throws', () => {
  it('is the process\'s uncaught exception, as Node\'s is, and the socket neither errors nor emits \'secureConnect\'', async () => {
    const thrown = new Error('check threw')
    const { events, uncaught, rejected, windowOnly, socket } = await watched({ checkServerIdentity: () => { throw thrown } })
    expect(uncaught).toEqual([thrown])
    expect(rejected).toEqual([])
    expect(windowOnly).toEqual([])
    expect(events).not.toContain('error')
    expect(events).not.toContain('secureConnect')
    expect(socket.authorized).toBe(false)
    expect(socket.authorizationError).toBeNull()
  })

  it('is passed on as thrown, whatever it is', async () => {
    const { uncaught, events } = await watched({ checkServerIdentity: () => { throw 'plain string' } }) // eslint-disable-line @typescript-eslint/only-throw-error
    expect(uncaught).toEqual(['plain string'])
    expect(events).not.toContain('error')
  })

  it('with the default rejectUnauthorized leaves the socket open and connected, and the byte written before the check reaches the peer', async () => {
    const { events, socket, uncaught, fake } = await watched({ checkServerIdentity: () => { throw new Error('check threw') } })
    expect(uncaught).toHaveLength(1)
    expect(events).toEqual(['connect', 'ready'])
    expect(socket.destroyed).toBe(false)
    expect(fake.written.length).toBeGreaterThan(0)
    expect(fake.closed()).toBe(false)
    socket.destroy()
  })

  it('with rejectUnauthorized: false leaves the socket open and connected, as Node\'s is', async () => {
    const { events, socket, uncaught, fake } = await watched({ rejectUnauthorized: false, checkServerIdentity: () => { throw new Error('check threw') } })
    expect(uncaught).toHaveLength(1)
    expect(events).toEqual(['connect', 'ready'])
    expect(socket.destroyed).toBe(false)
    expect(socket.authorized).toBe(false)
    expect(socket.authorizationError).toBeNull()
    expect(fake.written.length).toBeGreaterThan(0)
    socket.destroy()
  })

  it('a check that returns an error still destroys the socket with it, as before', async () => {
    const pin = Object.assign(new Error('fingerprint mismatch'), { code: 'ERR_PIN' })
    const fake = installFakeOrivon()
    const tls = await import('../tls.js')
    const socket = tls.connect({ host: 'electrum.example', port: 50002, checkServerIdentity: () => pin })
    expect(await new Promise((resolve) => { socket.once('error', resolve) })).toBe(pin)
    expect(fake.closed()).toBe(true)
  })
})

describe('a checkServerIdentity that throws where nothing takes uncaught exceptions', () => {
  afterEach(() => { vi.restoreAllMocks() })

  // Vitest listens to the process too, so the count the shim reads is answered here: the app has no listener.
  const unheard = (): void => {
    const count = process.listenerCount.bind(process)
    vi.spyOn(process, 'listenerCount').mockImplementation((event) => event === 'uncaughtException' ? 0 : count(event))
  }

  it.each([true, false])('closes the connection and sends nothing, with rejectUnauthorized %s', async (rejectUnauthorized) => {
    unheard()
    const thrown = new Error('check threw')
    const { events, socket, uncaught, fake } = await watched({ rejectUnauthorized, checkServerIdentity: () => { throw thrown } })
    expect(uncaught).toEqual([thrown])
    expect(events).toEqual(['close'])
    expect([socket.destroyed, socket.authorized]).toEqual([true, false])
    expect(fake.written).toEqual([])
    expect(fake.closed()).toBe(true)
  })
})
