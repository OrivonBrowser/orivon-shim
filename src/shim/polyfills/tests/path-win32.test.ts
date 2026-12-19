// `path.win32` is Node 24.11.1's own code (path-win32.ts), so each answer and each error is held to Node's: first to
// the calls Node's test-path-*.js make (path-win32-cases.ts, with Node's answers), then, where this machine
// runs that Node on Linux, to Node beside it over thousands of generated paths.

import nodePath from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import path, * as pathNamespace from '../path.js'
import { CASES_CWD, WIN32_CASES, type PathFunction } from './path-win32-cases.js'

type Flavour = Record<string, (...args: unknown[]) => unknown>
const win32 = (path as unknown as { win32: Flavour }).win32 as Flavour
const posix = path as unknown as Flavour
const nodeWin32 = nodePath.win32 as unknown as Flavour

/** Node's own `win32` reads the host in two places (the working directory's slashes, a case-insensitive glob), so it is the reference on Linux only. */
const MEASURED_HERE = process.versions.node === '24.11.1' && process.platform === 'linux'

beforeEach(() => { vi.spyOn(process, 'cwd').mockReturnValue(CASES_CWD) })
afterEach(() => { vi.restoreAllMocks() })

/** What a call throws, as the pieces an app tells apart. */
function thrown (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try { call() } catch (error) {
    const { name, code, message } = error as { name: string, code: unknown, message: string }
    return { name, code, message }
  }
  return undefined
}

describe('path.win32 answers what Node answers to the calls of its own tests', () => {
  const functions = [...new Set(WIN32_CASES.map(([fn]) => fn))] as PathFunction[]

  it('covers every function the Windows flavour has apart from the namespace one', () => {
    expect([...functions].sort()).toEqual(['basename', 'dirname', 'extname', 'format', 'isAbsolute', 'join', 'normalize', 'parse', 'relative', 'resolve'])
  })

  it.each(functions)('%s', (fn) => {
    const own = WIN32_CASES.filter(([name]) => name === fn)
    const wrong = own
      .map(([, args, expected]) => ({ args, expected, actual: win32[fn]?.(...args) }))
      .filter(({ expected, actual }) => JSON.stringify(actual) !== JSON.stringify(expected))
    expect(wrong).toEqual([])
    expect(own.length).toBeGreaterThan(10)
  })
})

describe('path.win32 reads the guest working directory as a POSIX path', () => {
  it('rewrites it with backslashes, as Node does on a POSIX host', () => {
    expect(win32.resolve?.()).toBe('\\work\\dir')
    expect(win32.resolve?.('.')).toBe('\\work\\dir')
    expect(win32.resolve?.('sub', '..', 'file')).toBe('\\work\\dir\\file')
    expect(win32.relative?.('\\work', '\\work\\dir\\a')).toBe('dir\\a')
  })

  it('puts a drive in front of it for a path that names a drive only', () => {
    expect(win32.resolve?.('c:')).toBe('c:\\work\\dir')
    expect(win32.resolve?.('c:foo')).toBe('c:\\work\\dir\\foo')
  })
})

describe('the members and the links between the flavours', () => {
  it('has the members of Node\'s path.win32, in its order', () => {
    expect(Object.keys(win32)).toEqual([
      'resolve', 'normalize', 'isAbsolute', 'join', 'relative', 'toNamespacedPath', 'dirname', 'basename', 'extname', 'format',
      'parse', 'matchesGlob', 'sep', 'delimiter', 'win32', 'posix', '_makeLong'
    ])
    expect(Object.keys(win32)).toEqual(Object.keys(nodeWin32))
  })

  it('has the separators of Windows', () => {
    expect(win32.sep).toBe('\\')
    expect(win32.delimiter).toBe(';')
  })

  it('points win32 at itself and posix at path.posix, which is path and points back', () => {
    expect(win32.win32).toBe(win32)
    expect(win32.posix).toBe((path as unknown as { posix: unknown }).posix)
    expect((path as unknown as { posix: unknown }).posix).toBe(path)
    expect((path as unknown as { win32: unknown }).win32).toBe(win32)
  })

  it('is a named export of the module', () => {
    expect((pathNamespace as unknown as { win32: unknown }).win32).toBe(win32)
  })

  it('names _makeLong as the legacy name of toNamespacedPath, on both flavours', () => {
    expect(win32._makeLong).toBe(win32.toNamespacedPath)
    expect(posix._makeLong).toBe(posix.toNamespacedPath)
    expect(pathNamespace._makeLong).toBe(pathNamespace.toNamespacedPath)
  })

  it('has functions named as Node\'s are', () => {
    for (const member of ['resolve', 'normalize', 'isAbsolute', 'join', 'relative', 'toNamespacedPath', 'dirname', 'basename', 'extname', 'format', 'parse', 'matchesGlob']) {
      expect(win32[member]?.name, member).toBe(nodeWin32[member]?.name)
    }
  })
})

