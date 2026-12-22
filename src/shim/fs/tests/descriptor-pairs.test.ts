// One descriptor table: a descriptor opened by `fs.open` is used by the `*Sync` calls and the reverse, with one cursor.
// Every program here runs on the running Node's `fs` and on the shim's (in a Worker, which has every synchronous call)
// over a real folder, and the two answers must be equal.

import nodeFs from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'
import { nodeScratch } from './support/beside-node.js'

type Fs = typeof nodeFs
type Family = 'callback' | 'sync'
type Program = (fs: Fs, at: (name: string) => string) => Promise<unknown>

let scratch: ReturnType<typeof nodeScratch> | undefined

afterEach(async () => {
  await unloadShim()
  scratch?.cleanup()
  scratch = undefined
})

const SEED = '0123456789'

/** Runs `program` on Node and on the shim, each with `data.txt` holding the seed, and holds the answers equal. */
async function same (program: Program): Promise<unknown> {
  scratch = nodeScratch()
  const dir = scratch.dir
  const shim = (await loadShim('worker')).fs as unknown as Fs
  const onNode = await answer(nodeFs, (name) => join(dir, name), program)
  const onShim = await answer(shim, (name) => name, program)
  expect(onShim).toEqual(onNode)
  return onNode
}

async function answer (fs: Fs, at: (name: string) => string, program: Program): Promise<unknown> {
  fs.writeFileSync(at('data.txt'), SEED)
  try {
    return await program(fs, at)
  } catch (error) {
    const { code, syscall } = error as { code?: string, syscall?: string }
    return { threw: code, syscall }
  }
}

const call = async <T>(fs: Fs, name: keyof Fs, ...args: unknown[]): Promise<T> =>
  await new Promise<T>((resolve, reject) => {
    (fs[name] as (...a: unknown[]) => void)(...args, (error: Error | null, result: T) => { if (error !== null) reject(error); else resolve(result) })
  })

const openWith = async (family: Family, fs: Fs, path: string, flags: string | number): Promise<number> =>
  family === 'sync' ? fs.openSync(path, flags) : await call<number>(fs, 'open', path, flags)

const failureOf = async (run: () => unknown): Promise<string | undefined> => {
  try {
    await run()
    return undefined
  } catch (error) {
    return (error as { code?: string }).code
  }
}

/** Each call of one family on descriptor `fd`, twice where it moves the cursor, so the second starts where the first ended. */
const operations: Record<string, (family: Family, fs: Fs, fd: number) => Promise<unknown>> = {
  read: async (family, fs, fd) => {
    const out: unknown[] = []
    for (let i = 0; i < 2; i++) {
      const buffer = Buffer.alloc(3)
      const count = family === 'sync' ? fs.readSync(fd, buffer) : await call<number>(fs, 'read', fd, buffer, 0, 3, null)
      out.push([count, buffer.toString()])
    }
    return out
  },
  write: async (family, fs, fd) => {
    const out: unknown[] = []
    for (const text of ['ab', 'cd']) out.push(family === 'sync' ? fs.writeSync(fd, text) : await call<number>(fs, 'write', fd, text))
    return out
  },
  readv: async (family, fs, fd) => {
    const views = [Buffer.alloc(2), Buffer.alloc(3)]
    const count = family === 'sync' ? fs.readvSync(fd, views) : await call<number>(fs, 'readv', fd, views)
    return [count, views.map(String)]
  },
  writev: async (family, fs, fd) => {
    const views = [Buffer.from('xy'), Buffer.from('z')]
    return family === 'sync' ? fs.writevSync(fd, views) : await call<number>(fs, 'writev', fd, views)
  },
  stat: async (family, fs, fd) => {
    const stat = family === 'sync' ? fs.fstatSync(fd) : await call<nodeFs.Stats>(fs, 'fstat', fd)
    return [stat.size, stat.isFile()]
  },
  truncate: async (family, fs, fd) => {
    if (family === 'sync') fs.ftruncateSync(fd, 4); else await call(fs, 'ftruncate', fd, 4)
  },
  sync: async (family, fs, fd) => {
    if (family === 'sync') { fs.fsyncSync(fd); fs.fdatasyncSync(fd) } else { await call(fs, 'fsync', fd); await call(fs, 'fdatasync', fd) }
  },
  readFile: async (family, fs, fd) => {
    fs.readSync(fd, Buffer.alloc(2))
    return family === 'sync' ? fs.readFileSync(fd, 'utf8') : await call<string>(fs, 'readFile', fd, 'utf8')
  },
  appendFile: async (family, fs, fd) => {
    if (family === 'sync') fs.appendFileSync(fd, 'END'); else await call(fs, 'appendFile', fd, 'END')
  },
  writeFile: async (family, fs, fd) => {
    for (const text of ['AB', 'C']) if (family === 'sync') fs.writeFileSync(fd, text); else await call(fs, 'writeFile', fd, text)
  },
  close: async (family, fs, fd) => {
    if (family === 'sync') fs.closeSync(fd); else await call(fs, 'close', fd)
    return [
      await failureOf(() => fs.readSync(fd, Buffer.alloc(1))),
      await failureOf(async () => await call(fs, 'fstat', fd)),
      await failureOf(() => { fs.closeSync(fd) }),
      await failureOf(async () => await call(fs, 'close', fd))
    ]
  }
}

