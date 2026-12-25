// The context each callback of the shim's I/O runs in, beside Node's: one scenario run twice, with Node's modules and
// with the shim's, each with its own AsyncLocalStorage. The vitest run does not transform `await`, so only calls whose
// path through the shim holds none are measured here: `generateKeyPair` needs a transformed build.

import { AsyncLocalStorage as NodeStorage } from 'node:async_hooks'
import * as nodeCrypto from 'node:crypto'
import * as nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as nodeReadline from 'node:readline'
import * as nodeStream from 'node:stream'
import * as nodeWorkerThreads from 'node:worker_threads'
import * as nodeZlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { AsyncLocalStorage as ShimStorage } from '../../polyfills/async-hooks.js'

interface Side {
  readonly storage: { run: <R>(store: string, fn: () => R) => R, getStore: () => unknown, disable: () => void }
  readonly fs: any
  readonly zlib: any
  readonly stream: any
  readonly readline: any
  readonly threads: any
  readonly crypto: any
  readonly folder: string
}

type Seen = string[]
type Kit = Side & { run: <R>(store: string, fn: () => R) => R, log: (name: string) => (...args: unknown[]) => void, wait: (ms?: number) => Promise<void>, until: (names: readonly string[], act: () => void) => Promise<void> }

let disk: RealDiskFs | undefined
const folders: string[] = []

afterEach(async () => {
  delete (globalThis as { orivon?: unknown }).orivon
  await disk?.cleanup()
  disk = undefined
  for (const folder of folders.splice(0)) nodeFs.rmSync(folder, { recursive: true, force: true })
})

function nodeSide (): Side {
  const folder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-frames-'))
  folders.push(folder)
  return { storage: new NodeStorage<string>(), fs: nodeFs, zlib: nodeZlib, stream: nodeStream, readline: nodeReadline, threads: nodeWorkerThreads, crypto: nodeCrypto, folder }
}

async function shimSide (): Promise<Side> {
  disk = await createRealDiskFs()
  ;(globalThis as { orivon?: unknown }).orivon = disk.orivon
  const [fs, zlib, stream, readline, threads, crypto] = await Promise.all([
    import('../../fs/fs.js'), import('../../polyfills/zlib.js'), import('../../polyfills/stream.js'),
    import('../../polyfills/readline.js'), import('../../polyfills/worker-threads.js'), import('../../polyfills/crypto.js')
  ])
  return { storage: new ShimStorage<string>() as Side['storage'], fs, zlib: zlib.default, stream: stream.default, readline: readline.default, threads: threads.default, crypto: crypto.default, folder: '.' }
}

async function measure (side: Side, scenario: (kit: Kit) => Promise<void>): Promise<Seen> {
  const seen: Seen = []
  const kit: Kit = {
    ...side,
    run: (store, fn) => side.storage.run(store, fn),
    log: (name) => () => { seen.push(`${name} ${String(side.storage.getStore() ?? '-')}`) },
    wait: (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms)),
    // `act`, again and again until each of `names` was logged: how soon a system tells of a change is its own.
    until: async (names, act) => {
      while (!names.every((name) => seen.some((line) => line.startsWith(`${name} `)))) {
        act()
        await kit.wait()
      }
    }
  }
  await scenario(kit)
  side.storage.disable()
  // Order across handles is each engine's; the store of each callback is what is measured.
  return [...new Set(seen)].sort()
}

async function besideNode (scenario: (kit: Kit) => Promise<void>): Promise<void> {
  const node = await measure(nodeSide(), scenario)
  const shim = await measure(await shimSide(), scenario)
  expect(node.length).toBeGreaterThan(0)
  expect(shim).toEqual(node)
}

