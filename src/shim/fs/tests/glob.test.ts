// `fs.glob`, `fs.globSync` and `fs.promises.glob` against a real directory (tests/support/real-disk-fs.ts), as the shim's fs
// sees it. The cases are Node 24.11.1's own (tests/support/glob-cases.ts, from its test-fs-glob.mjs), run through each of the
// three functions, with a path and with a `file:` URL as `cwd`, with `withFileTypes`, and with `exclude`. A second tree with no
// link is read by real Node beside the shim, which has to find the same paths in the same order, and the errors of a bad
// argument are compared with Node's word for word.

import * as nodeFs from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { NodeDirent } from '../stats.js'
import { EXCLUDED, PATTERNS } from './support/glob-cases.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Matches = string[] | NodeDirent[]

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

/** The shim's fs over a fresh directory; the Worker's synchronous channel is there unless `withTwin` is false. */
async function load (withTwin = true): Promise<{ fs: Fs, disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = (withTwin ? { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } : made.orivon) as Orivon
  return { fs: await import('../fs.js'), disk: made }
}

const FILES = [
  'a/.abcdef/x/y/z/a', 'a/abcdef/g/h', 'a/abcfed/g/h', 'a/b/c/d', 'a/bc/e/f', 'a/c/d/c/b', 'a/cb/e/f', 'a/x/.y/b', 'a/z/.y/b'
]

/** Node's fixture: nine files under `fixtures/a`, a link that loops back (`a/symlink/a/b/c` -> `../..`), and seven folders in `abs/`. */
async function fixture (fs: Fs): Promise<void> {
  for (const file of FILES) {
    await fs.promises.mkdir(dirname(`fixtures/${file}`), { recursive: true })
    await fs.promises.writeFile(`fixtures/${file}`, 'i like tests')
  }
  await fs.promises.mkdir('fixtures/a/symlink/a/b', { recursive: true })
  await fs.promises.symlink('../..', 'fixtures/a/symlink/a/b/c', 'dir')
  for (const name of ['foo', 'bar', 'baz', 'asdf', 'quux', 'qwer', 'rewq']) await fs.promises.mkdir(`abs/${name}`, { recursive: true })
}

async function collect<T> (iterator: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of iterator) out.push(item)
  return out
}

/** `fs.glob` as a promise. */
async function viaCallback (fs: Fs, pattern: string | readonly string[], options: object): Promise<Matches> {
  return await new Promise((resolve, reject) => {
    ;(fs.glob as unknown as (...args: unknown[]) => void)(pattern, options, (error: Error | null, matches: Matches) => { if (error !== null) reject(error); else resolve(matches) })
  })
}

type Way = 'glob' | 'globSync' | 'promises.glob'
const WAYS: readonly Way[] = ['glob', 'globSync', 'promises.glob']

async function run (fs: Fs, way: Way, pattern: string | readonly string[], options: object): Promise<Matches> {
  if (way === 'globSync') return (fs.globSync as unknown as (...args: unknown[]) => Matches)(pattern, options)
  if (way === 'glob') return await viaCallback(fs, pattern, options)
  return await collect((fs.promises.glob as unknown as (...args: unknown[]) => AsyncIterable<string | NodeDirent>)(pattern, options)) as Matches
}

const sorted = (matches: readonly string[]): string[] => [...matches].sort()
const FIXTURES_URL = new URL('file:///orivon/app/fixtures')

