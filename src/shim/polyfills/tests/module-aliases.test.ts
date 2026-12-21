// `assert/strict`, `path/win32` and `sys` are names Node gives to a module it already has: `require('assert/strict')`
// is `assert.strict`, `require('path/win32')` is `path.win32`, `require('sys')` is `util`. Each target here is held to
// that identity, to Node's list of keys, and to Node's own module on the calls that tell a copy from the real thing.
// The other six modules of this group have tests of their own beside this one.

import { createRequire } from 'node:module'
import nodePath from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import assert from '../assert.js'
import path from '../path.js'
import util, * as utilNamespace from '../util.js'
import assertStrict, * as assertStrictNamespace from '../assert-strict.js'
import pathWin32, * as pathWin32Namespace from '../path-win32.js'
import sys, * as sysNamespace from '../sys.js'
import { aliasPattern } from '../../module-map.js'

const nodeRequire = createRequire(import.meta.url)
const nodeAssertStrict = nodeRequire('node:assert/strict') as Record<string, unknown>
const nodeAssert = nodeRequire('node:assert') as Record<string, unknown> & { strict: unknown }

/** The named exports a module namespace has beyond `default`. */
const names = (namespace: object): string[] => Object.keys(namespace).filter((name) => name !== 'default').sort()

describe('assert/strict is assert.strict', () => {
  const strict = assertStrict as unknown as Record<string, unknown>
  const members = Object.keys(nodeAssertStrict)

  it('is the function the assert module holds as `strict`, as Node\'s is', () => {
    expect(assertStrict).toBe((assert as unknown as { strict: unknown }).strict)
    expect(assertStrictNamespace.strict).toBe(assertStrict)
    expect(typeof assertStrict).toBe('function')
    expect(nodeAssertStrict).toBe(nodeAssert.strict)
    expect(typeof nodeAssertStrict).toBe('function')
  })

  it('has every one of Node\'s 22 members as a named export that is the function\'s own', () => {
    expect(members).toHaveLength(22)
    for (const name of members) expect([name, assertStrictNamespace[name as keyof typeof assertStrictNamespace]]).toEqual([name, strict[name]])
    expect(names(assertStrictNamespace)).toEqual(expect.arrayContaining([...members].sort()))
  })

  it('lists the keys Node lists, and holds the five members that were once refusals as the module\'s own', () => {
    expect(Object.keys(assertStrict).sort()).toEqual([...members].sort())
    for (const name of ['Assert', 'CallTracker', 'doesNotMatch', 'ifError', 'partialDeepStrictEqual']) {
      expect([name, typeof strict[name]]).toEqual([name, 'function'])
      expect([name, strict[name]]).toEqual([name, (assert as unknown as Record<string, unknown>)[name]])
    }
  })

  it('answers the five members as Node\'s do', () => {
    const run = (target: Record<string, unknown>): unknown[] => {
      const call = (name: string, ...args: unknown[]): unknown => { try { return (target[name] as (...a: unknown[]) => unknown)(...args) } catch (error) { return `${(error as Error).name} ${(error as { code?: string }).code}` } }
      return [call('ifError', null), call('ifError', new Error('x')), call('doesNotMatch', 'abc', /x/), call('doesNotMatch', 'abc', /b/), call('partialDeepStrictEqual', { a: 1, b: 2 }, { a: 1 }), call('partialDeepStrictEqual', { a: 1 }, { a: 2 }), typeof target.CallTracker, typeof target.Assert]
    }
    expect(run(strict)).toEqual(run(nodeAssertStrict))
  })

  it('is strict: equal compares as strictEqual, and a failure is an AssertionError', () => {
    const equal = assertStrictNamespace.equal as unknown as (actual: unknown, expected: unknown) => void
    expect(() => { equal(1, '1') }).toThrowError(expect.objectContaining({ name: 'AssertionError', code: 'ERR_ASSERTION' }))
    expect(() => { (nodeAssertStrict.equal as typeof equal)(1, '1') }).toThrowError(expect.objectContaining({ name: 'AssertionError', code: 'ERR_ASSERTION' }))
    expect(() => { equal(1, 1) }).not.toThrow()
  })
})

