// What an app's callback or listener throws when `net` runs it from a microtask it queued: Node's uncaught exception
// (`process.on('uncaughtException')`). A page reports a throw of a bare microtask to the window's 'error' event
// alone, so each case holds that the throw left through `process.nextTick`
// (../../tests/support/uncaught-capture.ts's `windowOnly`, ../../uncaught.ts).

import { describe, it } from 'vitest'
import { Server } from '../server.js'
import { Socket } from '../socket.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'

const thrower = (message: string) => (): never => { throw new Error(message) }

describe('server.getConnections', () => {
  it('a callback that throws is the process\'s uncaught exception', async () => {
    const server = new Server(async () => { throw new Error('nothing listens in this test') })
    const capture = await capturing(() => { server.getConnections(thrower('callback threw')) })
    expectUncaught(capture, ['callback threw'])
  })
})

// These two destroy the socket from a microtask. Nothing of the app runs there: the stream emits 'error' and 'close'
// from its own `process.nextTick`, so a listener that throws is already the uncaught exception.
describe('a socket destroyed from a microtask', () => {
  it('by an aborted signal: an \'error\' listener that throws is the process\'s uncaught exception', async () => {
    const socket = new Socket({ signal: AbortSignal.abort() })
    socket.on('error', thrower('error listener threw'))
    const capture = await capturing(() => {})
    expectUncaught(capture, ['error listener threw'])
  })

  it('by connect() to a path: an \'error\' listener that throws is the process\'s uncaught exception', async () => {
    const socket = new Socket()
    // The app's other realms are asked for the path first, so the answer takes a moment.
    const capture = await capturing(async () => {
      await new Promise<void>((resolve) => {
        socket.on('error', () => { resolve(); throw new Error('error listener threw') })
        socket.connect('/run/some.sock')
      })
    })
    expectUncaught(capture, ['error listener threw'])
  })
})
