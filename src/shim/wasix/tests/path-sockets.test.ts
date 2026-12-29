// Unix sockets by path between a program and the app's Node code (fixtures/path-sockets.c): the program's kernel in this
// realm, or started by `spawn` with `inPage` in a Worker of its own as in a tab, and the shim's `net` over the same files.

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as nodeNet from 'node:net'
import type * as nodeFs from 'node:fs'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { type ChildProcess, spawn } from '../../child-process/index.js'
import { openPage, removeSite, root as siteRoot, served, setUpSite, sha256 } from '../../child-process/tests/support/program-site.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('../../child-process/tests/support/program-site.js')).newKernel
}))

type Realm = typeof globalThis & { orivon?: Orivon }

const program = fixture('path-sockets')
let guestSource = ''
let root = ''
let net: typeof nodeNet
let fs: typeof nodeFs

beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 60_000)

/** The app's Node code over the files at `folder`. */
async function appAt (folder: string): Promise<void> {
  ;(globalThis as Realm).orivon = { fs: (await createRealDiskFs(folder)).orivon.fs } as unknown as Orivon
  vi.spyOn(process, 'cwd').mockReturnValue(VIRTUAL_ROOT)
  net = await import('../../net/net.js') as unknown as typeof nodeNet
  fs = await import('../../fs/fs.js') as unknown as typeof nodeFs
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'path-sockets-'))
  await appAt(root)
}, 60_000)
afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as Realm).orivon
  rmSync(root, { recursive: true, force: true })
})

/** Starts the program; `said(text)` settles once it has printed `text`. */
function start (...args: string[]): { readonly result: Promise<RunResult & { readonly out: string }>, readonly said: (text: string) => Promise<void> } {
  let out = ''
  const heard = new Set<() => void>()
  const result = runProgram(program, {
    guestSource, dir: root, net: false, args: ['path-sockets.wasm', ...args],
    stdout: (data) => { out += Buffer.from(data).toString(); for (const one of [...heard]) one() }
  }).then((ran) => ({ ...ran, out }))
  return {
    result,
    said: async (text) => {
      await new Promise<void>((resolve, reject) => {
        const look = (): void => { if (out.includes(text)) resolve() }
        heard.add(look)
        look()
        void result.then(({ out: all, stderr }) => { if (!all.includes(text)) reject(new Error(`it ended with: ${all}${stderr}`)) }, reject)
      })
    }
  }
}

/** Sends `data`, half-closes, and answers what came back until the end; rejects with the socket's error. */
async function exchange (path: string, data: Uint8Array): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    const socket = net.connect(path)
    socket.on('data', (part) => { parts.push(part) })
    socket.on('end', () => { resolve(Buffer.concat(parts)) })
    socket.on('error', reject)
    socket.end(data)
  })
}

const pattern = (length: number): Buffer => Buffer.from(Uint8Array.from({ length }, (_, at) => (at * 31) >> 3))
const failure = async (path: string): Promise<string | undefined> => await exchange(path, new Uint8Array(1)).then(() => undefined, (error: { code?: string }) => error.code)

async function serverAt (path: string, onConnection: (socket: nodeNet.Socket) => void): Promise<nodeNet.Server> {
  const server = net.createServer({ allowHalfOpen: true }, onConnection)
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve) })
  return server
}
const closed = async (server: nodeNet.Server): Promise<void> => { await new Promise<void>((resolve) => { server.close(() => { resolve() }) }) }