describe('Node\'s own cases of fs.glob', { timeout: 60_000 }, () => {
  for (const way of WAYS) {
    it(`${way} finds, for each pattern, the paths Node finds`, async () => {
      const { fs } = await load()
      await fixture(fs)
      for (const [pattern, expected] of PATTERNS) {
        expect(sorted(await run(fs, way, pattern, { cwd: 'fixtures' }) as string[]), pattern).toEqual(sorted(expected))
      }
    })

    it(`${way} takes a file: URL as cwd and an absolute one`, async () => {
      const { fs } = await load()
      await fixture(fs)
      for (const [pattern, expected] of PATTERNS) {
        expect(sorted(await run(fs, way, pattern, { cwd: FIXTURES_URL }) as string[]), pattern).toEqual(sorted(expected))
      }
      expect(sorted(await run(fs, way, 'a/b/**', { cwd: '/orivon/app/fixtures' }) as string[])).toEqual(['a/b', 'a/b/c', 'a/b/c/d'])
    })

    it(`${way} answers entries with withFileTypes, and the exclude function is told entries`, async () => {
      const { fs } = await load()
      // The class of the module graph this test loaded, not the one the file imported before the graph was reset.
      const { Dirent } = await import('../stats.js')
      await fixture(fs)
      const told: unknown[] = []
      for (const [pattern, expected] of PATTERNS) {
        const matches = await run(fs, way, pattern, { cwd: '/orivon/app/fixtures', withFileTypes: true, exclude: (value: unknown) => { told.push(value); return false } }) as NodeDirent[]
        expect(matches.every((entry) => entry instanceof Dirent), pattern).toBe(true)
        const named = matches.map((entry) => posix.join(entry.parentPath, entry.name).replace('/orivon/app/fixtures/', '')).sort()
        expect(named, pattern).toEqual(sorted(expected.map((path) => (path.startsWith('/') ? path : posix.join(path)))))
      }
      expect(told.every((value) => value instanceof Dirent)).toBe(true)
    })

    it(`${way} leaves out everything the exclude patterns name, and keeps the rest`, async () => {
      const { fs } = await load()
      await fixture(fs)
      for (const [pattern, expected] of PATTERNS) {
        expect(await run(fs, way, pattern, { cwd: 'fixtures', exclude: expected }), pattern).toEqual([])
      }
      for (const [pattern, exclude, remaining] of EXCLUDED) {
        expect(sorted(await run(fs, way, pattern, { cwd: 'fixtures', exclude }) as string[]), `${String(pattern)} without ${String(exclude)}`).toEqual(sorted(remaining))
      }
    })
  }

  it('tells a symbolic link a file from a folder as lstat does: the link of the fixture is neither', async () => {
    const { fs } = await load()
    await fixture(fs)
    const [entry] = fs.globSync('a/symlink', { cwd: 'fixtures', withFileTypes: true })
    expect(entry?.isDirectory()).toBe(true)
    const [link] = fs.globSync('a/symlink/a/b/c', { cwd: 'fixtures', withFileTypes: true })
    expect(link?.isSymbolicLink()).toBe(true)
    expect(link?.isDirectory()).toBe(false)
  })
})

// The shim walks as Node on Linux does; Node on macOS and Windows matches names without case on their disks, and Windows
// answers its own separator, so the comparison runs on a Linux host.
describe.skipIf(!HOST_IS_LINUX)('against real Node, on a tree with no link', () => {
  const PLAIN = ['one.txt', 'two.md', '.hidden/x.txt', 'src/a.ts', 'src/b.ts', 'src/deep/c.ts', 'src/deep/d.js', 'docs/readme.md', 'docs/guide/start.md', 'Upper.TXT']
  const PATTERNS_BESIDE = [
    '*', '*.txt', '**', '**/*', '**/*.ts', '**/*.{ts,js}', 'src/**', 'src/*/*.ts', '**/deep/*', '*/', '**/*/', '.*', '.hidden/*', '**/.hidden/**',
    'docs/**/*.md', '!(src)/**', '+(src|docs)/*', 'src/../docs/*', './src/*.ts', '../plain/one.txt', 'src', 'nothing', 'src/**/a.ts', '**/[ab].ts', '**/?.ts', ['*.txt', '*.md'], ['src/*', 'docs/*']
  ]

  async function plain (): Promise<{ fs: Fs, real: string }> {
    const { fs, disk } = await load()
    for (const file of PLAIN) {
      await fs.promises.mkdir(dirname(`plain/${file}`), { recursive: true })
      await fs.promises.writeFile(`plain/${file}`, 'x')
    }
    return { fs, real: join(disk.root, 'plain') }
  }

  it('globSync finds the same paths in the same order', async () => {
    const { fs, real } = await plain()
    for (const pattern of PATTERNS_BESIDE) {
      expect(fs.globSync(pattern, { cwd: 'plain' }), String(pattern)).toEqual(nodeFs.globSync(pattern, { cwd: real }))
    }
  })

  it('glob and promises.glob find the same paths', async () => {
    const { fs, real } = await plain()
    for (const pattern of PATTERNS_BESIDE) {
      const expected = sorted(nodeFs.globSync(pattern, { cwd: real }))
      expect(sorted(await run(fs, 'glob', pattern, { cwd: 'plain' }) as string[]), String(pattern)).toEqual(expected)
      expect(sorted(await run(fs, 'promises.glob', pattern, { cwd: 'plain' }) as string[]), String(pattern)).toEqual(expected)
    }
  })

  it('withFileTypes names the same entries, and the entries know what they are', async () => {
    const { fs, real } = await plain()
    const ours = fs.globSync('**/*', { cwd: 'plain', withFileTypes: true })
    const theirs = nodeFs.globSync('**/*', { cwd: real, withFileTypes: true })
    expect(ours.map((entry) => entry.name)).toEqual(theirs.map((entry) => entry.name))
    expect(ours.map((entry) => entry.isDirectory())).toEqual(theirs.map((entry) => entry.isDirectory()))
    expect(ours.map((entry) => entry.isFile())).toEqual(theirs.map((entry) => entry.isFile()))
  })

  it('a pattern array is one walk, a path matched twice comes back once, and a pattern that finds nothing finds nothing', async () => {
    const { fs, real } = await plain()
    expect(fs.globSync(['src/*.ts', '**/a.ts'], { cwd: 'plain' })).toEqual(nodeFs.globSync(['src/*.ts', '**/a.ts'], { cwd: real }))
    expect(fs.globSync([], { cwd: 'plain' })).toEqual([])
    expect(fs.globSync('', { cwd: 'plain' })).toEqual(nodeFs.globSync('', { cwd: real }))
    expect(fs.globSync('*', { cwd: 'plain/missing' })).toEqual([])
    expect(fs.globSync('*', { cwd: 'plain/one.txt' })).toEqual(nodeFs.globSync('*', { cwd: join(real, 'one.txt') }))
  })

  it('an exclude function is told each name, and a name it says yes to takes its folder out of the walk', async () => {
    const { fs, real } = await plain()
    const exclude = (name: unknown): boolean => name === 'src' || name === 'guide'
    expect(fs.globSync('**/*', { cwd: 'plain', exclude })).toEqual(nodeFs.globSync('**/*', { cwd: real, exclude: exclude as (name: string) => boolean }))
  })
})

