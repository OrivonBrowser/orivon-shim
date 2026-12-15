// A TLS client whose certificate check fails: which events, in which order, whether the socket stays open, and
// whether a byte written before the check reaches the server.
//
// Node 24.22.2, measured on Linux against a local `tls.createServer` (a self-signed certificate for localhost, given
// to the client as `ca` unless the case says otherwise), one process per case, the default `rejectUnauthorized`, and a
// byte written the moment `tls.connect()` returned:
//
// - A `checkServerIdentity` that throws: 'connect', 'ready'. The throw is the process's 'uncaughtException'. No
//   'error', no 'secureConnect', no 'close'. The socket is not destroyed (`authorized` false, `authorizationError`
//   null), and the byte written before the check reached the server, as did one written after it.
// - A `checkServerIdentity` that returns an Error: 'connect', 'ready', then 'error' with that Error, then 'close'.
//   Destroyed; the server saw no byte (it saw a reset); `authorizationError` is the error's `code`, or its message.
// - The default check failing (the certificate has no altname for the address): 'connect', 'ready', 'error' with
//   code ERR_TLS_CERT_ALTNAME_INVALID, 'close'; destroyed; no byte reached the server.
// - A chain Node does not trust (no `ca`): 'connect', 'ready', 'error' with code DEPTH_ZERO_SELF_SIGNED_CERT, 'close';
//   the app's `checkServerIdentity`, if it gave one, is never called.
// - A check that passes: 'connect', 'ready', 'secureConnect', and the byte reaches the server.
//
// The shim's handshake runs in the broker and its verdict comes before any byte is written, so a write made before it
// waits for it. 'connect' and 'ready' are emitted once the handshake is over, for a verdict that fails as for one that
// holds, since Node's TCP connection was made in each.

import { afterEach, describe, expect, it } from 'vitest'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { captureUncaught } from '../../tests/support/uncaught-capture.js'
import type { Orivon } from '../../../contracts/capability-api.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const CERT = { subject: { CN: 'localhost' }, issuer: { CN: 'localhost' }, raw: new Uint8Array([48, 130, 1]) }

afterEach(() => { delete (globalThis as GlobalWithOrivon).orivon })

interface Outcome {
  readonly events: string[]
  readonly socket: import('../tls.js').TLSSocket
  readonly fake: ReturnType<typeof createFakeTcpSocket>
  readonly uncaught: unknown[]
  readonly errors: unknown[]
  readonly early: Array<Error | null | undefined>
}

/** What the broker answers: a handshake that completed with these facts, or a refusal with this platform code. */
type Broker = { handshake: Record<string, unknown> } | { refusal: string }

async function watched (broker: Broker, options: Record<string, unknown> = {}): Promise<Outcome> {
  const fake = createFakeTcpSocket({ remotePort: 50002 })
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      connectSecure: async () => {
        if ('refusal' in broker) throw Object.assign(new Error('the secure connection failed'), { name: 'OrivonError', code: 'unreachable', platformCode: broker.refusal })
        return Object.assign(fake.socket, { authorized: true, peerCertificate: CERT, ...broker.handshake })
      }
    }
  } as unknown as Orivon
  const tls = await import('../tls.js')
  const capture = captureUncaught()
  try {
    const socket = tls.connect({ host: 'localhost', port: 50002, ...options })
    const events: string[] = []
    const errors: unknown[] = []
    for (const name of ['connect', 'ready', 'secureConnect', 'error', 'close']) socket.on(name, (argument: unknown) => { events.push(name); if (name === 'error') errors.push(argument) })
    const early: Array<Error | null | undefined> = []
    socket.write('early', (error) => { early.push(error) })
    await capture.settle()
    await capture.settle()
    return { events, socket, fake, uncaught: capture.uncaught, errors, early }
  } finally {
    capture.dispose()
  }
}

const bytes = (fake: ReturnType<typeof createFakeTcpSocket>): string => fake.written.map((chunk) => new TextDecoder().decode(chunk)).join('')

