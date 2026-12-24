// A page program's first load, before the helper is up, with files over the page's cap: what it wrote itself, synchronously
// or not, and what was there before it, each beside Node running the same lines over a folder of its own.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAP, openPage, type Page } from './support/page-sync-agent.js'

const host = vi.hoisted(() => ({ forks: 0, create: undefined as undefined | ((url: string) => unknown) }))
vi.mock('../../child-process/host-client.js', () => ({
  hasChildHost: () => true,
  createRemoteWorker: (start: { url: string }) => { host.forks += 1; return host.create!(start.url) }
}))

const NAMES = Symbol.for('orivon.shim.sync-names')
const realm = globalThis as unknown as Record<string | symbol, unknown>
const SIZE = CAP + 100_000

let root: string
let page: Page
/** The same folder's twin for Node. */
let beside: string

beforeEach(() => {
  root = node.mkdtempSync(join(tmpdir(), 'orivon-first-large-'))
  beside = node.mkdtempSync(join(tmpdir(), 'orivon-first-large-node-'))
  vi.resetModules()
  page = openPage(root)
  host.forks = 0
  host.create = page.create
  realm['document'] = new EventTarget()
  realm['location'] = new URL('https://app.example/')
  realm[NAMES] = true
})

afterEach(async () => {
  const agent = await import('../sync-agent.js')
  agent.stopSyncAgent()
  await page.close()
  for (const name of ['document', 'location', NAMES]) delete realm[name]
  node.rmSync(root, { recursive: true, force: true })
  node.rmSync(beside, { recursive: true, force: true })
})

const bytes = (length: number): Buffer => Buffer.from(Array.from({ length }, (_, i) => i % 251))

type Fs = typeof import('../fs.js')
const shim = async (): Promise<Fs> => await import('../fs.js')
/** Node's `fs` with every relative path read in its own folder. */
const nodeFs = (): Fs => new Proxy(node, {
  get (target, key) {
    const member = Reflect.get(target, key) as unknown
    if (key === 'promises') {
      return new Proxy(node.promises, { get: (p, name) => (first: unknown, ...rest: unknown[]) => (Reflect.get(p, name) as (...args: unknown[]) => unknown)(typeof first === 'string' ? join(beside, first) : first, ...rest.map((each) => name === 'rename' && typeof each === 'string' ? join(beside, each) : each)) })
    }
    if (typeof member !== 'function') return member
    const two = key === 'renameSync' || key === 'copyFileSync'
    return (first: unknown, ...rest: unknown[]) => (member as (...args: unknown[]) => unknown)(typeof first === 'string' ? join(beside, first) : first, ...rest.map((each, i) => two && i === 0 ? join(beside, each as string) : each))
  }
}) as unknown as Fs

/** The answer of `program` under Node, which the shim's must equal. */
async function besideNode (program: (fs: Fs) => unknown): Promise<void> {
  const expected = await program(nodeFs())
  expect(await program(await shim())).toEqual(expected)
}

const digest = (read: Uint8Array | string): unknown => {
  const buffer = Buffer.from(read as Uint8Array)
  return [buffer.length, buffer.reduce((sum, byte, i) => (sum + byte * (i % 97 + 1)) % 1_000_003, 0)]
}

/** The browser's asynchronous whole-file write, which the harness otherwise only posts. */
function asyncWrite (): void {
  Object.assign((realm['orivon'] as { fs: object }).fs, {
    writeFile: async (path: string, data: Uint8Array) => { await node.promises.writeFile(join(root, path), data) },
    rename: async (from: string, to: string) => { await node.promises.rename(join(root, from), join(root, to)) },
    mkdir: async (path: string, options?: { recursive?: boolean }) => { await node.promises.mkdir(join(root, path), options) }
  })
}

/** A file another program left in both folders. */
function left (name: string): void {
  node.writeFileSync(join(root, name), bytes(SIZE))
  node.writeFileSync(join(beside, name), bytes(SIZE))
}

