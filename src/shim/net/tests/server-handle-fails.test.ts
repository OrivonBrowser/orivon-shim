// A listening net.Server whose handle fails: the browser ends its listener abruptly, `revoked` when the permission
// behind it was taken back.
//
// Node 24.22.2, measured on Linux: a listening server whose handle reports a failed accept (the handle's own
// `onconnection`, called by libuv for a real connection, handed the code a failed accept carries, EMFILE):
// - 'error' with `code: 'EMFILE'`, `errno: -24`, `syscall: 'accept'`, message `accept EMFILE`, emitted from that
//   callback. No 'close': `listening` stays true and `address()` answers as before (Node's listener goes on and
//   accepts the next connection), until the app calls close(), which then emits 'close' and calls back with no error.
// - With no 'error' listener the process's 'uncaughtException' listener gets that error; with none of those either,
//   the process prints "Emitted 'error' event on Server instance" and exits with 1.
// - With an 'error' listener that throws, the listener gets the error first, then 'uncaughtException' gets the throw.
// The shim's server does the same with the browser's failure. Its listener cannot go on: the browser ended it, so
// nothing more is accepted, and the port is free again once the app closes the server.

import { describe, expect, it } from 'vitest'
import { Server } from '../server.js'
import { createFakeTcpServer } from '../../tests/support/fake-tcp-server.js'
import { captureUncaught } from '../../tests/support/uncaught-capture.js'

interface NodeShaped extends Error { code?: string, errno?: number, syscall?: string, orivonCode?: string }

async function listening (): Promise<{ server: Server, fake: ReturnType<typeof createFakeTcpServer> }> {
  const fake = createFakeTcpServer({ localAddress: '127.0.0.1', localPort: 8080 })
  const server = new Server(async () => fake.server)
  await new Promise<void>((resolve) => { server.listen(8080, '127.0.0.1', resolve) })
  return { server, fake }
}

describe('a listening net.Server whose handle the browser ends with revoked', () => {
  it('emits \'error\' for the accept, stays listening with its address, and closes only when the app closes it, as Node\'s server does', async () => {
    const { server, fake } = await listening()
    const events: string[] = []
    server.on('close', () => { events.push('close') })
    const failed = new Promise<NodeShaped>((resolve) => { server.on('error', resolve) })
    fake.fail('revoked', 'the grant authorising this listen was withdrawn')
    const error = await failed

    expect(error).toMatchObject({ code: 'revoked', orivonCode: 'revoked', syscall: 'accept' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual([])
    expect(server.listening).toBe(true)
    expect(server.address()).toEqual({ address: '127.0.0.1', port: 8080, family: 'IPv4' })

    const closed = await new Promise<unknown[]>((resolve) => { server.close((...args) => { resolve(args) }) })
    expect(closed).toEqual([])
    expect(events).toEqual(['close'])
    expect(fake.closed()).toBe(true)
    expect(server.listening).toBe(false)
  })

  it('with no \'error\' listener, is the process\'s uncaught exception, never an unhandled rejection', async () => {
    const capture = captureUncaught()
    try {
      const { server, fake } = await listening()
      fake.fail('revoked', 'the grant authorising this listen was withdrawn')
      await capture.settle()
      expect(capture.rejected).toEqual([])
      expect(capture.uncaught).toHaveLength(1)
      expect(capture.uncaught[0]).toMatchObject({ code: 'revoked', syscall: 'accept' })
      expect(server.listening).toBe(true)
      server.close()
    } finally {
      capture.dispose()
    }
  })

  it('with an \'error\' listener that throws, reaches the listener first and then the process', async () => {
    const capture = captureUncaught()
    try {
      const { server, fake } = await listening()
      const seen: string[] = []
      server.on('error', (error: NodeShaped) => { seen.push(error.code ?? ''); throw new Error('listener threw') })
      fake.fail('revoked', 'the grant authorising this listen was withdrawn')
      await capture.settle()
      expect(seen).toEqual(['revoked'])
      expect(capture.rejected).toEqual([])
      expect((capture.uncaught as Error[]).map((error) => error.message)).toEqual(['listener threw'])
      server.close()
    } finally {
      capture.dispose()
    }
  })

  it('carries Node\'s code for a failure the browser names by its platform code, as Node\'s failed accept does', async () => {
    const { server, fake } = await listening()
    const failed = new Promise<NodeShaped>((resolve) => { server.on('error', resolve) })
    fake.fail('internal', 'the listening socket failed', 'EMFILE')
    expect(await failed).toMatchObject({ code: 'EMFILE', errno: -24, syscall: 'accept' })
    expect(server.listening).toBe(true)
    server.close()
  })
})
