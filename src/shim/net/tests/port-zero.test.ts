// Port 0, where another program holds ports the shim might have picked. The shim picks one only when `address()` is
// read before the port is bound; unread, it asks the browser for port 0, which no other program can take first. Each
// stand-in here refuses every port but 0 as taken.

import { describe, expect, it } from 'vitest'
import { Server } from '../server.js'
import { Socket as DgramSocket } from '../dgram-socket.js'
import { Server as HttpServer, kListen } from '../../http/server.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'

const taken = (): Error => Object.assign(new Error('taken'), { code: 'limit', platformCode: 'EADDRINUSE' })

/** `open` with every chosen port taken, and the ports it was asked for. */
function onlyZero<O extends { port: number }, R> (open: (options: O) => Promise<R>): { open: (options: O) => Promise<R>, asked: number[] } {
  const asked: number[] = []
  return { asked, open: async (options) => { asked.push(options.port); if (options.port !== 0) throw taken(); return await open(options) } }
}

type Listens = Pick<Server, 'listen' | 'address' | 'once' | 'close'>

const outcome = async (server: { once: Server['once'] }): Promise<string> => await new Promise((resolve) => {
  server.once('listening', () => resolve('listening'))
  server.once('error', (error: NodeJS.ErrnoException) => resolve(String(error.code)))
})

describe('a listen on port 0 whose address nobody read', () => {
  const servers: ReadonlyArray<[string, (listen: ReturnType<typeof listenViaRealSocket>) => Listens]> = [
    ['net.Server', (listen) => new Server(listen)],
    ['http.Server, which https.Server is', (listen) => new HttpServer({ [kListen]: listen })]
  ]
  it.each(servers)('asks for port 0: %s', async (_name, make) => {
    const stand = onlyZero(listenViaRealSocket())
    const server = make(stand.open)
    const told = outcome(server)
    server.listen(0)
    expect(await told).toBe('listening')
    expect(stand.asked).toEqual([0])
    server.close()
  })

  it('asks for port 0: a udp socket', async () => {
    const stand = onlyZero(bindViaRealUdp())
    const socket = new DgramSocket(stand.open)
    const told = outcome(socket as never)
    socket.bind(0)
    expect(await told).toBe('listening')
    expect(stand.asked).toEqual([0])
    socket.close()
  })
})

describe('a listen on port 0 whose address was read at once', () => {
  it('keeps the port it told, and says it is taken', async () => {
    const stand = onlyZero(listenViaRealSocket())
    const server = new Server(stand.open)
    const told = outcome(server)
    server.listen(0)
    const early = server.address()?.port
    expect(await told).toBe('EADDRINUSE')
    expect(stand.asked).toEqual([early])
  })
})