describe('path/win32 is path.win32', () => {
  const win32 = pathWin32 as unknown as Record<string, unknown>
  const nodeWin32 = nodeRequire('node:path/win32') as Record<string, unknown>

  it('is the object the path module holds as `win32`, as Node\'s is', () => {
    expect(pathWin32).toBe((path as unknown as { win32: unknown }).win32)
    expect(pathWin32Namespace.win32).toBe(pathWin32)
    expect(nodeWin32).toBe(nodePath.win32)
  })

  it('lists the keys Node lists, in its order, and exports each as a named export', () => {
    expect(Object.keys(pathWin32)).toEqual(Object.keys(nodeWin32))
    expect(names(pathWin32Namespace)).toEqual([...Object.keys(nodeWin32)].sort())
    for (const name of Object.keys(nodeWin32)) {
      expect([name, (pathWin32Namespace as Record<string, unknown>)[name]]).toEqual([name, win32[name]])
    }
  })

  it('points `posix` at the path module and keeps the Windows separators, as Node does', () => {
    expect(pathWin32Namespace.posix).toBe(win32.posix)
    expect(win32.posix).toBe(path)
    expect([win32.sep, win32.delimiter]).toEqual(['\\', ';'])
    expect(typeof win32._makeLong).toBe('function')
    expect((win32._makeLong as (name: string) => string)('c:\\a')).toBe((nodeWin32._makeLong as (name: string) => string)('c:\\a'))
  })

  it('joins, parses and resolves as Node\'s win32 does', () => {
    for (const [name, args] of [['join', ['c:\\a', '..', 'b', 'c.txt']], ['parse', ['C:\\dir\\file.ext']], ['normalize', ['C:/a//b/../c']], ['relative', ['C:\\a\\b', 'C:\\a\\c']], ['isAbsolute', ['\\\\server\\share']], ['basename', ['C:\\dir\\file.ext', '.ext']]] as Array<[string, unknown[]]>) {
      expect([name, (win32[name] as (...args: unknown[]) => unknown)(...args)]).toEqual([name, (nodeWin32[name] as (...args: unknown[]) => unknown)(...args)])
    }
  })
})

describe('sys is util', () => {
  const nodeSys = (() => { const emit = process.emitWarning; process.emitWarning = (): void => {}; try { return nodeRequire('node:sys') as object } finally { process.emitWarning = emit } })()

  it('is the same object as util, as Node\'s is', () => {
    expect(sys).toBe(util)
    expect(nodeSys).toBe(nodeRequire('node:util'))
  })

  it('has util\'s named exports, each the one util has', () => {
    expect(names(sysNamespace)).toEqual(names(utilNamespace))
    expect(names(sysNamespace).length).toBeGreaterThan(30)
    for (const name of names(utilNamespace)) expect([name, (sysNamespace as Record<string, unknown>)[name]]).toEqual([name, (utilNamespace as Record<string, unknown>)[name]])
    expect(Object.keys(nodeSys)).toEqual(expect.arrayContaining(['format', 'inspect', 'promisify']))
  })

  it('prints no warning when it loads, where Node prints DEP0025', async () => {
    const emitted = vi.spyOn(process, 'emitWarning')
    vi.resetModules()
    await import('../sys.js')
    expect(emitted).not.toHaveBeenCalled()
    emitted.mockRestore()
  })
})

describe('punycode as a package name', () => {
  it('matches the module under its name, with or without `node:`, and not the npm package\'s trailing-slash form', () => {
    expect(aliasPattern('punycode').test('punycode')).toBe(true)
    expect(aliasPattern('punycode').test('node:punycode')).toBe(true)
    // `punycode/` is how a package asks for the npm package of that name, not Node's module.
    expect(aliasPattern('punycode').test('punycode/')).toBe(false)
    expect(aliasPattern('punycode').test('punycode/punycode.js')).toBe(false)
  })
})