describe('toNamespacedPath (test-path-makelong.js)', () => {
  it('turns a drive path and a UNC path into the \\\\?\\ form', () => {
    expect(win32.toNamespacedPath?.('C:\\foo')).toBe('\\\\?\\C:\\foo')
    expect(win32.toNamespacedPath?.('C:/foo')).toBe('\\\\?\\C:\\foo')
    expect(win32.toNamespacedPath?.('\\\\foo\\bar')).toBe('\\\\?\\UNC\\foo\\bar\\')
    expect(win32.toNamespacedPath?.('//foo//bar')).toBe('\\\\?\\UNC\\foo\\bar\\')
    expect(win32.toNamespacedPath?.('\\\\?\\foo')).toBe('\\\\?\\foo')
    expect(win32.toNamespacedPath?.('\\\\?\\c:\\Windows/System')).toBe('\\\\?\\c:\\Windows\\System')
    expect(win32.toNamespacedPath?.('\\\\?\\UNC\\someserver\\someshare\\somefile')).toBe('\\\\?\\UNC\\someserver\\someshare\\somefile')
    expect(win32.toNamespacedPath?.('\\\\.\\pipe\\somepipe')).toBe('\\\\.\\pipe\\somepipe')
  })

  it('resolves a relative path against the working directory first, which has no drive here', () => {
    expect(win32.toNamespacedPath?.('foo\\bar')).toBe('\\work\\dir\\foo\\bar')
    expect(win32.toNamespacedPath?.('foo/bar')).toBe('\\work\\dir\\foo\\bar')
  })

  it('answers what is not a string, or is empty, as it is', () => {
    const emptyObject = {}
    expect(win32.toNamespacedPath?.('')).toBe('')
    expect(win32.toNamespacedPath?.(null)).toBe(null)
    expect(win32.toNamespacedPath?.(true)).toBe(true)
    expect(win32.toNamespacedPath?.(1)).toBe(1)
    expect(win32.toNamespacedPath?.()).toBe(undefined)
    expect(win32.toNamespacedPath?.(emptyObject)).toBe(emptyObject)
    expect(win32.toNamespacedPath?.(win32)).toBe(win32)
  })

  it('leaves a POSIX path as it is', () => {
    expect(posix.toNamespacedPath?.('/foo/bar')).toBe('/foo/bar')
    expect(posix.toNamespacedPath?.('foo/bar')).toBe('foo/bar')
    expect(posix.toNamespacedPath?.(null)).toBe(null)
    expect(posix.toNamespacedPath?.()).toBe(undefined)
  })
})

describe('the arguments of path.win32 (test-path.js)', () => {
  const invalid = [true, false, 7, null, {}, undefined, [], Number.NaN]
  const calls: Array<[string, (value: unknown) => unknown]> = [
    ['join', (value) => win32.join?.(value)],
    ['resolve', (value) => win32.resolve?.(value)],
    ['normalize', (value) => win32.normalize?.(value)],
    ['isAbsolute', (value) => win32.isAbsolute?.(value)],
    ['relative from', (value) => win32.relative?.(value, 'foo')],
    ['relative to', (value) => win32.relative?.('foo', value)],
    ['parse', (value) => win32.parse?.(value)],
    ['dirname', (value) => win32.dirname?.(value)],
    ['basename', (value) => win32.basename?.(value)],
    ['extname', (value) => win32.extname?.(value)]
  ]

  it.each(calls)('%s throws ERR_INVALID_ARG_TYPE for a value that is no string', (label, call) => {
    for (const value of invalid) {
      expect(thrown(() => call(value)), `${label}(${String(value)})`).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    }
  })

  it('basename takes an undefined suffix and refuses any other that is no string', () => {
    expect(win32.basename?.('foo', undefined)).toBe('foo')
    for (const value of invalid.filter((each) => each !== undefined)) {
      expect(thrown(() => win32.basename?.('foo', value)), String(value)).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    }
  })

  it('format refuses what is no object', () => {
    for (const value of [null, undefined, 1, true, 'a string', [], () => {}]) {
      expect(thrown(() => win32.format?.(value)), String(value)).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    }
  })

  it('words the error as Node does, and names the argument', () => {
    expect(thrown(() => win32.join?.(1))?.message).toBe('The "path" argument must be of type string. Received type number (1)')
    expect(thrown(() => win32.resolve?.('a', null))?.message).toBe('The "paths[1]" argument must be of type string. Received null')
    expect(thrown(() => win32.relative?.('a'))?.message).toBe('The "to" argument must be of type string. Received undefined')
    expect(thrown(() => win32.basename?.('a', 1))?.message).toBe('The "suffix" argument must be of type string. Received type number (1)')
    expect(thrown(() => win32.format?.(null))?.message).toBe('The "pathObject" argument must be of type object. Received null')
    expect(thrown(() => win32.format?.([]))?.message).toBe('The "pathObject" argument must be of type object. Received an instance of Array')
    expect(thrown(() => win32.format?.('a long string abcdefghijklmnopqrstuvwxyz'))?.message)
      .toBe('The "pathObject" argument must be of type object. Received type string (\'a long string abcdefghijk...\')')
    expect(thrown(() => win32.format?.('it\'s a long string with quotes in it'))?.message)
      .toBe('The "pathObject" argument must be of type object. Received type string ("it\'s a long string with q...")')
    expect(thrown(() => win32.format?.(-0))?.message).toBe('The "pathObject" argument must be of type object. Received type number (-0)')
    expect(thrown(() => win32.isAbsolute?.(10n))?.message).toBe('The "path" argument must be of type string. Received type bigint (10n)')
    expect(thrown(() => win32.dirname?.(Symbol('s')))?.message).toBe('The "path" argument must be of type string. Received type symbol (Symbol(s))')
  })

  it.skipIf(!MEASURED_HERE)('words every error as the Node of this machine does', () => {
    for (const value of [...invalid, 'a long string abcdefghijklmnopqrstuvwxyz', 'it\'s a long string with quotes in it', 10n, -0, Symbol('s'), () => {}, new (class Foo {})()]) {
      for (const fn of ['join', 'resolve', 'normalize', 'isAbsolute', 'parse', 'dirname', 'basename', 'extname', 'format']) {
        expect(thrown(() => win32[fn]?.(value)), `${fn}(${String(value)})`).toEqual(thrown(() => nodeWin32[fn]?.(value)))
      }
    }
  })
})

