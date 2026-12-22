// Reference: Node on Linux.
// `listen(path)` and `connect(path)`: Unix sockets and pipe names inside the app, run beside Node on the same case.
// Node's answers come from real sockets in a temporary folder, the shim's from the app's files over a real folder
// (tests/support/real-disk-fs.ts), with the virtual root as the working directory.

import nodeFs from 'node:fs'
import * as nodeNet from 'node:net'
import nodeHttp from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { SOCKET_MARK } from '../../fs/socket-entries.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Net = typeof import('../net.js')
type Coded = Error & { code?: string, errno?: number, syscall?: string, address?: string, port?: number }

let disk: RealDiskFs
let nodeDir: string
let net: Net
let fs: typeof import('../../fs/fs.js')
let http: typeof import('../../http/http.js')

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

beforeEach(async () => {
  disk = await createRealDiskFs()
  nodeDir = nodeFs.mkdtempSync(join(tmpdir(), 'ls-'))
  ;(globalThis as GlobalWithOrivon).orivon = { fs: disk.orivon.fs } as unknown as Orivon
  vi.spyOn(process, 'cwd').mockReturnValue('/orivon/app')
  net = await import('../net.js')
  fs = await import('../../fs/fs.js')
  http = await import('../../http/http.js')
// The shim's fs and http are loaded afresh for each case, which on a loaded machine takes longer than the default.
}, 60_000)

afterEach(async () => {
  vi.restoreAllMocks()
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  nodeFs.rmSync(nodeDir, { recursive: true, force: true })
  await disk.cleanup()
})

interface Side { readonly net: typeof nodeNet, readonly at: (name: string) => string }
const real = (): Side => ({ net: nodeNet, at: (name) => join(nodeDir, name) })
const shimmed = (): Side => ({ net: net as unknown as typeof nodeNet, at: (name) => name })

async function listening (side: Side, path: unknown, onConnection?: (socket: nodeNet.Socket) => void): Promise<nodeNet.Server> {
  const server = side.net.createServer(onConnection)
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path as string, resolve) })
  return server
}

const closed = async (server: nodeNet.Server): Promise<void> => { await new Promise<void>((resolve) => { server.close(() => resolve()) }) }

/** A failed listen or connect as Node words it, with the folder taken out of the path. */
function shape (error: Coded, root: string): unknown {
  const text = (value: string | undefined): string | undefined => value?.replaceAll(`${root}/`, '')
  return { code: error.code, errno: error.errno, syscall: error.syscall, address: text(error.address), port: error.port, message: text(error.message) }
}

async function listenFails (side: Side, path: string): Promise<Coded> {
  const server = side.net.createServer()
  return await new Promise((resolve) => { server.once('error', resolve as (error: Error) => void); server.listen(side.at(path)) })
}

async function connectFails (side: Side, path: string): Promise<Coded> {
  const socket = side.net.connect(side.at(path))
  return await new Promise((resolve) => { socket.once('error', resolve as (error: Error) => void) })
}

