// `writeFile` as Node takes it: iterables (the promise form only), a descriptor or a FileHandle, `signal`, `flush`, a
// missing parent folder, and `O_DIRECT`. Each program runs on Node's `fs` and on the shim's, and the answers must agree.

import nodeFs from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { loadShim, shapeOf, thrownBy, unloadShim } from './support/shim-on-disk.js'
import { nodeScratch } from './support/beside-node.js'

type Fs = typeof nodeFs
type Program = (fs: Fs, at: (name: string) => string) => Promise<unknown>

let scratch: ReturnType<typeof nodeScratch> | undefined

afterEach(async () => {
  await unloadShim()
  scratch?.cleanup()
  scratch = undefined
})

/** The host's whole-file write makes the folders above a file, which the fake disk does not: this one does, as a browser's does. */
async function shimOverAParentMakingHost (): Promise<Fs> {
  const made = await loadShim('worker')
  const global = globalThis as typeof globalThis & { orivon: Orivon }
  const fs = global.orivon.fs
  global.orivon = {
    ...global.orivon,
    fs: {
      ...fs,
      writeFile: async (path, data) => {
        await mkdir(dirname(join(made.disk.root, path)), { recursive: true })
        await writeFile(join(made.disk.root, path), data)
      }
    }
  }
  return made.fs as unknown as Fs
}

async function same (program: Program): Promise<unknown> {
  scratch = nodeScratch()
  const dir = scratch.dir
  const shim = await shimOverAParentMakingHost()
  const answer = async (fs: Fs, at: (name: string) => string): Promise<unknown> => {
    try {
      return await program(fs, at)
    } catch (error) {
      const { code, name, syscall } = error as { code?: string, name?: string, syscall?: string }
      return { threw: code, name, syscall }
    }
  }
  const onNode = await answer(nodeFs, (name) => join(dir, name))
  const onShim = await answer(shim, (name) => name)
  expect(onShim).toEqual(onNode)
  return onNode
}

const read = (fs: Fs, path: string): string => fs.readFileSync(path, 'utf8')
async function * pieces (): AsyncGenerator<string | Uint8Array> { yield 'a'; yield Buffer.from('b') }

describe('fs.promises.writeFile', () => {
  it.each<[string, () => unknown]>([
    ['an array', () => ['x', 'y']],
    ['an async generator', pieces],
    ['a Readable', () => Readable.from(['1', '2', '3'])],
    ['a string', () => 'plain']
  ])('takes %s', async (_name, data) => {
    await same(async (fs, at) => {
      await fs.promises.writeFile(at('a.txt'), data() as string)
      return read(fs, at('a.txt'))
    })
  })

  it('writes from where a FileHandle and a descriptor stand', async () => {
    await same(async (fs, at) => {
      const handle = await fs.promises.open(at('a.txt'), 'w')
      await fs.promises.writeFile(handle, 'one')
      await fs.promises.writeFile(handle, pieces() as unknown as string)
      await handle.close()
      return read(fs, at('a.txt'))
    })
  })

  it('honours the flag and flush', async () => {
    await same(async (fs, at) => {
      await fs.promises.writeFile(at('a.txt'), 'first', { flush: true })
      await fs.promises.writeFile(at('a.txt'), '+more', { flag: 'a', flush: true })
      return read(fs, at('a.txt'))
    })
  })

  it('refuses a flush that is no boolean, and data of another type', async () => {
    for (const [data, options] of [['x', { flush: 'yes' }], [5, undefined]] as const) {
      await same(async (fs, at) => await fs.promises.writeFile(at('a.txt'), data as string, options as never))
    }
  })

  it('an aborted signal writes nothing, and one aborted between pieces stops there', async () => {
    await same(async (fs, at) => {
      const failure = await fs.promises.writeFile(at('a.txt'), 'x', { signal: AbortSignal.abort() }).then(() => 'wrote', (error: Error) => error.name)
      return [failure, fs.existsSync(at('a.txt'))]
    })
    await same(async (fs, at) => {
      const controller = new AbortController()
      function * two (): Generator<string> { yield 'first'; controller.abort(); yield 'second' }
      const failure = await fs.promises.writeFile(at('a.txt'), two() as unknown as string, { signal: controller.signal }).then(() => 'wrote', (error: Error) => error.name)
      return [failure, read(fs, at('a.txt'))]
    })
  })

  // Windows says "not found" of a path through a file.
  it.skipIf(process.platform === 'win32')('is ENOENT under a folder that is not there, and ENOTDIR under a file', async () => {
    await same(async (fs, at) => await fs.promises.writeFile(at('missing/a.txt'), 'x'))
    await same(async (fs, at) => {
      await fs.promises.writeFile(at('file'), 'x')
      await fs.promises.writeFile(at('file/a.txt'), 'x')
    })
  })
})

describe('fs.writeFile', () => {
  const callbackAnswer = async (run: (done: (error: Error | null) => void) => void): Promise<string> =>
    await new Promise((resolve, reject) => { try { run((error) => { resolve(error === null ? 'ok' : error.name) }) } catch (error) { reject(error as Error) } })

  it('takes a descriptor, a signal and flush', async () => {
    await same(async (fs, at) => {
      const fd = fs.openSync(at('a.txt'), 'w')
      const first = await callbackAnswer((done) => { fs.writeFile(fd, 'abc', { flush: true }, done) })
      const aborted = await callbackAnswer((done) => { fs.writeFile(at('b.txt'), 'x', { signal: AbortSignal.abort() }, done) })
      fs.closeSync(fd)
      return [first, aborted, read(fs, at('a.txt')), fs.existsSync(at('b.txt'))]
    })
  })

  it('throws from the call for an iterable, a number and a bad flush, as Node does', async () => {
    const shim = await shimOverAParentMakingHost()
    for (const [data, options] of [[['x'], undefined], [5, undefined], ['x', { flush: 1 }]] as const) {
      const run = (fs: Fs) => () => { (fs.writeFile as (...args: unknown[]) => void)('never.txt', data, options ?? {}, () => {}) }
      expect(shapeOf(thrownBy(run(shim)))).toEqual(shapeOf(thrownBy(run(nodeFs))))
    }
  })
})

describe('O_DIRECT', () => {
  it('is dropped, so each open answers a descriptor, as Node\'s does on a disk that takes it', async () => {
    const { fs } = await loadShim('worker')
    // The shim's own numbers, which are Linux's on every system.
    const { O_WRONLY, O_CREAT, O_DIRECT } = (fs as unknown as { constants: Record<'O_WRONLY' | 'O_CREAT' | 'O_DIRECT', number> }).constants
    const flags = O_WRONLY | O_CREAT | O_DIRECT
    fs.closeSync(fs.openSync('d.txt', flags))
    await (await fs.promises.open('d.txt', flags)).close()
    const answered = await new Promise((resolve) => { fs.open('d.txt', flags, (error, fd) => { resolve(error ?? fd) }) })
    expect(typeof answered).toBe('number')
    fs.closeSync(answered as number)
  })
})