describe('the callbacks of a handle, beside Node', () => {
  it('a watcher runs its events in the context it was made in, whoever listens or writes', async () => {
    await besideNode(async ({ fs, folder, run, log, wait, until }) => {
      const file = join(folder, 'f')
      await fs.promises.writeFile(file, 'a')
      const watcher = run('A', () => fs.watch(file, log('change')))
      run('B', () => watcher.on('change', log('change-added-later')))
      await wait()
      await until(['change', 'change-added-later'], () => { run('C', () => { void fs.promises.appendFile(file, 'b') }) })
      run('D', () => watcher.on('close', log('close')))
      run('E', () => { watcher.close() })
      await wait()
    })
  })

  it('one poller serves two users of a path, in the context of the first', async () => {
    await besideNode(async ({ fs, folder, run, log, wait, until }) => {
      const file = join(folder, 'f')
      await fs.promises.writeFile(file, 'a')
      run('A', () => fs.watchFile(file, { interval: 15 }, log('first')))
      run('B', () => fs.watchFile(file, { interval: 15 }, log('second')))
      await wait(60)
      await until(['first', 'second'], () => { run('C', () => { void fs.promises.appendFile(file, 'bb') }) })
      const watcher = run('D', () => fs.watchFile(file, () => {}))
      run('D', () => watcher.on('stop', log('stop')))
      run('E', () => { fs.unwatchFile(file) })
      await wait()
    })
  })

  it('a port delivers in the context its channel was made in', async () => {
    await besideNode(async ({ threads, run, log, wait }) => {
      const { port1, port2 } = run('A', () => new threads.MessageChannel())
      run('B', () => port2.on('message', log('message')))
      run('C', () => port2.on('close', log('close')))
      run('D', () => { port1.postMessage(1) })
      await wait()
      run('E', () => { port1.close() })
      await wait()
    })
  })

  it('a broadcast channel calls its listeners in the context it was made in', async () => {
    await besideNode(async ({ threads, run, log, wait }) => {
      const one = run('A', () => new threads.BroadcastChannel('frames'))
      const other = run('B', () => new threads.BroadcastChannel('frames'))
      run('C', () => { one.onmessage = log('onmessage') })
      run('C', () => one.addEventListener('message', log('listener')))
      run('D', () => other.postMessage(1))
      await wait()
      one.close()
      other.close()
    })
  })

  it('a zlib stream calls everything back in the context it was made in', async () => {
    await besideNode(async ({ zlib, run, log, wait }) => {
      for (const [name, make] of [['gzip', 'createGzip'], ['brotli', 'createBrotliCompress'], ['zstd', 'createZstdCompress']] as const) {
        const stream = run('A', () => zlib[make]())
        run('B', () => { for (const event of ['data', 'end', 'finish', 'close']) stream.on(event, log(`${name} ${event}`)) })
        run('C', () => stream.write('abc', log(`${name} written`)))
        await wait()
        run('D', () => stream.flush(log(`${name} flushed`)))
        await wait()
        run('F', () => stream.end('x'))
        await wait(80)
      }
      const bad = run('A', () => zlib.createGunzip())
      run('B', () => bad.on('error', log('error')))
      run('C', () => bad.end('not gzip'))
      await wait()
    })
  })

  it('a one-shot call answers in its caller\'s context', async () => {
    await besideNode(async ({ fs, zlib, crypto, folder, run, log, until }) => {
      const file = join(folder, 'f')
      await fs.promises.writeFile(file, 'a')
      run('gzip', () => zlib.gzip('abc', log('gzip')))
      run('brotli', () => zlib.brotliCompress('abc', log('brotli')))
      run('stat', () => fs.stat(file, log('stat')))
      run('read', () => fs.readFile(file, log('readFile')))
      run('exists', () => fs.exists(file, log('exists')))
      run('pbkdf2', () => crypto.pbkdf2('a', 'b', 1, 8, 'sha256', log('pbkdf2')))
      run('scrypt', () => crypto.scrypt('a', 'b', 8, log('scrypt')))
      run('hkdf', () => crypto.hkdf('sha256', 'a', 'b', 'c', 8, log('hkdf')))
      run('prime', () => crypto.generatePrime(64, log('generatePrime')))
      run('check', () => crypto.checkPrime(7n, log('checkPrime')))
      run('int', () => crypto.randomInt(5, log('randomInt')))
      run('key', () => crypto.generateKey('hmac', { length: 64 }, log('generateKey')))
      await until(['gzip', 'brotli', 'stat', 'readFile', 'exists', 'pbkdf2', 'scrypt', 'hkdf', 'generatePrime', 'checkPrime', 'randomInt', 'generateKey'], () => {})
    })
  })

  it('a lock callback runs in the context of its own request', async () => {
    const free = async ({ threads, run, log }: Kit): Promise<void> => {
      await run('A', () => threads.locks.request('frames', log('first')))
      await run('B', () => threads.locks.request('frames', log('second')))
    }
    await besideNode(free)
    // Node calls a request that had to wait in the holder's context, which is another caller's: the shim keeps its own.
    const queued = await measure(await shimSide(), async ({ threads, run, log, wait }) => {
      let release = (): void => {}
      const first = run('A', () => threads.locks.request('frames', () => new Promise<void>((resolve) => { release = resolve })))
      const second = run('B', () => threads.locks.request('frames', log('waited')))
      await wait()
      run('C', () => { release() })
      await Promise.all([first, second])
    })
    expect(queued).toEqual(['waited B'])
  })

  it('finished() answers in the context of its own call', async () => {
    await besideNode(async ({ stream, run, log, wait }) => {
      const pass = run('A', () => new stream.PassThrough())
      run('B', () => stream.finished(pass, log('finished')))
      run('C', () => { pass.resume(); pass.end() })
      await wait()
      run('D', () => stream.pipeline(stream.Readable.from(['a']), new stream.Writable({ write (_c: unknown, _e: unknown, done: () => void) { log('write')(); setTimeout(done, 5) } }), log('pipeline')))
      await wait()
    })
  })

  it('file streams keep the context Node keeps', async () => {
    await besideNode(async ({ fs, folder, run, log, wait }) => {
      const file = join(folder, 'f')
      await fs.promises.writeFile(file, 'hello world')
      const reader = run('A', () => fs.createReadStream(file, { highWaterMark: 4 }))
      run('B', () => { for (const event of ['open', 'data', 'end', 'close']) reader.on(event, log(`read ${event}`)) })
      await wait(100)
      const writer = run('A', () => fs.createWriteStream(join(folder, 'o')))
      run('B', () => { for (const event of ['open', 'finish', 'close']) writer.on(event, log(`write ${event}`)) })
      run('C', () => writer.write('abc', log('write callback')))
      run('D', () => writer.end('z', log('end callback')))
      await wait(100)
      const later = run('A', () => fs.createWriteStream(join(folder, 'p')))
      await wait()
      run('C', () => later.write('abc', log('write after open')))
      await wait()
      run('D', () => later.end(log('end after open')))
      await wait(100)
    })
  })

  it('readline emits in the context of what fed its input', async () => {
    await besideNode(async ({ readline, stream, run, log, wait }) => {
      const input = run('A', () => new stream.PassThrough())
      const lines = run('B', () => readline.createInterface({ input }))
      run('C', () => { lines.on('line', log('line')); lines.on('close', log('close')) })
      run('D', () => input.write('one\n'))
      await wait()
      run('E', () => lines.question('q', log('question')))
      run('F', () => input.write('two\n'))
      await wait()
      run('G', () => input.end())
      await wait()
    })
  })
})