describe('a local server and its clients', () => {
  it('connects a client made in the turn of the listen, as Node does', async () => {
    nodeFs.mkdirSync(real().at('d'))
    await fs.promises.mkdir('d')
    const told = async (side: Side, path: string): Promise<string[]> => {
      const seen: string[] = []
      const server = side.net.createServer((socket) => socket.end('hi'))
      server.listen(side.at(path), () => seen.push('listening'))
      const client = side.net.connect(side.at(path), () => seen.push('connect'))
      await new Promise<void>((resolve) => {
        client.on('error', (error: Coded) => { seen.push(error.code as string); resolve() })
        client.on('data', (data) => seen.push(String(data)))
        client.on('close', () => resolve())
      })
      await closed(server)
      return seen
    }
    for (const path of ['d/turn.sock', 'turn.sock']) {
      const node = await told(real(), path)
      expect(node).toEqual(['listening', 'connect', 'hi'])
      expect(await told(shimmed(), path)).toEqual(node)
    }
    const pipe = '\\\\.\\pipe\\turn'
    expect(await told({ net: shimmed().net, at: (name) => name }, pipe)).toEqual(['listening', 'connect', 'hi'])
  })

  it('finds nothing at a server closed in the turn before the connect, listening or not yet, as Node does', async () => {
    const tried = async (side: Side, bound: boolean): Promise<string> => {
      const server = side.net.createServer()
      if (bound) await new Promise<void>((resolve) => server.listen(side.at('late.sock'), resolve))
      else server.listen(side.at('late.sock'))
      server.close()
      const client = side.net.connect(side.at('late.sock'))
      return await new Promise<string>((resolve) => {
        client.on('error', (error: Coded) => resolve(error.code as string))
        client.on('connect', () => resolve('connect'))
      })
    }
    for (const bound of [true, false]) {
      const node = await tried(real(), bound)
      expect(node).toBe('ENOENT')
      expect(await tried(shimmed(), bound)).toBe(node)
    }
  })

  it('answers address() with the path, leaves a socket entry at it and removes it on close, as Node does', async () => {
    // In a folder: orivon.fs does not list the app's root itself.
    nodeFs.mkdirSync(real().at('d'))
    await fs.promises.mkdir('d')
    const node = await listening(real(), real().at('d/a.sock'))
    const mine = await listening(shimmed(), 'd/a.sock')
    expect(node.address()).toBe(real().at('d/a.sock'))
    expect(mine.address()).toBe('d/a.sock')

    const nodeStat = nodeFs.statSync(real().at('d/a.sock'))
    const mineStat = await fs.promises.stat('d/a.sock')
    expect([mineStat.isSocket(), mineStat.isFile(), mineStat.size]).toEqual([nodeStat.isSocket(), nodeStat.isFile(), nodeStat.size])
    const [entry] = await fs.promises.readdir('d', { withFileTypes: true })
    expect([entry?.name, entry?.isSocket(), entry?.isFile()]).toEqual(['a.sock', true, false])
    expect((await fs.promises.lstat('d/a.sock')).isSocket()).toBe(true)

    await closed(node)
    await closed(mine)
    expect(nodeFs.existsSync(real().at('d/a.sock'))).toBe(false)
    await expect(fs.promises.stat('d/a.sock')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('carries bytes both ways, ends both sides and names no address at either end, as Node does', async () => {
    const exchange = async (side: Side): Promise<unknown[]> => {
      const seen: unknown[] = []
      const server = await listening(side, side.at('b.sock'), (socket) => {
        seen.push(['server', socket.remoteAddress, socket.localAddress, socket.address()])
        socket.on('data', (data) => { socket.end(`echo ${String(data)}`) })
        socket.on('end', () => seen.push('server end'))
      })
      const client = side.net.connect(side.at('b.sock'), () => {
        seen.push(['connect', client.remoteAddress, client.remotePort, client.localPort, client.address(), client.pending])
        client.write('hi')
      })
      let text = ''
      client.on('data', (data) => { text += String(data) })
      await new Promise<void>((resolve) => { client.once('close', () => resolve()) })
      await sleep(20)
      await closed(server)
      seen.push(text)
      return seen.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    }
    expect(await exchange(shimmed())).toEqual(await exchange(real()))
  })

  it.each([
    ['a path in use', 'listen', 'taken.sock'],
    ['an ordinary file at the path', 'listen', 'plain'],
    ['a folder that is missing', 'listen', 'no-such-folder/x.sock'],
    ['a path longer than a socket address holds', 'listen', 'x'.repeat(120)],
    ['a path with nothing at it', 'connect', 'absent.sock'],
    ['an ordinary file at the path', 'connect', 'plain'],
    ['a folder that is missing', 'connect', 'no-such-folder/x.sock']
  ])('fails for %s as Node does (%s %s)', async (_what, call, path) => {
    nodeFs.writeFileSync(real().at('plain'), 'x')
    await fs.promises.writeFile('plain', 'x')
    const held = [await listening(real(), real().at('taken.sock')), await listening(shimmed(), 'taken.sock')]
    const run = call === 'listen' ? listenFails : connectFails
    // A relative path, as the app writes it: Node's is under its own folder.
    const expected = shape(await run(real(), path), nodeDir)
    const got = shape(await run(shimmed(), path), nodeDir)
    expect(got).toEqual(expected)
    for (const server of held) await closed(server)
  })

  it('refuses ECONNREFUSED at an entry nothing listens on, as at a socket file left by a process that died', async () => {
    await fs.promises.writeFile('stale.sock', Buffer.from(SOCKET_MARK))
    expect((await fs.promises.stat('stale.sock')).isSocket()).toBe(true)
    expect(await connectFails(shimmed(), 'stale.sock')).toMatchObject({ code: 'ECONNREFUSED', errno: -111, syscall: 'connect', address: 'stale.sock' })
    expect(await listenFails(shimmed(), 'stale.sock')).toMatchObject({ code: 'EADDRINUSE' })
    await fs.promises.unlink('stale.sock')
    await closed(await listening(shimmed(), 'stale.sock'))
  })

  it('listens again in the same turn as close(), after an app removes the entry itself', async () => {
    const first = await listening(shimmed(), 'again.sock')
    first.close()
    const second = await listening(shimmed(), 'again.sock')
    await fs.promises.unlink('again.sock')
    await closed(second)
    await closed(await listening(shimmed(), 'again.sock'))
  })

  it('holds back a writer while the reader does not read, and loses nothing', async () => {
    const size = 4 * 1024 * 1024
    const run = async (side: Side): Promise<{ held: boolean, received: number }> => {
      let peer!: nodeNet.Socket
      const server = await listening(side, side.at('p.sock'), (socket) => { peer = socket; socket.pause() })
      const client = side.net.connect(side.at('p.sock'))
      await new Promise<void>((resolve) => client.once('connect', resolve))
      let flushed = false
      const accepted = client.write(Buffer.alloc(size, 7), () => { flushed = true })
      await sleep(150)
      const held = !accepted && !flushed
      let received = 0
      peer.on('data', (data: Buffer) => { received += data.length })
      peer.resume()
      client.end()
      await new Promise<void>((resolve) => peer.once('end', resolve))
      await closed(server)
      return { held, received }
    }
    expect(await run(shimmed())).toEqual(await run(real()))
  })

  it('serves a path outside the app\'s files and a Windows pipe name, with no entry anywhere', async () => {
    for (const path of ['/tmp/outside.sock', '\\\\.\\pipe\\orivon-test']) {
      const server = await listening(shimmed(), path, (socket) => { socket.end('ok') })
      const client = net.connect({ path })
      let text = ''
      client.on('data', (data) => { text += String(data) })
      await new Promise<void>((resolve) => client.once('close', () => resolve()))
      expect(text).toBe('ok')
      await closed(server)
    }
    expect(await connectFails(shimmed(), '/var/run/docker.sock')).toMatchObject({ code: 'ENOENT' })
  })

  it('answers resetAndDestroy() with Node\'s error for a handle that has no reset', async () => {
    const server = await listening(shimmed(), 'r.sock')
    const client = net.connect('r.sock')
    await new Promise<void>((resolve) => client.once('connect', resolve))
    expect(() => client.resetAndDestroy()).toThrow(expect.objectContaining({ code: 'ERR_INVALID_HANDLE_TYPE' }))
    client.destroy()
    await closed(server)
  })

  it('reaches a server another part of the app holds (a second copy of the shim, as a Worker has)', async () => {
    const server = await listening(shimmed(), 'parts.sock', (socket) => { socket.on('data', (data) => socket.end(`pong ${String(data)}`)) })
    vi.resetModules()
    const other = await import('../net.js')
    const client = other.connect('parts.sock', () => { client.write('ping') })
    let text = ''
    client.on('data', (data) => { text += String(data) })
    await new Promise<void>((resolve) => client.once('close', () => resolve()))
    expect(text).toBe('pong ping')
    expect(await new Promise<Coded>((resolve) => { other.createServer().once('error', resolve).listen('parts.sock') })).toMatchObject({ code: 'EADDRINUSE' })
    await closed(server)
  })

  it('serves http over a socketPath, as Node does', async () => {
    const run = async (http_: typeof nodeHttp, path: string): Promise<unknown> => {
      const server = http_.createServer((request, response) => { response.end(`${request.method ?? ''} ${request.url ?? ''} host=${request.headers.host ?? ''}`) })
      await new Promise<void>((resolve) => server.listen(path, resolve))
      const body = await new Promise<string>((resolve, reject) => {
        http_.get({ socketPath: path, path: '/over' }, (response) => {
          let text = ''
          response.on('data', (data) => { text += String(data) })
          response.on('end', () => resolve(text))
        }).on('error', reject)
      })
      await new Promise<void>((resolve) => server.close(() => resolve()))
      return body
    }
    expect(await run(http.default as unknown as typeof nodeHttp, 'h.sock')).toBe(await run(nodeHttp, real().at('h.sock')))
  })
})

describe('a write on a local socket', () => {
  it('posts each piece\'s own bytes, never the buffer behind a view', async () => {
    const path = shimmed().at('pieces.sock')
    let got: Buffer | undefined
    const server = await listening(shimmed(), path, (socket) => { socket.once('data', (chunk: Buffer) => { got = chunk }) })
    const socket = net.connect(path)
    // A small Buffer is a view of Node's and the page's shared pool.
    socket.write(Buffer.from('hello'))
    await vi.waitFor(() => { expect(got).toBeDefined() })
    expect(got?.toString()).toBe('hello')
    expect(got?.buffer.byteLength).toBe(5)
    socket.destroy()
    await closed(server)
  })
})

describe('a socket path through the app\'s own symlink', () => {
  it('meets the server, by either name, and readFile of the entry fails as Node\'s', async () => {
    const seen = async (side: Side, files: typeof nodeFs.promises): Promise<unknown> => {
      await files.mkdir(side.at('real'))
      await files.symlink(side.at('real'), side.at('link'))
      const server = await listening(side, side.at('link/s.sock'), (socket) => { socket.end() })
      const by = async (name: string): Promise<string> => await new Promise((resolve) => {
        const socket = side.net.connect(side.at(name), () => { socket.end(); resolve('connected') })
        socket.on('error', (error: Coded) => resolve(String(error.code)))
      })
      const found = [await by('real/s.sock'), await by('link/s.sock'), (await files.stat(side.at('real/s.sock'))).isSocket()]
      const read = await files.readFile(side.at('link/s.sock')).then(() => 'read', (error: Coded) => `${String(error.code)} ${String(error.syscall)}`)
      await closed(server)
      return [...found, read]
    }
    expect(await seen(shimmed(), fs.promises as never)).toEqual(await seen(real(), nodeFs.promises))
  })
})
