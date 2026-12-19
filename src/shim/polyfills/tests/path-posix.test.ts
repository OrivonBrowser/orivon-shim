// `path` and `path.posix` are Node 24.11.1's own POSIX code (path-node.ts), so each answer and each error is held to
// Node's: first to the calls Node's test-path-*.js make (path-posix-cases.ts, with Node's answers), then, where this
// machine runs that Node on Linux, to Node beside it over thousands of generated paths and over every kind of value
// that is no path.

import nodePath from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import path, * as pathNamespace from '../path.js'
import { CASES_CWD, type PathFunction } from './path-win32-cases.js'
import { POSIX_CASES } from './path-posix-cases.js'
import { disagreements, generatedPath, generator, NO_PATHS, thrown, type Flavour } from './path-support.js'

const posix = path as unknown as Flavour
const nodePosix = nodePath.posix as unknown as Flavour

/** Node's own `posix` reads the host in two places (the working directory, a case-insensitive glob), so it is the reference on Linux only. */
const MEASURED_HERE = process.versions.node === '24.11.1' && process.platform === 'linux'

const FUNCTIONS = [
  'resolve', 'normalize', 'isAbsolute', 'join', 'relative', 'toNamespacedPath', 'dirname', 'basename', 'extname', 'format', 'parse',
  'matchesGlob'
]

beforeEach(() => { vi.spyOn(process, 'cwd').mockReturnValue(CASES_CWD) })
afterEach(() => { vi.restoreAllMocks() })

describe('path.posix answers what Node answers to the calls of its own tests', () => {
  const functions = [...new Set(POSIX_CASES.map(([fn]) => fn))] as PathFunction[]

  it('covers every function the POSIX flavour has apart from the namespace one and the glob one', () => {
    expect([...functions].sort()).toEqual(['basename', 'dirname', 'extname', 'format', 'isAbsolute', 'join', 'normalize', 'parse', 'relative', 'resolve'])
  })

  it.each(functions)('%s', (fn) => {
    const own = POSIX_CASES.filter(([name]) => name === fn)
    const wrong = own
      .map(([, args, expected]) => ({ args, expected, actual: posix[fn]?.(...args) }))
      .filter(({ expected, actual }) => JSON.stringify(actual) !== JSON.stringify(expected))
    expect(wrong).toEqual([])
    expect(own.length).toBeGreaterThan(4)
  })

  it('answers the same through path.posix, the one module the two names stand for', () => {
    const own = POSIX_CASES.filter(([name]) => name === 'format' || name === 'parse' || name === 'resolve')
    for (const [fn, args, expected] of own) {
      expect(JSON.stringify((posix.posix as unknown as Flavour)[fn]?.(...args)), fn).toBe(JSON.stringify(expected))
    }
  })
})

describe('path.format adds the dot of an extension that has none', () => {
  it('as Node does, which path-browserify did not', () => {
    expect(posix.format?.({ root: '/', name: 'n', ext: 'txt' })).toBe('/n.txt')
    expect(posix.format?.({ name: 'x', ext: 'png' })).toBe('x.png')
    expect(posix.format?.({ name: 'x', ext: '.png' })).toBe('x.png')
    expect(posix.format?.({ dir: '/a', base: 'b.c', ext: 'ignored' })).toBe('/a/b.c')
    expect(posix.format?.({ root: '/', dir: '/', base: 'b' })).toBe('/b')
  })
})