const pairs: ReadonlyArray<readonly [Family, Family]> = [['callback', 'sync'], ['sync', 'callback']]

describe.each(pairs)('a descriptor opened by the %s calls and used by the %s ones', (opener, user) => {
  it.each(Object.keys(operations))('%s, then the cursor and the file as they are left', async (name) => {
    await same(async (fs, at) => {
      const fd = await openWith(opener, fs, at('data.txt'), 'r+')
      const result = await operations[name]?.(user, fs, fd)
      // Where the descriptor is now, seen by the family that opened it.
      let next: unknown = 'closed'
      if (name !== 'close') {
        const buffer = Buffer.alloc(4)
        const count = opener === 'sync' ? fs.readSync(fd, buffer) : await call<number>(fs, 'read', fd, buffer, 0, 4, null)
        next = [count, buffer.toString('utf8', 0, count)]
        fs.closeSync(fd)
      }
      return [result, next, fs.readFileSync(at('data.txt'), 'utf8')]
    })
  })

  it.each(['w', 'w+', 'a', 'a+', 'wx', 'ax+'])('opened with %s, truncates and appends once', async (flags) => {
    await same(async (fs, at) => {
      const path = at(flags.includes('x') ? 'new.txt' : 'data.txt')
      const fd = await openWith(opener, fs, path, flags)
      for (const family of [opener, user]) if (family === 'sync') fs.writeSync(fd, 'one'); else await call(fs, 'write', fd, 'two')
      fs.closeSync(fd)
      return fs.readFileSync(path, 'utf8')
    })
  })

  it('a read on a write-only descriptor is EBADF', async () => {
    await same(async (fs, at) => {
      const fd = await openWith(opener, fs, at('data.txt'), 'w')
      const code = await failureOf(async () => { if (user === 'sync') fs.readSync(fd, Buffer.alloc(1)); else await call(fs, 'read', fd, Buffer.alloc(1), 0, 1, null) })
      fs.closeSync(fd)
      return code
    })
  })

  it('still reaches the file after it is renamed and unlinked', async () => {
    await same(async (fs, at) => {
      const fd = await openWith(opener, fs, at('data.txt'), 'r+')
      fs.renameSync(at('data.txt'), at('moved.txt'))
      if (user === 'sync') fs.writeSync(fd, 'R', 0); else await call(fs, 'write', fd, 'R', 0)
      fs.unlinkSync(at('moved.txt'))
      const buffer = Buffer.alloc(4)
      const count = opener === 'sync' ? fs.readSync(fd, buffer, 0, 4, 0) : await call<number>(fs, 'read', fd, buffer, 0, 4, 0)
      fs.closeSync(fd)
      return [count, buffer.toString(), fs.existsSync(at('data.txt'))]
    })
  })
})

describe('a program that reads with one family and then the other', () => {
  it('advances one cursor', async () => {
    await same(async (fs, at) => {
      const fd = fs.openSync(at('data.txt'), 'r')
      const parts: string[] = []
      const buffer = Buffer.alloc(2)
      for (const family of ['sync', 'callback', 'sync', 'callback'] as const) {
        const count = family === 'sync' ? fs.readSync(fd, buffer) : await call<number>(fs, 'read', fd, buffer, 0, 2, null)
        parts.push(buffer.toString('utf8', 0, count))
      }
      await promisify(fs.close)(fd)
      return parts
    })
  })
})

describe('a descriptor from fs.open on a page, which has no blocking side', () => {
  it('refuses a synchronous call by name, and closeSync closes it', async () => {
    const { fs } = await loadShim('page')
    await fs.promises.writeFile('page.txt', 'x')
    const handle = await fs.promises.open('page.txt', 'r+')
    for (const name of ['readSync', 'writeSync'] as const) {
      expect(() => { (fs[name] as (...args: unknown[]) => unknown)(handle.fd, Buffer.alloc(1)) }).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' }))
    }
    expect(() => { fs.fstatSync(handle.fd) }).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' }))
    fs.fchmodSync(handle.fd, 0o600)
    fs.closeSync(handle.fd)
  })
})