describe('a checkServerIdentity that throws, under the default rejectUnauthorized', () => {
  const thrown = new Error('identity check threw')

  it('is the process\'s uncaught exception, and the socket has connected and is ready, with no error, no secureConnect and no close', async () => {
    const { events, uncaught } = await watched({ handshake: {} }, { checkServerIdentity: () => { throw thrown } })
    expect(uncaught).toEqual([thrown])
    expect(events).toEqual(['connect', 'ready'])
  })

  it('leaves the socket open, unauthorized, with no authorization error', async () => {
    const { socket } = await watched({ handshake: {} }, { checkServerIdentity: () => { throw thrown } })
    expect([socket.destroyed, socket.authorized, socket.authorizationError]).toEqual([false, false, null])
    socket.destroy()
  })

  it('lets the byte written before the check reach the server, and one written after it', async () => {
    const { socket, fake } = await watched({ handshake: {} }, { checkServerIdentity: () => { throw thrown } })
    expect(bytes(fake)).toBe('early')
    socket.write('late')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(bytes(fake)).toBe('earlylate')
    socket.destroy()
  })
})

describe('a checkServerIdentity that returns an Error, under the default rejectUnauthorized', () => {
  const pin = Object.assign(new Error('fingerprint mismatch'), { code: 'ERR_PIN' })

  it('emits connect and ready, then error with that Error, then close', async () => {
    const { events, errors } = await watched({ handshake: {} }, { checkServerIdentity: () => pin })
    expect(events).toEqual(['connect', 'ready', 'error', 'close'])
    expect(errors).toEqual([pin])
  })

  it('destroys the socket, records the error as the authorization error, and sends no byte', async () => {
    const { socket, fake, uncaught } = await watched({ handshake: {} }, { checkServerIdentity: () => pin })
    expect([socket.destroyed, socket.authorized, socket.authorizationError]).toEqual([true, false, 'ERR_PIN'])
    expect(bytes(fake)).toBe('')
    expect(fake.closed()).toBe(true)
    expect(uncaught).toEqual([])
  })

  it('gives the error\'s message as the authorization error when it has no code, as Node does', async () => {
    const { socket } = await watched({ handshake: {} }, { checkServerIdentity: () => new Error('no code on this one') })
    expect(socket.authorizationError).toBe('no code on this one')
  })

  it('answers a write made after it with an error, as a destroyed socket does', async () => {
    const { socket } = await watched({ handshake: {} }, { checkServerIdentity: () => pin })
    const after = await new Promise<Error | null | undefined>((resolve) => { socket.write('late', (error) => { resolve(error) }) })
    expect(after).toBeInstanceOf(Error)
  })
})

describe('the default check failing', () => {
  it('emits connect and ready, then error with ERR_TLS_CERT_ALTNAME_INVALID, then close, and sends no byte', async () => {
    const { events, errors, socket, fake } = await watched({ refusal: 'ERR_TLS_CERT_ALTNAME_INVALID' })
    expect(events).toEqual(['connect', 'ready', 'error', 'close'])
    expect(errors).toMatchObject([{ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }])
    expect([socket.destroyed, socket.authorizationError]).toEqual([true, 'ERR_TLS_CERT_ALTNAME_INVALID'])
    expect(bytes(fake)).toBe('')
  })

  it('is the same for a chain the broker does not trust, and the app\'s own check is never called', async () => {
    let called = false
    const { events, errors, socket } = await watched({ refusal: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, { checkServerIdentity: () => { called = true; return undefined } })
    expect(events).toEqual(['connect', 'ready', 'error', 'close'])
    expect(errors).toMatchObject([{ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' }])
    expect([socket.destroyed, socket.authorizationError, called]).toEqual([true, 'DEPTH_ZERO_SELF_SIGNED_CERT', false])
  })

  it('an address nobody can reach is still a plain connection error, with no connect and no ready', async () => {
    const { events, errors } = await watched({ refusal: 'ECONNREFUSED' })
    expect(events).toEqual(['error', 'close'])
    expect(errors).toMatchObject([{ code: 'ECONNREFUSED' }])
  })
})

describe('a check that passes', () => {
  it('emits connect, ready and secureConnect, and the byte written before reaches the server', async () => {
    const { events, socket, fake } = await watched({ handshake: {} }, { checkServerIdentity: () => undefined })
    expect(events).toEqual(['connect', 'ready', 'secureConnect'])
    expect([socket.authorized, socket.authorizationError]).toEqual([true, null])
    expect(bytes(fake)).toBe('early')
    socket.destroy()
  })
})