describe('path.resolve with a working directory that is no absolute path', () => {
  it('answers "." for nothing, and what is left of the arguments for the rest, as Node does', () => {
    vi.spyOn(process, 'cwd').mockReturnValue('')
    expect([posix.resolve?.(), posix.resolve?.(''), posix.resolve?.('', ''), posix.resolve?.('a'), posix.resolve?.('a/..'), posix.resolve?.('/x', 'y'), posix.resolve?.('..'), posix.resolve?.('../a/b')])
      .toEqual(['.', '.', '.', 'a', '.', '/x/y', '..', '../a/b'])
    vi.spyOn(process, 'cwd').mockReturnValue('rel/dir')
    expect([posix.resolve?.(), posix.resolve?.(''), posix.resolve?.('a'), posix.resolve?.('..')]).toEqual(['rel/dir', 'rel/dir', 'rel/dir/a', 'rel'])
  })

  it.skipIf(!MEASURED_HERE)('answers as the Node of this machine does', () => {
    for (const cwd of ['', 'rel/dir', '/', '/work']) {
      vi.spyOn(process, 'cwd').mockReturnValue(cwd)
      for (const args of [[], [''], ['', ''], ['.'], ['a'], ['a', 'b'], ['..'], ['../a'], ['/x'], ['x', '/y', 'z'], ['a/..'], ['a', '..', '..']]) {
        expect(posix.resolve?.(...args), `${JSON.stringify(cwd)} ${JSON.stringify(args)}`).toBe(nodePosix.resolve?.(...args))
      }
    }
  })
})

describe('the members and the links between the flavours', () => {
  it('has the members of Node\'s path.posix, in its order', () => {
    expect(Object.keys(posix)).toEqual([
      'resolve', 'normalize', 'isAbsolute', 'join', 'relative', 'toNamespacedPath', 'dirname', 'basename', 'extname', 'format',
      'parse', 'matchesGlob', 'sep', 'delimiter', 'win32', 'posix', '_makeLong'
    ])
    expect(Object.keys(posix)).toEqual(Object.keys(nodePosix))
  })

  it('has the separators of POSIX', () => {
    expect(posix.sep).toBe('/')
    expect(posix.delimiter).toBe(':')
  })

  it('is its own posix, and the module\'s named exports are its members', () => {
    expect(posix.posix).toBe(posix)
    expect(pathNamespace.default).toBe(path)
    expect(pathNamespace.posix).toBe(path)
    for (const member of [...FUNCTIONS, 'sep', 'delimiter']) {
      expect((pathNamespace as unknown as Flavour)[member], member).toBe(posix[member])
    }
    expect(pathNamespace._makeLong).toBe(pathNamespace.toNamespacedPath)
  })

  it('has functions named and counted as Node\'s are', () => {
    const named = Object.fromEntries(FUNCTIONS.map((member) => [member, `${posix[member]?.name}/${posix[member]?.length}`]))
    expect(named).toEqual({
      resolve: 'resolve/0', normalize: 'normalize/1', isAbsolute: 'isAbsolute/1', join: 'join/0', relative: 'relative/2',
      toNamespacedPath: 'toNamespacedPath/1', dirname: 'dirname/1', basename: 'basename/2', extname: 'extname/1',
      format: 'bound _format/1', parse: 'parse/1', matchesGlob: 'matchesGlob/2'
    })
    expect(posix._makeLong?.name).toBe('toNamespacedPath')
  })

  it.skipIf(!MEASURED_HERE)('has functions named and counted as the Node of this machine\'s are', () => {
    for (const member of [...FUNCTIONS, '_makeLong']) {
      expect(`${posix[member]?.name}/${posix[member]?.length}`, member).toBe(`${nodePosix[member]?.name}/${nodePosix[member]?.length}`)
    }
  })
})

describe('toNamespacedPath and _makeLong (test-path-makelong.js)', () => {
  it('answer what they are given, as Node\'s POSIX flavour does', () => {
    const emptyObject = {}
    for (const name of ['toNamespacedPath', '_makeLong']) {
      expect(posix[name]?.('/foo/bar'), name).toBe('/foo/bar')
      expect(posix[name]?.('foo/bar'), name).toBe('foo/bar')
      expect(posix[name]?.(''), name).toBe('')
      expect(posix[name]?.(null), name).toBe(null)
      expect(posix[name]?.(1), name).toBe(1)
      expect(posix[name]?.(), name).toBe(undefined)
      expect(posix[name]?.(emptyObject), name).toBe(emptyObject)
    }
  })
})