describe('the arguments of a call', () => {
  /** What a call throws, as Node's word for it: the code and the message. */
  function thrownBy (call: () => unknown): { code: string | undefined, message: string } | undefined {
    try { call() } catch (error) { return { code: (error as { code?: string }).code, message: (error as Error).message } }
    return undefined
  }

  const BAD: Array<[string, unknown[]]> = [
    ['a number as the pattern', [5]],
    ['null as the pattern', [null]],
    ['no pattern', []],
    ['a number in the list of patterns', [[1]]],
    ['a number as the options', ['*', 5]],
    ['null as the options', ['*', null]],
    ['a number as exclude', ['*', { exclude: 5 }]],
    ['a number in the exclude patterns', ['*', { exclude: [1] }]],
    ['a number as cwd', ['*', { cwd: 5 }]],
    ['an http URL as cwd', ['*', { cwd: new URL('http://example.com/') }]]
  ]

  it('globSync fails a bad argument with Node\'s error', async () => {
    const { fs } = await load()
    for (const [what, args] of BAD) {
      const beside = thrownBy(() => (nodeFs.globSync as (...a: unknown[]) => unknown)(...args))
      expect(beside, what).not.toBeUndefined()
      expect(thrownBy(() => (fs.globSync as (...a: unknown[]) => unknown)(...args)), what).toEqual(beside)
    }
  })

  it('glob throws a bad pattern, options and exclude where it is called, a bad cwd to its callback, and a missing callback first of all', async () => {
    const { fs } = await load()
    const call = (...args: unknown[]): unknown => (fs.glob as (...a: unknown[]) => unknown)(...args)
    const nodeCall = (...args: unknown[]): unknown => (nodeFs.glob as (...a: unknown[]) => unknown)(...args)
    const done = (): void => {}
    for (const args of [[5], [null], [[1]], ['*', 5], ['*', { exclude: 5 }], ['*', { exclude: [1] }], ['*'], ['*', {}], ['*', 'x'], ['*', 1, 5]]) {
      expect(thrownBy(() => call(...args, ...(args.length > 1 && typeof args[1] === 'object' && args[1] !== null && !('exclude' in args[1]) ? [] : [done]))), JSON.stringify(args))
        .toEqual(thrownBy(() => nodeCall(...args, ...(args.length > 1 && typeof args[1] === 'object' && args[1] !== null && !('exclude' in args[1]) ? [] : [done]))))
    }
    const error = await new Promise<Error>((resolve) => { call('*', { cwd: 5 }, (failure: Error) => { resolve(failure) }) })
    const beside = await new Promise<Error>((resolve) => { nodeCall('*', { cwd: 5 }, (failure: Error) => { resolve(failure) }) })
    expect({ code: (error as { code?: string }).code, message: error.message }).toEqual({ code: (beside as { code?: string }).code, message: beside.message })
  })

  it('promises.glob is an async generator: a bad argument rejects the first next(), not the call', async () => {
    const { fs } = await load()
    for (const [what, args] of BAD.filter(([, list]) => list.length > 0)) {
      const walk = (fs.promises.glob as unknown as (...a: unknown[]) => AsyncGenerator<string>)(...args)
      expect(Object.prototype.toString.call(walk), what).toBe('[object AsyncGenerator]')
      const failure = await walk.next().then(() => undefined, (error: Error & { code?: string }) => ({ code: error.code, message: error.message }))
      const nodeWalk = (nodeFs.promises.glob as unknown as (...a: unknown[]) => AsyncGenerator<string>)(...args)
      expect(failure, what).toEqual(await nodeWalk.next().then(() => undefined, (error: Error & { code?: string }) => ({ code: error.code, message: error.message })))
    }
  })

  it('has the functions\' length and name Node\'s have, and a glob that stops early leaves the walk', async () => {
    const { fs } = await load()
    await fixture(fs)
    expect([fs.glob.length, fs.globSync.length, fs.promises.glob.length]).toEqual([nodeFs.glob.length, nodeFs.globSync.length, nodeFs.promises.glob.length])
    expect([fs.glob.name, fs.globSync.name, fs.promises.glob.name]).toEqual(['glob', 'globSync', 'glob'])
    const walk = fs.promises.glob('a/**', { cwd: 'fixtures' })
    expect((await walk.next()).done).toBe(false)
    expect(await walk.return(undefined)).toEqual({ done: true, value: undefined })
    expect(await walk.next()).toEqual({ done: true, value: undefined })
    const named = await import('../promises.js')
    expect(named.glob).toBe(fs.promises.glob)
    expect((fs.default as unknown as { glob: unknown, globSync: unknown }).globSync).toBe(fs.globSync)
  })
})

