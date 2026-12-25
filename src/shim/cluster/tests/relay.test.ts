// A port two workers share, over real loopback connections: the primary listens, and each connection is carried to one
// worker, which answers it as a net.Server of its own would. Workers are Workers of the in-process stand-in, each with
// a copy of the shim's modules of its own, as a real Worker has.

import { createHash } from 'node:crypto'
import { connect, createServer as createRealServer, type Socket } from 'node:net'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { TcpSocket } from '../../../contracts/handles.js'
import type { Socket as ShimSocket } from '../../net/socket.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { RELAY_WINDOW } from '../relay-link.js'
import { createPrimary, type PrimaryCluster } from '../primary.js'
import { installPage, primaryProcess, until, workerModule } from './support/realm.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

let page: ReturnType<typeof installPage>
const clients: Socket[] = []
const closers: Array<() => void> = []
beforeEach(() => { page = installPage() })
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy()
  for (const close of closers.splice(0)) close()
  page.dispose()
})

/** The worker module of these tests: answers each line with the worker's id in front of it. */
function echoWorker (path: string): void {
  workerModule(path, ({ cluster, net, scope }) => {
    const mine = cluster.createCluster(scope.process as never) as unknown as { _setupWorker (): void, worker: { id: number } }
    mine._setupWorker()
    const id = mine.worker.id
    net.createServer((socket: ShimSocket) => {
      socket.on('error', () => {})
      socket.on('data', (chunk: Buffer) => { socket.write(`w${id}:${chunk.toString()}`) })
      socket.on('end', () => { socket.end() })
    }).listen(0)
  })
}

/** Forks `count` workers and waits until each listens; the port the primary shares. */
async function startCluster (count: number, primary: PrimaryCluster = createPrimary(primaryProcess(['node', '/server.js']))): Promise<{ primary: PrimaryCluster, port: number }> {
  let heard = 0
  let port = 0
  primary.on('listening', (_worker: unknown, address: { port: number }) => { heard++; port = address.port })
  for (let at = 0; at < count; at++) primary.fork()
  await until(() => heard === count)
  closers.push(() => { for (const worker of Object.values(primary.workers)) worker.kill() })
  return { primary, port }
}

interface Client { readonly socket: Socket, readonly received: () => string, readonly closed: Promise<void>, readonly localPort: number }

async function open (port: number): Promise<Client> {
  const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true })
  clients.push(socket)
  let text = ''
  socket.setEncoding('utf8')
  socket.on('data', (data: string) => { text += data })
  const closed = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
  socket.on('error', () => {})
  // The half of a connection the server closed is closed here too, so the connection ends.
  socket.on('end', () => { socket.end() })
  await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  return { socket, received: () => text, closed, localPort: socket.localPort ?? 0 }
}

async function exchange (port: number, line: string): Promise<string> {
  const client = await open(port)
  client.socket.end(line)
  await client.closed
  return client.received()
}

/** What `payload` comes back as when a client sends all of it, ends its side and reads until the connection closes; `failed` where that was no clean end. */
async function echoed (port: number, payload: Buffer): Promise<{ size: number, sha256: string, failed?: string }> {
  const client = connect({ port, host: '127.0.0.1', allowHalfOpen: true })
  clients.push(client)
  const hash = createHash('sha256')
  let size = 0
  let failed: string | undefined
  client.on('data', (chunk: Buffer) => { hash.update(chunk); size += chunk.length })
  client.on('error', (error: NodeJS.ErrnoException) => { failed = error.code ?? error.message })
  const done = new Promise<void>((resolve) => { client.once('close', () => { resolve() }) })
  client.end(payload)
  await done
  return { size, sha256: hash.digest('hex'), ...(failed === undefined ? {} : { failed }) }
}

/** Bytes whose every four hold their own position, so a piece lost or moved is told from one that is not. */
function counted (length: number): Buffer {
  const payload = Buffer.alloc(length)
  for (let at = 0; at < payload.length; at += 4) payload.writeUInt32LE((at / 4) >>> 0, at)
  return payload
}

/** A worker module that sends back what it reads, and ends when the client's side ends. */
function pipeWorker (path: string): void {
  workerModule(path, ({ cluster, net, scope }) => {
    const mine = cluster.createCluster(scope.process as never) as unknown as { _setupWorker (): void }
    mine._setupWorker()
    net.createServer((socket: ShimSocket) => { socket.on('error', () => {}); socket.pipe(socket) }).listen(0)
  })
}

/** The socket as the primary has it, every write waiting `ms` first: a connection whose client is slow to read. */
function slowWrites (socket: TcpSocket, ms: number): TcpSocket {
  const inner = socket.writable.getWriter()
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => { await new Promise((resolve) => setTimeout(resolve, ms)); await inner.write(chunk) },
    close: async () => { await inner.close() },
    abort: async (reason) => { await inner.abort(reason) }
  })
  return { ...socket, writable }
}

