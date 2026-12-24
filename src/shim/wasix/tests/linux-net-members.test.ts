// The newer members of orivon.net as a program meets them (fixtures/linux-net-members.c), against this computer's sockets
// as the second peer, and the same program in a browser without them.

import { createSocket, type Socket as Datagrams } from 'node:dgram'
import { connect, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { memberNet } from './support/member-net.js'
import { type RunOptions, runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const OWN = Object.values(networkInterfaces()).flatMap((list) => list ?? []).find((i) => i.family === 'IPv4' && !i.internal)?.address
const GROUP = '239.7.7.9'

/** Runs one part, telling `onLine` of each line as the program prints it. */
async function run (args: string[], options: Partial<RunOptions> = {}, onLine?: (line: string) => void): Promise<{ stdout: string, code: number | null }> {
  let printed = ''
  let seen = 0
  const result = await runProgram(fixture('linux-net-members'), {
    guestSource,
    args: ['linux-net-members.wasm', ...args],
    ...options,
    stdout: (data) => {
      printed += new TextDecoder().decode(data)
      const lines = printed.split('\n')
      for (; seen < lines.length - 1; seen++) onLine?.(lines[seen] as string)
    }
  })
  return { stdout: printed, code: result.code }
}

const free = async (): Promise<number> => await new Promise((resolve) => {
  const server = createServer()
  server.listen(0, () => {
    const { port } = server.address() as { port: number }
    server.close(() => { resolve(port) })
  })
})

async function listener (port: number): Promise<Datagrams> {
  const socket = createSocket({ type: 'udp4', reuseAddr: true })
  await new Promise<void>((resolve) => socket.bind(port, resolve))
  socket.addMembership(GROUP)
  return socket
}

/**
 * Whether one plain socket of this computer hears another in a group. macOS keeps it back from a program the person has not
 * allowed the local network, says so to nobody, and on a computer of a test service nobody is there to allow it.
 */
async function hearsItself (): Promise<boolean> {
  const port = await free()
  const [one, other] = [await listener(port), createSocket('udp4')]
  const heard = new Promise<boolean>((resolve) => { one.once('message', () => { resolve(true) }); setTimeout(() => { resolve(false) }, 2000) })
  other.on('error', () => {})
  other.send('?', port, GROUP)
  const answer = await heard
  one.close()
  other.close()
  return answer
}

describe.skipIf(OWN === undefined)('a multicast group, with udp.discovery', () => {
  it('hears a datagram another socket of the computer sends and sends one to it', async ({ skip }) => {
    if (process.platform === 'darwin' && !await hearsItself()) skip('no program without the local network permission hears a group here')
    const port = await free()
    const other = await listener(port + 1)
    const heard: string[] = []
    other.on('message', (data) => heard.push(String(data)))
    const sender = createSocket('udp4')
    const result = await run(['group', String(port)], { socketNet: memberNet() }, (line) => {
      if (line === 'joined') sender.send('from outside', port, GROUP)
    })
    expect(result.stdout).toBe('joined\ngot from outside\nsent 16\necho of its own once\n')
    await vi.waitFor(() => { expect(heard).toEqual(['from the program']) })
    sender.close()
    other.close()
  })

  it('answers ENODEV without the grant, and says which member to add', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await run(['group', String(await free())], { socketNet: memberNet({ discovery: false }) })
    expect(result.stdout).toBe('join ENODEV\n')
    expect(said.mock.calls.flat().join(' ')).toContain('net.udp.discovery')
    said.mockRestore()
  })

  it('answers ENODEV in a browser without the member', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await run(['group', String(await free())])
    expect(result.stdout).toBe('join ENODEV\n')
    said.mockRestore()
  })
})

/** A server that reports the peer's port and how the connection ended. */
async function peer (): Promise<{ port: number, seen: Promise<{ from: number, ended: string }>, close: () => void }> {
  let done: (value: { from: number, ended: string }) => void
  const seen = new Promise<{ from: number, ended: string }>((resolve) => { done = resolve })
  const server = createServer((socket) => {
    const from = socket.remotePort as number
    socket.on('data', () => {})
    socket.on('error', (error: NodeJS.ErrnoException) => { done({ from, ended: error.code ?? 'error' }) })
    socket.on('end', () => { done({ from, ended: 'end' }); socket.end() })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, seen, close: () => { server.close() } }
}

describe('a connection from a port of its own', () => {
  it('is seen from that port, and reset by a zero linger', async () => {
    const server = await peer()
    const from = await free()
    const result = await run(['dial', String(server.port), String(from), '1'], { socketNet: memberNet() })
    expect(result.stdout).toBe('from the port asked 1\n')
    expect(await server.seen).toEqual({ from, ended: 'ECONNRESET' })
    server.close()
  })

  it('closes in order without one', async () => {
    const server = await peer()
    const from = await free()
    await run(['dial', String(server.port), String(from), '0'], { socketNet: memberNet() })
    expect(await server.seen).toEqual({ from, ended: 'end' })
    server.close()
  })
})

/** What a client that dials `host` hears, or the code of its failure. */
const ask = async (host: string, port: number): Promise<string> => await new Promise((resolve) => {
  const socket = connect({ host, port })
  socket.on('data', (data) => { resolve(String(data)); socket.destroy() })
  socket.on('error', (error: NodeJS.ErrnoException) => { resolve(error.code ?? 'error') })
})

describe.skipIf(OWN === undefined)('a server on one address', () => {
  it.each([['127.0.0.1', OWN], [OWN, '127.0.0.1']])('on %s is reached there and not at %s', async (bound, other) => {
    const port = await free()
    let asked: Promise<string[]> | undefined
    await run(['serve', bound as string, String(port)], { socketNet: memberNet() }, (line) => {
      if (line === 'listening') asked = (async () => [await ask(other as string, port), await ask(bound as string, port)])()
    })
    expect(await asked).toEqual(['ECONNREFUSED', bound])
  })
})

describe('a server on the one address a program is shown where the browser tells none', () => {
  it('is on every address, since the computer has no such one', async () => {
    const port = await free()
    let asked: Promise<string> | undefined
    await run(['serve', '10.213.77.2', String(port)], { socketNet: { ...memberNet(), localAddresses: async () => [] } as ReturnType<typeof memberNet> }, (line) => {
      if (line === 'listening') asked = ask('127.0.0.1', port)
    })
    // What the accepted connection says of its own end: where it really came in.
    expect(await asked).toBe('127.0.0.1')
  })
})