describe('a program that listens on a path', () => {
  it('is reached by net.connect, by either name of the path, and hears this user', async () => {
    const { result, said } = start('serve', 'a.sock', '3')
    await said('listening')
    expect((await exchange(`${VIRTUAL_ROOT}/a.sock`, Buffer.from('one'))).toString()).toBe('one')
    expect((await exchange('a.sock', Buffer.from('two'))).toString()).toBe('two')
    // Four times what either side holds, both ways at once.
    const large = pattern(1_000_000)
    expect((await exchange('a.sock', large)).equals(large)).toBe(true)
    const { out, code } = await result
    const peer = 'peer is this user, pid 0'
    expect(out.trim().split('\n')).toEqual(['listening', peer, 'answered 3', peer, 'answered 3', peer, 'answered 1000000'])
    expect(code).toBe(0)
  }, 60_000)

  it('is reached at a path outside the app\'s files as both write it', async () => {
    const { result, said } = start('serve', '/tmp/b.sock')
    await said('listening')
    expect((await exchange('/tmp/b.sock', Buffer.from('hello'))).toString()).toBe('hello')
    expect((await result).code).toBe(0)
  }, 60_000)

  it('is reached by an abstract name', async () => {
    const { result, said } = start('serve', '@name')
    await said('listening')
    expect((await exchange('\0name', Buffer.from('hello'))).toString()).toBe('hello')
    expect((await result).code).toBe(0)
  }, 60_000)

  it('is a socket to the app\'s fs, and leaves a stale one when it ends without unlinking', async () => {
    const { result, said } = start('leave', 'c.sock')
    await said('listening')
    expect((await fs.promises.stat('c.sock')).isSocket()).toBe(true)
    const heard = await exchange('c.sock', new Uint8Array(0))
    expect(heard.toString()).toBe('last words')
    await result
    expect((await fs.promises.stat('c.sock')).isSocket()).toBe(true)
    expect(await failure('c.sock')).toBe('ECONNREFUSED')
    expect((await start('serve', 'c.sock').result).out).toBe('bind EADDRINUSE\n')
    await fs.promises.unlink('c.sock')
    expect(await failure('c.sock')).toBe('ENOENT')
  }, 60_000)

  it('hears the end of a client that is destroyed', async () => {
    const one = async (path: string): Promise<string> => {
      const { result, said } = start('hold', path)
      await said('listening')
      const socket = net.connect(path)
      await new Promise<void>((resolve) => { socket.once('connect', () => { resolve() }) })
      socket.destroy()
      return (await result).out
    }
    // The hangup comes right behind the end, so a poll on a busy computer may fall between the two and see the end alone.
    const heard: string[] = []
    for (let tries = 0; tries < 5 && !heard.some((out) => out.includes('hangup')); tries++) heard.push(await one(`d${tries}.sock`))
    for (const out of heard) expect(out).toMatch(/^listening\npoll 1 in( hangup)?\nread 0\nwrite EPIPE\n$/)
    expect(heard.at(-1)).toContain('poll 1 in hangup')
  }, 60_000)

  it('keeps a path that another part of the app listens on from being taken', async () => {
    const server = await serverAt('/tmp/e.sock', () => {})
    // Node's own keeps no file outside the app's, so the bind goes through and the listen hears it.
    expect((await start('serve', '/tmp/e.sock').result).out).toBe('listen EADDRINUSE\n')
    await closed(server)
  }, 60_000)
})

