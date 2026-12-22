// Reference: Node on Linux.
// What a descriptor does when calls on it are not awaited, when its file is renamed or replaced, and what `utimes` leaves
// alone, each beside Node's own `fs` in a folder of its own.

import nodeFs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim, type Fs } from './support/shim-on-disk.js'

const dirs: string[] = []

afterEach(async () => {
  await unloadShim()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type At = (name: string) => string
type Case = (fs: Fs, at: At) => unknown

/** `run` on the shim and on Node, each in an empty folder. */
async function beside (run: Case): Promise<[unknown, unknown]> {
  const { fs } = await loadShim('worker')
  const dir = mkdtempSync(join(tmpdir(), 'orivon-open-'))
  dirs.push(dir)
  return [await run(fs, (name) => name), await run(nodeFs as unknown as Fs, (name) => join(dir, name))]
}

const same = async (run: Case): Promise<void> => {
  const [ours, theirs] = await beside(run)
  expect(ours).toEqual(theirs)
}

const answered = async (run: (done: (error: unknown, value?: unknown) => void) => void): Promise<unknown> =>
  await new Promise((resolve) => { run((error, value) => { resolve(error == null ? value ?? null : (error as { code: string }).code) }) })

const code = (run: () => unknown): unknown => { try { run(); return null } catch (error) { return (error as { code: string }).code } }
const digits = Array.from({ length: 10 }, (_, i) => String(i))

describe('calls at the current position that are not awaited', () => {
  // Node's thread pool may run them in any order; here they run in the order they were made.
  it.each(['w', 'a'])('ten fs.write on a descriptor opened %s leave ten bytes, in order', async (flag) => {
    const [ours, theirs] = await beside(async (fs, at) => {
      const fd = fs.openSync(at('f'), flag)
      await Promise.all(digits.map(async (digit) => await answered((done) => { fs.write(fd, digit, done) })))
      fs.closeSync(fd)
      return fs.readFileSync(at('f'), 'utf8')
    })
    expect(ours).toBe('0123456789')
    expect([...theirs as string].sort().join('')).toBe(ours)
  })

  // Node's thread pool may run them in any order; here they run in the order they were made.
  it('ten FileHandle#write leave ten bytes, in order', async () => {
    const [ours, theirs] = await beside(async (fs, at) => {
      const handle = await fs.promises.open(at('f'), 'w')
      await Promise.all(digits.map(async (digit) => { await handle.write(digit) }))
      await handle.close()
      return fs.readFileSync(at('f'), 'utf8')
    })
    expect(ours).toBe('0123456789')
    expect([...theirs as string].sort().join('')).toBe(ours)
  })

  it('reads follow each other, and a write behind them follows them', async () => {
    const [ours] = await beside(async (fs, at) => {
      fs.writeFileSync(at('f'), 'abcdefghi')
      const fd = fs.openSync(at('f'), 'r+')
      const buffers = [Buffer.alloc(3), Buffer.alloc(3)]
      const reads = buffers.map(async (buffer) => await answered((done) => { fs.read(fd, buffer, 0, 3, null, done) }))
      const write = answered((done) => { fs.write(fd, 'XY', done) })
      await Promise.all([...reads, write])
      fs.closeSync(fd)
      return [buffers.map(String), fs.readFileSync(at('f'), 'utf8')]
    })
    expect(ours).toEqual([['abc', 'def'], 'abcdefXYi'])
  })

  it('writeSync behind an unanswered write does not land on its bytes', async () => {
    const [ours] = await beside(async (fs, at) => {
      const fd = fs.openSync(at('f'), 'w')
      const first = answered((done) => { fs.write(fd, 'async', done) })
      fs.writeSync(fd, 'SYNC')
      await first
      fs.closeSync(fd)
      return fs.readFileSync(at('f'), 'utf8')
    })
    expect(ours).toBe('asyncSYNC')
  })
})

describe('a+', () => {
  it('reads from the start, writes at the end, and reads on from there', async () => {
    await same(async (fs, at) => {
      fs.writeFileSync(at('f'), 'abc')
      const fd = fs.openSync(at('f'), 'a+')
      const first = Buffer.alloc(2)
      fs.readSync(fd, first)
      fs.writeSync(fd, 'X')
      const after = fs.readSync(fd, Buffer.alloc(3))
      await answered((done) => { fs.write(fd, 'Y', done) })
      fs.closeSync(fd)
      const handle = await fs.promises.open(at('f'), 'a+')
      const whole = await handle.readFile('utf8')
      await handle.close()
      return [String(first), after, whole, fs.readFileSync(at('f'), { flag: 'a+', encoding: 'utf8' })]
    })
  })
})

describe('a descriptor whose path changes', () => {
  it('keeps its mode and times with its file over a rename', async () => {
    await same(async (fs, at) => {
      const fd = fs.openSync(at('tmp'), 'w')
      fs.writeSync(fd, 'x')
      fs.renameSync(at('tmp'), at('out'))
      fs.fchmodSync(fd, 0o600)
      fs.futimesSync(fd, 1000, 2000)
      const stat = fs.statSync(at('out'))
      const own = fs.fstatSync(fd)
      fs.closeSync(fd)
      fs.writeFileSync(at('tmp'), 'new')
      return [stat!.mode & 0o777, stat!.mtimeMs, own.mode & 0o777, own.mtimeMs, own.ino === stat!.ino, (fs.statSync(at('tmp'))!.mode & 0o777) === 0o600]
    })
  })

  it.each(['rename', 'unlink', 'rename over'])('keeps them to itself after a %s', async (how) => {
    await same(async (fs, at) => {
      const handle = await fs.promises.open(at('log'), 'a')
      if (how === 'rename') await fs.promises.rename(at('log'), at('log.1'))
      else if (how === 'unlink') await fs.promises.unlink(at('log'))
      if (how !== 'rename over') await fs.promises.writeFile(at('log'), 'fresh content')
      else { await fs.promises.writeFile(at('other'), 'fresh content'); await fs.promises.rename(at('other'), at('log')) }
      await handle.utimes(1000, 2000)
      await handle.chmod(0o600)
      const own = await handle.stat()
      await handle.close()
      const fresh = fs.statSync(at('log'))
      return [fs.readFileSync(at('log'), 'utf8'), own.mtimeMs, own.mode & 0o777, own.size, fresh!.mtimeMs === 2_000_000, (fresh!.mode & 0o777) === 0o600]
    })
  })
})

describe('utimes to about now', () => {
  it('writes no byte of the file', async () => {
    const { fs, calls } = await loadShim('worker')
    fs.writeFileSync('f', 'abc')
    fs.writeFileSync('empty', '')
    const fd = fs.openSync('f', 'r+')
    const now = new Date()
    calls.length = 0
    fs.utimesSync('empty', now, now)
    fs.futimesSync(fd, now, now)
    await fs.promises.utimes('f', now, now)
    expect(calls.filter((call) => /^(open|writeFile|rm) (?!\.orivon-shim)/.test(call))).toEqual([])
    expect(Math.abs(fs.statSync('f')!.mtimeMs - now.getTime())).toBeLessThan(0.01)
    fs.closeSync(fd)
  })
})

describe('modes a call makes', () => {
  it('mkdtemp makes a folder 700, and createWriteStream keeps its mode', async () => {
    await same(async (fs, at) => {
      const made = fs.mkdtempSync(at('t-'))
      const promised = await fs.promises.mkdtemp(at('u-'))
      const stream = fs.createWriteStream(at('s'), { mode: 0o600 })
      await new Promise((resolve) => { stream.end('x', resolve as () => void) })
      return [made, promised, at('s')].map((path) => fs.statSync(path)!.mode & 0o777)
    })
  })
})

describe('a symbolic link', () => {
  it('is EEXIST to an exclusive create and to mkdir, dangling included', async () => {
    await same(async (fs, at) => {
      fs.symlinkSync('t', at('l'))
      return [
        code(() => { fs.writeFileSync(at('l'), 'x', { flag: 'wx' }) }),
        code(() => fs.openSync(at('l'), 'wx')),
        code(() => fs.mkdirSync(at('l'))),
        await answered((done) => { fs.open(at('l'), 'ax', done) }),
        await answered((done) => { fs.mkdir(at('l'), done) }),
        fs.existsSync(at('t'))
      ]
    })
  })

  it('is ELOOP to O_NOFOLLOW, and a file is not', async () => {
    await same(async (fs, at) => {
      fs.writeFileSync(at('t'), 'x')
      fs.symlinkSync('t', at('l'))
      const flags = nodeFs.constants.O_RDONLY | nodeFs.constants.O_NOFOLLOW
      return [
        code(() => fs.openSync(at('l'), flags)),
        await answered((done) => { fs.open(at('l'), flags, done) }),
        code(() => { fs.closeSync(fs.openSync(at('t'), flags)) })
      ]
    })
  })
})
