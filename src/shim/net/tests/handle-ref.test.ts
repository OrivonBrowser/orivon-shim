// `ref()` and `unref()` of a server and a socket, as a forked child counts them: what holds it running, beside the
// programs Node ends and keeps.

import { describe, expect, it } from 'vitest'
import { Server } from '../server.js'
import { Socket, kDial } from '../socket.js'
import { Liveness } from '../../worker/liveness.js'
import { createOrivonClient } from '../../worker/orivon-client.js'
import { serveOrivon } from '../../worker/orivon-server.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'

const { spawnSync } = process.getBuiltinModule('node:child_process')

/** Whether `node` ends a program of this source by itself. */
const nodeEnds = (source: string): boolean => spawnSync(process.execPath, ['-e', source], { timeout: 4000 }).status === 0

interface Child {
  readonly listen: ReturnType<typeof listenViaRealSocket>
  readonly dial: ReturnType<typeof connectViaRealSocket>
  /** Whether something still holds the child after a number of turns, in which what was on its way has had its say. */
  held: () => Promise<boolean>
  /** Resolves when nothing holds the child. It waits for that, however long the machine takes to close a socket. */
  released: () => Promise<void>
}

function child (): Child {
  const { port1, port2 } = new MessageChannel()
  serveOrivon(port1, { net: { listen: listenViaRealSocket(), connect: connectViaRealSocket() } })
  const liveness = new Liveness(() => {}, (run) => { setTimeout(run, 0) })
  const orivon = createOrivonClient(port2, liveness) as unknown as { net: { listen: Child['listen'], connect: Child['dial'] } }
  return {
    listen: async (opts) => await orivon.net.listen(opts),
    dial: async (opts) => await orivon.net.connect(opts),
    held: async () => {
      for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve))
      return !liveness.idle
    },
    released: async () => { await expect.poll(() => liveness.idle, { timeout: 30_000 }).toBe(true) }
  }
}

const listening = async (server: Server): Promise<void> => await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject) })
const connected = async (socket: Socket): Promise<void> => await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })

describe('what holds a child', () => {
  it('a listening server, unless it is unref\'d, before or after it listens', async () => {
    expect(nodeEnds("require('net').createServer().listen(0)")).toBe(false)
    expect(nodeEnds("require('net').createServer().listen(0).unref()")).toBe(true)
    expect(nodeEnds("require('net').createServer().listen(0).unref().ref()")).toBe(false)

    const held = child()
    const server = new Server(held.listen).listen(0)
    await listening(server)
    expect(await held.held()).toBe(true)
    server.unref()
    await held.released()
    server.ref()
    expect(await held.held()).toBe(true)
    server.close()
    await held.released()

    const early = child()
    const unrefd = new Server(early.listen).listen(0).unref()
    await listening(unrefd)
    await early.released()
    unrefd.close()
  })

  it('a connected socket, unless it is unref\'d; a closed server with one open holds nothing of its own', async () => {
    const program = "const n=require('net'); const s=n.createServer(c=>{c.unref()}); s.listen(0,()=>{const c=n.connect(s.address().port,'127.0.0.1',()=>{s.unref()"
    expect(nodeEnds(`${program};c.unref()})})`)).toBe(true)
    expect(nodeEnds(`${program}})})`)).toBe(false)

    const held = child()
    let accepted: Socket | undefined
    const server = new Server(held.listen, {}, (socket) => { accepted = socket }).listen(0)
    await listening(server)
    const dialled = new Socket({ [kDial]: held.dial })
    dialled.connect((server.address() as { port: number }).port, '127.0.0.1')
    await connected(dialled)
    await expect.poll(() => accepted).toBeDefined()
    server.unref()
    expect(await held.held()).toBe(true)
    dialled.unref()
    expect(await held.held()).toBe(true)
    accepted?.unref()
    await held.released()
    dialled.ref()
    expect(await held.held()).toBe(true)
    dialled.destroy()
    accepted?.destroy()
    server.close()
    await held.released()
  })
})