describe('the arguments of path.posix (test-path.js)', () => {
  const invalid = [true, false, 7, null, {}, undefined, [], Number.NaN]
  const calls: Array<[string, (value: unknown) => unknown]> = [
    ['join', (value) => posix.join?.(value)],
    ['join second', (value) => posix.join?.('a', value)],
    ['resolve', (value) => posix.resolve?.(value)],
    ['resolve second', (value) => posix.resolve?.('a', value)],
    ['normalize', (value) => posix.normalize?.(value)],
    ['isAbsolute', (value) => posix.isAbsolute?.(value)],
    ['relative from', (value) => posix.relative?.(value, 'foo')],
    ['relative to', (value) => posix.relative?.('foo', value)],
    ['parse', (value) => posix.parse?.(value)],
    ['dirname', (value) => posix.dirname?.(value)],
    ['basename', (value) => posix.basename?.(value)],
    ['extname', (value) => posix.extname?.(value)],
    ['matchesGlob path', (value) => posix.matchesGlob?.(value, '*')],
    ['matchesGlob pattern', (value) => posix.matchesGlob?.('a', value)]
  ]

  it.each(calls)('%s throws ERR_INVALID_ARG_TYPE for a value that is no string', (label, call) => {
    for (const value of invalid) {
      expect(thrown(() => call(value)), `${label}(${String(value)})`).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    }
  })

  it('basename takes an undefined suffix and refuses any other that is no string', () => {
    expect(posix.basename?.('foo', undefined)).toBe('foo')
    for (const value of invalid.filter((each) => each !== undefined)) {
      expect(thrown(() => posix.basename?.('foo', value)), String(value)).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    }
  })

  it('format refuses what is no object', () => {
    for (const value of [null, undefined, 1, true, 'a string', [], () => {}]) {
      expect(thrown(() => posix.format?.(value)), String(value)).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    }
  })

  it('words the error as Node does, and names the argument', () => {
    expect(thrown(() => posix.join?.(1))).toEqual({
      name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "path" argument must be of type string. Received type number (1)'
    })
    expect(thrown(() => posix.resolve?.(null))?.message).toBe('The "paths[0]" argument must be of type string. Received null')
    expect(thrown(() => posix.resolve?.('a', 1))?.message).toBe('The "paths[1]" argument must be of type string. Received type number (1)')
    expect(thrown(() => posix.relative?.('a'))?.message).toBe('The "to" argument must be of type string. Received undefined')
    expect(thrown(() => posix.basename?.('a', 1))?.message).toBe('The "suffix" argument must be of type string. Received type number (1)')
    expect(thrown(() => posix.format?.(null))?.message).toBe('The "pathObject" argument must be of type object. Received null')
    expect(thrown(() => posix.format?.([]))?.message).toBe('The "pathObject" argument must be of type object. Received an instance of Array')
    expect(thrown(() => posix.format?.('it\'s "x"'))?.message)
      .toBe('The "pathObject" argument must be of type object. Received type string ("it\'s \\"x\\"")')
    expect(thrown(() => posix.dirname?.(10n))?.message).toBe('The "path" argument must be of type string. Received type bigint (10n)')
    expect(thrown(() => posix.extname?.(-0))?.message).toBe('The "path" argument must be of type string. Received type number (-0)')
  })

  it.skipIf(!MEASURED_HERE)('words every error as the Node of this machine does', () => {
    const second: Record<string, (value: unknown) => unknown> = {
      basename: (value) => posix.basename?.('a', value),
      relative: (value) => posix.relative?.('a', value),
      join: (value) => posix.join?.('a', value),
      resolve: (value) => posix.resolve?.('a', value)
    }
    const nodeSecond: Record<string, (value: unknown) => unknown> = {
      basename: (value) => nodePosix.basename?.('a', value),
      relative: (value) => nodePosix.relative?.('a', value),
      join: (value) => nodePosix.join?.('a', value),
      resolve: (value) => nodePosix.resolve?.('a', value)
    }
    for (const value of NO_PATHS) {
      for (const fn of ['join', 'resolve', 'normalize', 'isAbsolute', 'parse', 'dirname', 'basename', 'extname', 'format', 'toNamespacedPath']) {
        expect(thrown(() => posix[fn]?.(value)), `${fn}(${String(value)})`).toEqual(thrown(() => nodePosix[fn]?.(value)))
      }
      for (const fn of Object.keys(second)) {
        expect(thrown(() => second[fn]?.(value)), `${fn}('a', ${String(value)})`).toEqual(thrown(() => nodeSecond[fn]?.(value)))
      }
      expect(thrown(() => posix.relative?.(value, 'a')), `relative(${String(value)}, 'a')`).toEqual(thrown(() => nodePosix.relative?.(value, 'a')))
      expect(thrown(() => posix.matchesGlob?.(value, '*')), `matchesGlob(${String(value)}, '*')`).toEqual(thrown(() => nodePosix.matchesGlob?.(value, '*')))
      expect(thrown(() => posix.matchesGlob?.('a', value)), `matchesGlob('a', ${String(value)})`).toEqual(thrown(() => nodePosix.matchesGlob?.('a', value)))
    }
  })
})