/** The page's `listen`, as `installPage` stubs it, but each connection it accepts is `slowWrites`. */
function listenSlowly (ms: number): void {
  const listen = listenViaRealSocket()
  vi.stubGlobal('orivon', { net: { listen: async (options: { port: number, scope: 'local' | 'network' }) => {
    const server = await listen(options)
    const reader = server.connections.getReader()
    const connections = new ReadableStream<TcpSocket>({
      pull: async (controller) => {
        const next = await reader.read()
        if (next.done) controller.close()
        else controller.enqueue(slowWrites(next.value, ms))
      },
      cancel: async (reason) => { await reader.cancel(reason) }
    }, new CountQueuingStrategy({ highWaterMark: 0 }))
    return { ...server, connections }
  } } } as unknown as Orivon)
}

describe.skipIf(!hasJspi)('two workers on one port', () => {
  it('answer fifty connections, each from one worker and in the order the client wrote', async () => {
    echoWorker('/server.js')
    const { port } = await startCluster(2)
    const answers: string[] = []
    for (let at = 0; at < 50; at++) answers.push(await exchange(port, `ping ${at}`))
    answers.forEach((answer, at) => { expect(answer).toMatch(new RegExp(`^w[12]:ping ${at}$`)) })
  })

  it('take turns in round robin: one connection after another goes to the next worker', async () => {
    echoWorker('/server.js')
    const { port } = await startCluster(2)
    const served: string[] = []
    for (let at = 0; at < 20; at++) served.push((await exchange(port, 'who')).slice(0, 2))
    expect(served.filter((id) => id === 'w1')).toHaveLength(10)
    expect(served.filter((id) => id === 'w2')).toHaveLength(10)
    served.forEach((id, at) => { if (at > 0) expect(id).not.toBe(served[at - 1]) })
  })

  it('go to the worker holding the fewest connections when the policy is SCHED_NONE', async () => {
    echoWorker('/server.js')
    const primary = createPrimary(primaryProcess(['node', '/server.js'], { NODE_CLUSTER_SCHED_POLICY: 'none' }))
    expect(primary.schedulingPolicy).toBe(1)
    const { port } = await startCluster(2, primary)
    const held: Client[] = []
    const served: string[] = []
    for (let at = 0; at < 6; at++) {
      const client = await open(port)
      client.socket.write('hold')
      await until(() => client.received() !== '')
      served.push(client.received().slice(0, 2))
      held.push(client)
    }
    expect(served.filter((id) => id === 'w1')).toHaveLength(3)
    expect(served.filter((id) => id === 'w2')).toHaveLength(3)
    // A connection that ends gives its place back: the next one goes to that worker.
    const first = held[0] as Client
    const worker = first.received().slice(0, 2)
    first.socket.end()
    await first.closed
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await exchange(port, 'again')).slice(0, 2)).toBe(worker)
  })

  it('carry megabytes both ways, in order and whole, with a slow reader holding the writer back', async () => {
    pipeWorker('/pipe.js')
    const primary = createPrimary(primaryProcess(['node', '/pipe.js']))
    const { port } = await startCluster(2, primary)
    const payload = counted(3 * 1024 * 1024)
    const back = await echoed(port, payload)
    expect(back).toEqual({ size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') })
  }, 60_000)

  it('give the client every byte a worker wrote before it closed, whatever the primary\'s socket still has to send', async () => {
    // The worker closes the moment its last byte is on the link; the primary's socket is still writing the window of bytes behind it.
    pipeWorker('/pipe.js')
    listenSlowly(4)
    const { port } = await startCluster(1, createPrimary(primaryProcess(['node', '/pipe.js'])))
    const payload = counted(1024 * 1024)
    const back = await echoed(port, payload)
    expect(back).toEqual({ size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') })
  }, 60_000)

  it('give a worker every byte the client sent, where the worker ends its own side first and reads slowly', async () => {
    let size = 0
    let ended = false
    workerModule('/server.js', ({ cluster, net, scope }) => {
      const mine = cluster.createCluster(scope.process as never) as unknown as { _setupWorker (): void }
      mine._setupWorker()
      net.createServer({ allowHalfOpen: true }, (socket: ShimSocket) => {
        socket.on('error', () => {})
        socket.on('data', (chunk: Buffer) => { size += chunk.length })
        // Nothing is read until the client has sent all it can: the last of it waits for room in the primary.
        socket.pause()
        setTimeout(() => { socket.resume() }, 300)
        socket.on('end', () => { ended = true })
        socket.end('hello')
      }).listen(0)
    })
    const { port } = await startCluster(1)
    const payload = counted(RELAY_WINDOW + 16 * 1024)
    expect(await echoed(port, payload)).toEqual({ size: 5, sha256: createHash('sha256').update('hello').digest('hex') })
    await until(() => ended, 30_000)
    expect(size).toBe(payload.length)
  }, 60_000)

  // A socket let go with bytes unread resets the connection, which the client may see after the last byte. Windows drops what
  // the client has not read then, under Node too.
  it.skipIf(process.platform === 'win32')('give the client every byte of a reply the worker closed behind, while the client is still sending', async () => {
    const reply = counted(384 * 1024)
    workerModule('/server.js', ({ cluster, net, scope }) => {
      const mine = cluster.createCluster(scope.process as never) as unknown as { _setupWorker (): void }
      mine._setupWorker()
      net.createServer((socket: ShimSocket) => {
        socket.on('error', () => {})
        socket.once('data', () => { socket.pause(); socket.end(reply, () => { socket.destroy() }) })
      }).listen(0)
    })
    listenSlowly(200)
    const { port } = await startCluster(1)
    const back = await echoed(port, counted(2 * 1024 * 1024))
    expect(back.size).toBe(reply.length)
  }, 60_000)

  it('see the client\'s address as the socket\'s remote address', async () => {
    workerModule('/server.js', ({ cluster, net, scope }) => {
      const mine = cluster.createCluster(scope.process as never) as unknown as { _setupWorker (): void }
      mine._setupWorker()
      net.createServer((socket: ShimSocket) => { socket.on('error', () => {}); socket.end(`${String(socket.remoteAddress)}:${String(socket.remotePort)}:${String(socket.remoteFamily)}`) }).listen(0)
    })
    const { port } = await startCluster(1)
    const client = await open(port)
    await client.closed
    expect(client.received()).toBe(`127.0.0.1:${String(client.localPort)}:IPv4`)
  })

  it('end a connection when the client half-closes: the worker sees the end and may still answer', async () => {
    workerModule('/server.js', ({ cluster, net, scope }) => {
      const mine = cluster.createCluster(scope.process as never) as unknown as { _setupWorker (): void }
      mine._setupWorker()
      net.createServer({ allowHalfOpen: true }, (socket: ShimSocket) => {
        let text = ''
        socket.on('error', () => {})
        socket.on('data', (chunk: Buffer) => { text += chunk.toString() })
        socket.on('end', () => { socket.end(`got ${text}`) })
      }).listen(0)
    })
    const { port } = await startCluster(1)
    expect(await exchange(port, 'all of it')).toBe('got all of it')
  })

  it('lose a worker mid-connection: its clients are closed, the others go on, and the dead worker is gone', async () => {
    echoWorker('/server.js')
    const { primary, port } = await startCluster(2)
    const victim = await open(port)
    victim.socket.write('hold')
    await until(() => victim.received() !== '')
    const dead = Number(victim.received().slice(1, 2))
    const survivor = dead === 1 ? 2 : 1
    const exited = new Promise<void>((resolve) => { primary.once('exit', () => { resolve() }) })
    primary.workers[String(dead)]?.kill()
    await exited
    await victim.closed
    expect(Object.keys(primary.workers)).toEqual([String(survivor)])
    for (let at = 0; at < 5; at++) expect((await exchange(port, 'again')).slice(0, 2)).toBe(`w${survivor}`)
  })

  it('stop listening when the last worker disconnects, and say so to cluster.disconnect', async () => {
    echoWorker('/server.js')
    const { primary, port } = await startCluster(2)
    expect(await exchange(port, 'hello')).toMatch(/^w[12]:hello$/)
    const disconnected = new Promise<void>((resolve) => { primary.disconnect(() => { resolve() }) })
    await disconnected
    expect(Object.keys(primary.workers)).toEqual([])
    await until(() => Object.values(primary.workers).length === 0)
    const refused = await new Promise<string>((resolve) => {
      const probe = connect({ port, host: '127.0.0.1' })
      probe.once('error', (error: NodeJS.ErrnoException) => { resolve(String(error.code)) })
      probe.once('connect', () => { probe.destroy(); resolve('connected') })
    })
    expect(refused).toBe('ECONNREFUSED')
  })

  it('report a port that is taken as the error EADDRINUSE on the worker\'s server', async () => {
    const held = createRealServer()
    await new Promise<void>((resolve) => { held.listen(0, '127.0.0.1', resolve) })
    closers.push(() => { held.close() })
    const taken = (held.address() as { port: number }).port
    const errors: string[] = []
    workerModule('/server.js', ({ cluster, net, scope }) => {
      const mine = cluster.createCluster(scope.process as never) as unknown as { _setupWorker (): void }
      mine._setupWorker()
      net.createServer().on('error', (error: NodeJS.ErrnoException) => { errors.push(`${String(error.code)} ${error.syscall ?? ''}`.trim()) }).listen(taken, '127.0.0.1')
    })
    const primary = createPrimary(primaryProcess(['node', '/server.js']))
    closers.push(() => { for (const worker of Object.values(primary.workers)) worker.kill() })
    primary.fork()
    await until(() => errors.length === 1)
    expect(errors).toEqual(['EADDRINUSE listen'])
  })
})