describe('a large file written and read in the first turn', () => {
  it.each<[string, (fs: Fs) => unknown]>([
    ['readFileSync', (fs) => { fs.writeFileSync('a', bytes(SIZE)); return digest(fs.readFileSync('a')) }],
    ['statSync', (fs) => { fs.writeFileSync('a', bytes(SIZE)); return fs.statSync('a')?.size }],
    ['openSync and readSync', (fs) => {
      fs.writeFileSync('a', bytes(SIZE))
      const fd = fs.openSync('a', 'r')
      const out = Buffer.alloc(100)
      const read = fs.readSync(fd, out, 0, 100, SIZE - 50)
      fs.closeSync(fd)
      return [read, out.toString('hex')]
    }],
    ['copyFileSync', (fs) => { fs.writeFileSync('a', bytes(SIZE)); fs.copyFileSync('a', 'b'); return digest(fs.readFileSync('b')) }],
    ['renameSync', (fs) => { fs.writeFileSync('a', bytes(SIZE)); fs.renameSync('a', 'b'); return digest(fs.readFileSync('b')) }],
    ['appendFileSync', (fs) => { fs.writeFileSync('a', bytes(SIZE)); fs.appendFileSync('a', 'tail'); return digest(fs.readFileSync('a')) }],
    ['appendFileSync to a new file', (fs) => { fs.appendFileSync('a', bytes(SIZE)); return digest(fs.readFileSync('a')) }],
    ['writeSync', (fs) => {
      const fd = fs.openSync('a', 'w+')
      fs.writeSync(fd, bytes(SIZE))
      fs.writeSync(fd, 'tail')
      const out = Buffer.alloc(20)
      fs.readSync(fd, out, 0, 20, SIZE - 8)
      fs.closeSync(fd)
      return [out.toString('hex'), digest(fs.readFileSync('a'))]
    }],
    ['ftruncateSync to a length past the cap', (fs) => {
      const fd = fs.openSync('a', 'w+')
      fs.writeSync(fd, bytes(SIZE + 100_000))
      fs.ftruncateSync(fd, SIZE)
      const size = fs.fstatSync(fd).size
      fs.closeSync(fd)
      return [size, digest(fs.readFileSync('a'))]
    }],
    ['a second write of the same size', (fs) => { fs.writeFileSync('a', bytes(SIZE)); fs.writeFileSync('a', Buffer.alloc(SIZE, 7)); return digest(fs.readFileSync('a')) }]
  ])('%s', async (_, program) => {
    await besideNode(program)
  }, 60_000)

  it('gives a copy, and keeps one: neither the buffer written nor the one read changes the answer', async () => {
    await besideNode((fs) => {
      const data = bytes(SIZE)
      fs.writeFileSync('a', data)
      data.fill(1)
      const first = fs.readFileSync('a') as Buffer
      first.fill(2)
      return digest(fs.readFileSync('a'))
    })
  }, 60_000)

  it('drops what it holds once the helper is up, and reads the disk from then on', async () => {
    const fs = await shim()
    fs.writeFileSync('a', bytes(SIZE))
    const agent = await import('../sync-agent.js')
    await agent.syncAgentReady()
    const held = await import('../held-writes.js')
    expect(held.heldBytes('a', node.statSync(join(root, 'a')))).toBeUndefined()
    expect(digest(fs.readFileSync('a'))).toEqual(digest(bytes(SIZE)))
  }, 60_000)
})