describe('a program that connects to a path', () => {
  it('reaches the app\'s net.Server and gets every byte back', async () => {
    const server = await serverAt('f.sock', (socket) => { socket.pipe(socket) })
    const { out, code } = await start('connect', 'f.sock', '1000000').result
    expect(out).toBe('peer is this user, pid 0\nsent 1000000, back 1000000, wrong 0\n')
    expect(code).toBe(0)
    expect((await start('look', 'f.sock').result).out).toBe('a socket of 0\nopen ENXIO\n')
    await closed(server)
    expect((await start('connect', 'f.sock').result).out).toBe('connect ENOENT\n')
  }, 60_000)

  it('reaches one outside the app\'s files, and cannot send it a descriptor', async () => {
    const server = await serverAt('/tmp/g.sock', (socket) => { socket.pipe(socket) })
    expect((await start('connect', '/tmp/g.sock', '10').result).out).toContain('sent 10, back 10, wrong 0')
    expect((await start('pass', '/tmp/g.sock').result).out).toBe('a descriptor EOPNOTSUPP\n')
    await closed(server)
  }, 60_000)

  it('is refused by a stale socket and finds none where nothing is', async () => {
    expect((await start('leave', 'h.sock').said('listening').then(async () => await exchange('h.sock', new Uint8Array(0)))).toString()).toBe('last words')
    expect((await start('connect', 'h.sock').result).out).toBe('connect ECONNREFUSED\n')
    expect((await start('connect', 'nothing.sock').result).out).toBe('connect ENOENT\n')
  }, 60_000)

  it('reaches a program of another kernel', async () => {
    const server = start('serve', 'i.sock')
    await server.said('listening')
    expect((await start('connect', 'i.sock', '300000').result).out).toBe('peer is this user, pid 0\nsent 300000, back 300000, wrong 0\n')
    expect((await server.result).out).toContain('answered 300000')
  }, 60_000)
})

describe('a program whose kernel has a Worker of its own', () => {
  beforeAll(async () => {
    await setUpSite()
    served.set('/path-sockets.wasm', program)
  }, 60_000)
  afterAll(removeSite)
  beforeEach(async () => {
    await appAt(siteRoot)
    await openPage()
  }, 60_000)
  afterEach(() => { vi.unstubAllGlobals() })

  const inWorker = (...args: string[]): { readonly child: ChildProcess, readonly ended: Promise<unknown[]>, readonly said: (text: string) => Promise<void> } => {
    const child = spawn('/path-sockets.wasm', args, { argv0: 'path-sockets.wasm', env: {}, inPage: { sha256: sha256(program) } })
    let out = ''
    const heard = new Set<() => void>()
    child.stdout?.on('data', (data: Buffer) => { out += data.toString(); for (const one of [...heard]) one() })
    child.stderr?.resume()
    const ended = new Promise<unknown[]>((resolve) => { child.once('close', (...how: unknown[]) => { resolve(how) }) })
    return {
      child,
      ended,
      said: async (text) => {
        await new Promise<void>((resolve, reject) => {
          const look = (): void => { if (out.includes(text)) resolve() }
          heard.add(look)
          look()
          void ended.then(() => { if (!out.includes(text)) reject(new Error(`it ended with: ${out}`)) })
        })
      }
    }
  }

  it('is reached from the page, and reaches it', async () => {
    const { ended, said } = inWorker('serve', 'a.sock')
    await said('listening')
    const large = pattern(1_000_000)
    expect((await exchange('a.sock', large)).equals(large)).toBe(true)
    await said('answered 1000000')
    expect(await ended).toEqual([0, null])
    expect(existsSync(join(siteRoot, 'a.sock'))).toBe(false)

    const server = await serverAt('b.sock', (socket) => { socket.pipe(socket) })
    const client = inWorker('connect', 'b.sock', '1000000')
    await client.said('sent 1000000, back 1000000, wrong 0')
    expect(await client.ended).toEqual([0, null])
    await closed(server)
  }, 60_000)

  // A Worker terminated at once gives its locks back, which Node tells a waiting request of only at the next one: a tab shows it.
  it('ends its connections when a signal ends it, and its path can be served again', async () => {
    const first = inWorker('hold', 'c.sock')
    await first.said('listening')
    const socket = net.connect('c.sock')
    await new Promise<void>((resolve) => { socket.once('connect', () => { resolve() }) })
    const over = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
    socket.resume()
    socket.on('error', () => {})
    first.child.kill('SIGTERM')
    await over
    expect(await failure('c.sock')).toBe('ECONNREFUSED')
    await fs.promises.unlink('c.sock')
    const second = inWorker('serve', 'c.sock')
    await second.said('listening')
    expect((await exchange('c.sock', Buffer.from('again'))).toString()).toBe('again')
    await second.ended
  }, 60_000)
})
