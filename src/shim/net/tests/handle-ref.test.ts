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
  /** Whether nothing holds the child, once what is on its way has settled. */
  idle: () => Promise<boolean>
}

function child (): Child {
  const { port1, port2 } = new MessageChannel()
  serveOrivon(port1, { net: { listen: listenViaRealSocket(), connect: connectViaRealSocket() } })
  const liveness = new Liveness(() => {}, (run) => { setTimeout(run, 0) })
  const orivon = createOrivonClient(port2, liveness) as unknown as { net: { listen: Child['listen'], connect: Child['dial'] } }
  return {
    listen: async (opts) => await orivon.net.listen(opts),
    dial: async (opts) => await orivon.net.connect(opts),
    idle: async () => { await new Promise((resolve) => setTimeout(resolve, 50)); return liveness.idle }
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
    expect(await held.idle()).toBe(false)
    server.unref()
    expect(await held.idle()).toBe(true)
    server.ref()
    expect(await held.idle()).toBe(false)
    server.close()
    expect(await held.idle()).toBe(true)

    const early = child()
    const unrefd = new Server(early.listen).listen(0).unref()
    await listening(unrefd)
    expect(await early.idle()).toBe(true)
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
    expect(await held.idle()).toBe(false)
    dialled.unref()
    expect(await held.idle()).toBe(false)
    accepted?.unref()
    expect(await held.idle()).toBe(true)
    dialled.ref()
    expect(await held.idle()).toBe(false)
    dialled.destroy()
    accepted?.destroy()
    server.close()
    expect(await held.idle()).toBe(true)
  })
})