describe('a large file an asynchronous call met', () => {
  it.each<[string, (fs: Fs) => Promise<unknown>]>([
    ['writeFile', async (fs) => { await fs.promises.writeFile('a', bytes(SIZE)); return digest(fs.readFileSync('a')) }],
    ['appendFile', async (fs) => { await fs.promises.appendFile('a', bytes(SIZE)); return digest(fs.readFileSync('a')) }],
    ['a write stream', async (fs) => {
      const stream = fs.createWriteStream('a')
      await new Promise<void>((resolve, reject) => { stream.on('error', reject); stream.end(bytes(SIZE), () => { resolve() }) })
      return digest(fs.readFileSync('a'))
    }]
  ])('%s answers once the helper does', async (name, program) => {
    asyncWrite()
    // Node's stream takes a path the proxy does not join.
    if (name === 'a write stream') expect(await program(await shim())).toEqual(digest(bytes(SIZE)))
    else await besideNode(program)
  }, 60_000)

  it.each<[string, (fs: Fs) => Promise<unknown>]>([
    ['stat', async (fs) => (await fs.promises.stat('there')).size],
    ['open', async (fs) => { await (await fs.promises.open('there', 'r')).close() }],
    ['rename into place', async (fs) => { await fs.promises.rename('there', 'there2'); await fs.promises.rename('there2', 'there') }]
  ])('%s of one already there has the next synchronous read work', async (_, call) => {
    asyncWrite()
    left('there')
    await besideNode(async (fs) => { await call(fs); return digest(fs.readFileSync('there')) })
  }, 60_000)

  // The root lists only what the shim has seen, so the file another program left is in a folder.
  it('readdir with types of its folder has the next synchronous read work', async () => {
    asyncWrite()
    node.mkdirSync(join(root, 'in'))
    node.mkdirSync(join(beside, 'in'))
    left('in/there')
    await besideNode(async (fs) => { await fs.promises.readdir('in', { withFileTypes: true }); return digest(fs.readFileSync('in/there')) })
  }, 60_000)
})

describe('a rename that waits for the helper', () => {
  it('has moved the mode of a large file before the helper is up', async () => {
    let release = (): void => {}
    host.create = () => {
      const worker = page.create('')
      const post = worker.postMessage.bind(worker)
      const held: Array<Parameters<typeof post>[0]> = []
      worker.postMessage = (message) => { held.push(message) }
      release = () => { worker.postMessage = post; for (const message of held) post(message) }
      return worker
    }
    asyncWrite()
    left('there')
    const fs = await shim()
    fs.chmodSync('there', 0o600)
    const renaming = fs.promises.rename('there', 'there2')
    await vi.waitFor(() => { expect((fs.statSync('there2')?.mode ?? 0) & 0o777).toBe(0o600) })
    release()
    await renaming
  }, 60_000)
})

describe('a large file that was there before, and no asynchronous call', () => {
  it('is refused in the first turn, saying when it works, and read after it', async () => {
    left('there')
    const fs = await shim()
    expect(() => fs.readFileSync('there')).toThrow(/works once the page has loaded/)
    const agent = await import('../sync-agent.js')
    await agent.syncAgentReady()
    expect(digest(fs.readFileSync('there'))).toEqual(digest(bytes(SIZE)))
  }, 60_000)

  it('has the helper started by the first synchronous call, of a small file too', async () => {
    const fs = await shim()
    fs.writeFileSync('small', 'x')
    expect(host.forks).toBe(1)
  }, 60_000)

  it('starts nothing in a program that names no call needing it', async () => {
    delete realm[NAMES]
    asyncWrite()
    const fs = await shim()
    fs.writeFileSync('small', 'x')
    await fs.promises.writeFile('a', bytes(SIZE))
    await fs.promises.stat('a')
    expect(host.forks).toBe(0)
  }, 60_000)
})

describe('a large file another program put there, met in a listing that says kinds', () => {
  /** The browser's listing with `kinds`: names and what each is, no size. */
  function kindsListing (): void {
    Object.assign((realm['orivon'] as { fs: object }).fs, {
      readdir: async (path: string) => node.readdirSync(join(root, path), { withFileTypes: true })
        .map((entry) => ({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory() }))
    })
  }

  it('is read whole synchronously after the listing', async () => {
    node.mkdirSync(join(root, 'dir'))
    node.mkdirSync(join(beside, 'dir'))
    left('dir/big')
    kindsListing()
    await besideNode(async (fs) => {
      const names = (await fs.promises.readdir('dir', { withFileTypes: true })).map((entry) => entry.name)
      return [names, digest(fs.readFileSync('dir/big'))]
    })
  })
})
