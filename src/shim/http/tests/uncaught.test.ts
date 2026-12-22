// What an app's listener or callback throws when `http` runs it from a microtask the shim queued: Node's uncaught
// exception (`process.on('uncaughtException')`), and an 'error' emitted with no listener is the same. A page reports
// a throw of a bare microtask to the window's 'error' event alone, so each case holds that the throw left through
// `process.nextTick` (../../tests/support/uncaught-capture.ts's `windowOnly`, ../../uncaught.ts).

import { describe, expect, it } from 'vitest'
import { Writable } from 'stream'
import { createHttpModule } from '../client.js'
import { OutgoingMessage } from '../outgoing-message.js'
import { Socket } from '../../net/socket.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'

const thrower = (message: string) => (): never => { throw new Error(message) }

/** A response with a head and a body. With no socket it holds what it is given, and neither finishes nor calls back, as Node's does. */
class Message extends OutgoingMessage {
  override _implicitHeader (): void { this._header = 'HTTP/1.1 200 OK\r\n\r\n' }
}

/** A message on a socket that takes every write. */
function connected (): Message {
  const message = new Message()
  message.assignSocket(new Writable({ write: (_chunk, _encoding, done) => { done() } }) as never)
  return message
}

describe('an OutgoingMessage (a response, or a request on the server side)', () => {
  it('end() after end() hands a finished message\'s callback ERR_STREAM_ALREADY_FINISHED inside the call, so what it throws is the caller\'s', async () => {
    const message = connected()
    await capturing(() => { message.end() })
    expect(() => message.end(thrower('end callback threw'))).toThrow('end callback threw')
  })

  it('write() after end() emits \'error\', which with no listener is the uncaught exception', async () => {
    const message = new Message()
    message.end()
    const capture = await capturing(() => { message.write('late') })
    expectUncaught(capture, ['write after end'])
  })

  it('write() after end() reaches an \'error\' listener, and what the listener throws is the uncaught exception', async () => {
    const message = new Message()
    message.end()
    message.on('error', thrower('error listener threw'))
    const capture = await capturing(() => { message.write('late') })
    expectUncaught(capture, ['error listener threw'])
  })

  it('write() of nothing calls its callback, and a callback that throws is the uncaught exception', async () => {
    const message = new Message()
    const capture = await capturing(() => { message.write('', thrower('write callback threw')) })
    expectUncaught(capture, ['write callback threw'])
  })

  it('write() on a destroyed socket calls its callback with ERR_STREAM_DESTROYED, and a callback that throws is the uncaught exception', async () => {
    const message = connected()
    message.socket?.destroy()
    const capture = await capturing(() => { message.write('data', thrower('write callback threw')) })
    expectUncaught(capture, ['write callback threw'])
  })

  it('end() emits \'finish\' once everything is written, and a listener that throws is the uncaught exception', async () => {
    const message = connected()
    message.on('finish', thrower('finish listener threw'))
    const capture = await capturing(() => { message.end() })
    expectUncaught(capture, ['finish listener threw'])
  })

  it('end() then emits \'close\', and a listener that throws is the uncaught exception', async () => {
    const message = connected()
    message.on('close', thrower('close listener threw'))
    const capture = await capturing(() => { message.end() })
    expectUncaught(capture, ['close listener threw'])
  })
})

describe('an http.ClientRequest', () => {
  it('a \'socket\' listener that throws is the process\'s uncaught exception', async () => {
    const fake = createFakeTcpSocket()
    const http = createHttpModule({ connect: async () => fake.socket, defaultPort: 80 })
    const request = http.get({ host: 'example.com', path: '/' })
    request.on('error', () => {})
    request.on('socket', thrower('socket listener threw'))
    const capture = await capturing(() => {})
    expectUncaught(capture, ['socket listener threw'])
    request.destroy()
  })

  it('a socket createConnection returns is announced to a \'socket\' listener the same way', async () => {
    const fake = createFakeTcpSocket()
    const http = createHttpModule({ connect: async () => fake.socket, defaultPort: 80 })
    const request = http.get({
      host: 'example.com',
      path: '/',
      createConnection: () => new Socket().connect({ host: 'relay.example', port: 9 }).on('error', () => {})
    })
    request.on('error', () => {})
    request.on('socket', thrower('socket listener threw'))
    const capture = await capturing(() => {})
    expectUncaught(capture, ['socket listener threw'])
    request.destroy()
  })

  it('abort() emits \'abort\', and a listener that throws is the uncaught exception', async () => {
    const fake = createFakeTcpSocket()
    const http = createHttpModule({ connect: async () => fake.socket, defaultPort: 80 })
    const request = http.get({ host: 'example.com', path: '/' })
    request.on('error', () => {})
    request.on('abort', thrower('abort listener threw'))
    const capture = await capturing(() => { request.abort() })
    expectUncaught(capture, ['abort listener threw'])
  })

  // The request is destroyed from a microtask, and nothing of the app runs there: the stream emits 'error' from its
  // own `process.nextTick`, so a listener that throws is already the uncaught exception.
  it('an aborted signal destroys it, and an \'error\' listener that throws is the uncaught exception', async () => {
    const fake = createFakeTcpSocket()
    const http = createHttpModule({ connect: async () => fake.socket, defaultPort: 80 })
    const request = http.get({ host: 'example.com', path: '/', signal: AbortSignal.abort() })
    request.on('error', thrower('error listener threw'))
    const capture = await capturing(() => {})
    expectUncaught(capture, ['error listener threw'])
  })
})