/** A small deterministic generator, so a failing path can be run again. */
function generator (seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const PIECES = [
  'a', 'b', 'foo', '.', '..', '...', '/', '\\', '//', '\\\\', ':', 'c:', 'C:', 'd:', '?', '\\\\?\\', '\\\\.\\', '??', 'COM1', 'COM1:',
  'lpt9:', 'CON', 'NUL:', 'aux:', ' ', 'server', 'share', '.txt', 'x.y', '~'
]

function generatedPath (next: () => number): string {
  const count = Math.floor(next() * 7)
  let out = ''
  for (let at = 0; at < count; at++) out += PIECES[Math.floor(next() * PIECES.length)] ?? ''
  return out
}

describe.skipIf(!MEASURED_HERE)('path.win32 beside the Node of this machine, over generated paths', () => {
  const next = generator(24_11_1)
  const singles = Array.from({ length: 3000 }, () => [generatedPath(next)] as const)
  const pairs = Array.from({ length: 2000 }, () => [generatedPath(next), generatedPath(next)] as const)
  const triples = Array.from({ length: 2000 }, () => [generatedPath(next), generatedPath(next), generatedPath(next)] as const)

  /** The first inputs on which the shim and Node answer differently. */
  function disagreements (inputs: ReadonlyArray<readonly unknown[]>, fn: string): unknown[] {
    const out: unknown[] = []
    for (const input of inputs) {
      const shim = JSON.stringify(win32[fn]?.(...input))
      const node = JSON.stringify(nodeWin32[fn]?.(...input))
      if (shim !== node) out.push({ input, shim, node })
      if (out.length === 5) break
    }
    return out
  }

  it.each(['normalize', 'isAbsolute', 'dirname', 'basename', 'extname', 'toNamespacedPath', 'parse'])('%s of one path', (fn) => {
    expect(disagreements(singles, fn)).toEqual([])
  })

  it.each(['basename', 'join', 'resolve', 'relative'])('%s of two', (fn) => {
    expect(disagreements(pairs, fn)).toEqual([])
  })

  it.each(['join', 'resolve'])('%s of one and of three', (fn) => {
    expect(disagreements(singles, fn)).toEqual([])
    expect(disagreements(triples, fn)).toEqual([])
  })

  it('format of what parse answers, and of objects with some of their parts', () => {
    expect(disagreements(singles.map(([each]) => [nodeWin32.parse?.(each)]), 'format')).toEqual([])
    const partNext = generator(7)
    const objects: Array<readonly unknown[]> = []
    for (let at = 0; at < 1500; at++) {
      const object: Record<string, string> = {}
      for (const part of ['dir', 'root', 'base', 'name', 'ext']) if (partNext() < 0.6) object[part] = generatedPath(partNext)
      objects.push([object])
    }
    expect(disagreements(objects, 'format')).toEqual([])
  })
})