describe('what the shim cannot see', () => {
  it('lists no folder but the ones inside the root: a pattern that must list the app\'s root fails as readdir of it does', async () => {
    const { fs } = await load()
    await fixture(fs)
    const root = { code: 'EACCES', syscall: 'scandir' }
    expect(() => fs.globSync('*')).toThrow(expect.objectContaining(root))
    expect(() => fs.globSync('**/*.txt', { cwd: '.' })).toThrow(expect.objectContaining(root))
    await expect(collect(fs.promises.glob('*'))).rejects.toMatchObject(root)
    await expect(viaCallback(fs, '/orivon/app/*', {})).rejects.toMatchObject(root)
    // A pattern that names its first folder reaches the files without listing the root.
    expect(fs.globSync('fixtures/a/b/**')).toEqual(['fixtures/a/b', 'fixtures/a/b/c', 'fixtures/a/b/c/d'])
    expect(fs.globSync('/orivon/app/abs/*').sort()).toEqual(['foo', 'bar', 'baz', 'asdf', 'quux', 'qwer', 'rewq'].sort().map((name) => `/orivon/app/abs/${name}`))
  })

  it('finds nothing outside the app\'s files and the folders above them', async () => {
    const { fs } = await load()
    expect(fs.globSync('/orivon/*', { cwd: '.' })).toEqual(['/orivon/app'])
    expect(() => fs.globSync('/etc/*')).toThrow(expect.objectContaining({ code: 'EACCES' }))
    expect(await collect(fs.promises.glob('/etc/*'))).toEqual([])
  })

  it('needs the synchronous channel for globSync, as readdirSync does, and not for glob', async () => {
    const { fs } = await load(false)
    await fixture(fs)
    expect(() => fs.globSync('*', { cwd: 'fixtures' })).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' }))
    expect(sorted(await viaCallback(fs, 'a/*', { cwd: 'fixtures' }) as string[])).toEqual(['a/abcdef', 'a/abcfed', 'a/b', 'a/bc', 'a/c', 'a/cb', 'a/symlink', 'a/x', 'a/z'])
  })

  it('walks a folder the person picked with glob, and refuses globSync on one: a pick has no synchronous wire', async () => {
    const { fs } = await load()
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const { createFakeDirectoryHandle } = await import('../../tests/support/fake-directory-handle.js')
    const folder = registerPickedDirectory(createFakeDirectoryHandle().handle)
    expect(() => fs.globSync('*', { cwd: folder })).toThrow(expect.objectContaining({ code: 'ENOSYS' }))
    expect(() => fs.globSync(`${folder}/*`)).toThrow(expect.objectContaining({ code: 'ENOSYS' }))
    expect(await viaCallback(fs, '*', { cwd: folder })).toEqual([])
  })
})