const PIECES = [
  'a', 'b', 'foo', '.', '..', '...', '/', '//', '///', '/./', '/../', '.txt', 'x.y', '.hidden', 'a.', '.b.', '~', ' ', '\\', ':', 'C:',
  '\\\\', 'é', 'file.tar.gz', '*'
]

describe.skipIf(!MEASURED_HERE)('path.posix beside the Node of this machine, over generated paths', () => {
  const next = generator(24_11_1)
  const anyPath = (): string => generatedPath(PIECES, next)
  const singles = Array.from({ length: 4000 }, () => [anyPath()] as const)
  const pairs = Array.from({ length: 3000 }, () => [anyPath(), anyPath()] as const)
  const triples = Array.from({ length: 2000 }, () => [anyPath(), anyPath(), anyPath()] as const)
  /** Each path with a suffix cut from its own end, the case a suffix matches. */
  const withOwnSuffix = singles.map(([each]) => [each, each.slice(Math.floor(next() * (each.length + 1)))] as const)

  /** The first inputs on which the shim and Node answer differently. */
  const differ = (inputs: ReadonlyArray<readonly unknown[]>, fn: string): unknown[] => disagreements(posix, nodePosix, inputs, fn)

  it.each(['normalize', 'isAbsolute', 'dirname', 'basename', 'extname', 'toNamespacedPath', 'parse'])('%s of one path', (fn) => {
    expect(differ(singles, fn)).toEqual([])
  })

  it.each(['basename', 'join', 'resolve', 'relative', 'matchesGlob'])('%s of two', (fn) => {
    expect(differ(pairs, fn)).toEqual([])
  })

  it('basename of a path and a suffix cut from its end', () => {
    expect(differ(withOwnSuffix, 'basename')).toEqual([])
  })

  it.each(['join', 'resolve'])('%s of one and of three', (fn) => {
    expect(differ(singles, fn)).toEqual([])
    expect(differ(triples, fn)).toEqual([])
  })

  it('format of what parse answers, and of objects with some of their parts', () => {
    expect(differ(singles.map(([each]) => [nodePosix.parse?.(each)]), 'format')).toEqual([])
    const partNext = generator(7)
    const objects: Array<readonly unknown[]> = []
    for (let at = 0; at < 3000; at++) {
      const object: Record<string, string> = {}
      for (const part of ['dir', 'root', 'base', 'name', 'ext']) if (partNext() < 0.6) object[part] = generatedPath(PIECES, partNext)
      objects.push([object])
    }
    expect(differ(objects, 'format')).toEqual([])
  })

  it('parse and format, each of the other\'s answer, give back what Node gives back', () => {
    const parsed = singles.map(([each]) => posix.parse?.(each))
    expect(parsed).toEqual(singles.map(([each]) => nodePosix.parse?.(each)))
    expect(parsed.map((each) => posix.format?.(each))).toEqual(singles.map(([each]) => nodePosix.format?.(nodePosix.parse?.(each))))
  })
})
