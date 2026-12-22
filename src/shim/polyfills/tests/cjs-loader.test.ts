// The run-time require: files in the app's own fs, over the shim's
// readFileSync, evaluated as a function expression by vm.runInThisContext (a CSP that refuses eval: cjs-loader-csp.test.ts).

import NodeModule from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { OrivonShimError } from '../../errors.js'
import { itBesideNode } from '../../tests/support/module-sides.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { registerBuiltin } from '../cjs-builtins.js'
import { Module } from '../module-class.js'
import { createRequire } from '../module.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const files = new Map<string, string>()
const reads: string[] = []
/** The reads that named a file of the fake: a probe of a name that is no file, or of a folder, is not one. */
const contentReads = (): string[] => reads.filter((path) => files.has(path))

function fail (code: string): Error {
  return Object.assign(new Error(code), { name: 'OrivonError', code: code === 'ENOENT' ? 'notFound' : code === 'EISDIR' ? 'invalid' : 'denied', platformCode: code })
}

beforeEach(() => {
  files.clear()
  reads.length = 0
  ;(globalThis as GlobalWithOrivon).orivon = {
    fs: {
      readFileSync: (path: string) => {
        reads.push(path)
        if (path.endsWith('.d') || path === 'lib' || [...files.keys()].some((key) => key.startsWith(`${path}/`))) throw fail('EISDIR')
        const text = files.get(path)
        if (text === undefined) throw fail('ENOENT')
        return new TextEncoder().encode(text)
      }
    }
  } as unknown as Orivon
  for (const key of Object.keys(Module._cache)) delete Module._cache[key]
})

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
})

const require = (): ReturnType<typeof createRequire> => createRequire(`${VIRTUAL_ROOT}/main.js`)

describe('cjs-loader', () => {
  it('loads a relative file with exports, require, module, __filename and __dirname', () => {
    files.set('lib/a.js', "exports.name = __filename; exports.dir = __dirname; exports.self = module.exports === exports; exports.b = require('./b').value")
    files.set('lib/b.js', 'module.exports = { value: 7 }')
    const a = require()('./lib/a') as { name: string, dir: string, self: boolean, b: number }
    expect(a).toEqual({ name: `${VIRTUAL_ROOT}/lib/a.js`, dir: `${VIRTUAL_ROOT}/lib`, self: true, b: 7 })
  })

  it('requiring a module that is already loaded reads no file, by whichever spelling reaches it', () => {
    files.set('lib/a.js', 'module.exports = { n: 1 }')
    files.set('lib/b.js', "module.exports = { a: require('./a'), again: require('./a.js') }")
    const r = require()
    const first = r('./lib/a')
    reads.length = 0
    expect(r('./lib/a')).toBe(first)
    expect(r('./lib/a.js')).toBe(first)
    expect((r('./lib/b') as { a: unknown, again: unknown }).again).toBe(first)
    expect(contentReads()).toEqual(['lib/b.js'])
  })

  it('reads the file again after its cache entry is deleted', () => {
    files.set('lib/a.js', 'module.exports = { n: 1 }')
    const r = require()
    r('./lib/a')
    delete r.cache[`${VIRTUAL_ROOT}/lib/a.js`]
    reads.length = 0
    files.set('lib/a.js', 'module.exports = { n: 2 }')
    expect(r('./lib/a')).toEqual({ n: 2 })
    expect(contentReads()).toEqual(['lib/a.js'])
  })

  it('tries the exact name, .js, .json, .node, then the folder\'s package.json main and index, and has no .cjs extension, as Node 24 has none', () => {
    files.set('exact', 'module.exports = "exact"')
    files.set('one.js', 'module.exports = "js"')
    files.set('two.cjs', 'module.exports = "cjs"')
    files.set('three.json', '{"k": 3}')
    files.set('dir/index.js', 'module.exports = "index"')
    const r = require()
    expect(r('./exact')).toBe('exact')
    expect(r('./one')).toBe('js')
    expect(r('./two.cjs')).toBe('cjs')
    expect(() => r('./two')).toThrowError(expect.objectContaining({ code: 'MODULE_NOT_FOUND' }) as Error)
    expect(r('./three')).toEqual({ k: 3 })
    expect(r('./dir')).toBe('index')
    expect(r('./dir/')).toBe('index')
  })

  it('a directory that shadows the exact name falls through to the next candidate', () => {
    files.set('lib.js', 'module.exports = "file"')
    expect(require()('./lib')).toBe('file')
    expect(reads.filter((path) => path === 'lib' || path === 'lib.js')).toEqual(['lib', 'lib.js'])
  })

  it('resolves an absolute path under the virtual root', () => {
    files.set('abs.js', 'module.exports = 5')
    expect(require()(`${VIRTUAL_ROOT}/abs.js`)).toBe(5)
  })

  it('caches by resolved path: two spellings load once, and deleting the entry reloads', () => {
    files.set('c.js', 'globalThis.__loads = (globalThis.__loads || 0) + 1; module.exports = {}')
    ;(globalThis as { __loads?: number }).__loads = 0
    const r = require()
    expect(r('./c.js')).toBe(r('./sub/../c'))
    expect((globalThis as { __loads?: number }).__loads).toBe(1)
    delete r.cache[`${VIRTUAL_ROOT}/c.js`]
    r('./c.js')
    expect((globalThis as { __loads?: number }).__loads).toBe(2)
  })

  it('a cycle returns the partial exports, as Node does', () => {
    files.set('x.js', "exports.early = 1; const y = require('./y'); exports.late = 2; exports.seenByY = y.sawX")
    files.set('y.js', "const x = require('./x'); exports.sawX = JSON.stringify(x)")
    // JSON.stringify asks the partial exports for a toJSON, which Node warns of; the test keeps it off stderr.
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    expect(require()('./x')).toEqual({ early: 1, late: 2, seenByY: '{"early":1}' })
    expect(warn).toHaveBeenCalledWith("Accessing non-existent property 'toJSON' of module exports inside circular dependency")
    warn.mockRestore()
  })

  it('a module that throws is not cached', () => {
    files.set('bad.js', "throw new Error('boom')")
    const r = require()
    expect(() => r('./bad')).toThrow('boom')
    expect(r.cache[`${VIRTUAL_ROOT}/bad.js`]).toBeUndefined()
  })

  it('require.resolve returns the resolved filename or throws MODULE_NOT_FOUND', () => {
    files.set('r.js', '')
    const r = require()
    expect(r.resolve('./r')).toBe(`${VIRTUAL_ROOT}/r.js`)
    expect(() => r.resolve('./nope')).toThrowError(expect.objectContaining({ code: 'MODULE_NOT_FOUND' }) as Error)
    expect(r.resolve('fs')).toBe('fs')
  })

  it('a bare specifier naming a shim builtin returns it, bare or node:-prefixed', async () => {
    const r = require()
    expect(r('path')).toBe((await import('../path.js')).default)
    expect(r('node:path')).toBe(r('path'))
    expect(typeof (r('events') as { EventEmitter: unknown }).EventEmitter).toBe('function')
    expect(typeof (r('util') as { format: unknown }).format).toBe('function')
    expect(typeof (r('async_hooks') as { AsyncResource: unknown }).AsyncResource).toBe('function')
  })

  it('any other bare specifier throws Node\'s MODULE_NOT_FOUND, naming its requirers, and a package written into the app\'s own node_modules is found', () => {
    files.set('user.js', "try { require('bufferutil') } catch (e) { exports.code = e.code }")
    expect(require()('./user')).toEqual({ code: 'MODULE_NOT_FOUND' })
    let error: unknown
    try { require()('lodash') } catch (caught) { error = caught }
    expect((error as Error).message).toBe(`Cannot find module 'lodash'\nRequire stack:\n- ${VIRTUAL_ROOT}/main.js`)
    expect((error as { code: string, requireStack: string[] }).requireStack).toEqual([`${VIRTUAL_ROOT}/main.js`])
    expect(() => require()('node:nonesuch')).toThrow(OrivonShimError)
    files.set('node_modules/lodash/package.json', '{"name":"lodash","main":"lib/index.js"}')
    files.set('node_modules/lodash/lib/index.js', 'module.exports = { chunk: 1 }')
    const fresh = require()
    expect(fresh('lodash')).toEqual({ chunk: 1 })
    expect(fresh.resolve('lodash')).toBe(`${VIRTUAL_ROOT}/node_modules/lodash/lib/index.js`)
  })

  it('a module\'s require resolves from its own directory, and its stack names its requirers', () => {
    files.set('deep/one.js', "module.exports = require('./two')")
    files.set('deep/two.js', "module.exports = require('missing-pkg')")
    let error: unknown
    try { require()('./deep/one') } catch (caught) { error = caught }
    expect((error as { requireStack: string[] }).requireStack).toEqual([`${VIRTUAL_ROOT}/deep/two.js`, `${VIRTUAL_ROOT}/deep/one.js`, `${VIRTUAL_ROOT}/main.js`])
  })

  it('parses JSON, naming the file on a syntax error', () => {
    files.set('bad.json', '{ nope')
    expect(() => require()('./bad.json')).toThrow(/bad\.json/)
  })

  it('strips a shebang and a byte-order mark', () => {
    files.set('s.js', '﻿#!/usr/bin/env node\nmodule.exports = "ok"')
    expect(require()('./s')).toBe('ok')
  })

  it('passes a denial through rather than reading it as a missing file', () => {
    ;(globalThis as GlobalWithOrivon).orivon = { fs: { readFileSync: () => { throw fail('EACCES') } } } as unknown as Orivon
    expect(() => require()('./anything')).toThrowError(expect.objectContaining({ code: 'denied' }) as Error)
  })

  // Not on Windows, where Node reads `file:///a/b.js` as no file of a drive and `C:\a\b.js` as an absolute path (module-sides.ts, `itBesideNode`).
  itBesideNode('createRequire takes Node\'s arguments: a file URL, a file URL string, an absolute path, a folder, and refuses the rest as Node does', () => {
    const outcome = (create: (filename: never) => { resolve: { paths: (id: string) => string[] | null } }, filename: unknown): unknown => {
      try {
        return { paths: create(filename as never).resolve.paths('./x') }
      } catch (error) {
        const caught = error as Error & { code?: string }
        return { name: caught.constructor.name, code: caught.code, message: caught.message }
      }
    }
    const cases: unknown[] = [
      '/a/b.js', 'file:///a/b.js', new URL('file:///a/b.js'), '/a/dir/', 'file:///a/dir/', 'file:///a/b%20c.js',
      './x.js', 'x.js', '', 5, undefined, null, {}, [], true, 'C:\\a\\b.js', 'data:text/plain,x', 'x'.repeat(200), 'file://host/a.js', 'file:///a/%2f.js', { href: 'file:///a/b.js' }
    ]
    for (const filename of cases) {
      expect(outcome(createRequire, filename), String(filename)).toEqual(outcome(NodeModule.createRequire, filename))
    }
  })

  it('createRequire of a folder answers its own path, as a POSIX path on every host', () => {
    expect(createRequire('/a/dir/').resolve.paths('./x')).toEqual(['/a/dir'])
    expect(createRequire('file:///a/dir/').resolve.paths('./x')).toEqual(['/a/dir'])
    expect(createRequire(new URL('file:///a/b%20c.js')).resolve.paths('./x')).toEqual(['/a'])
    expect(() => createRequire('C:\\a\\b.js')).toThrow(/must be a file URL object, file URL string, or absolute path string/)
  })

  it('createRequire also takes an https: or http: address, which is where a bundle\'s import.meta.url points, by its path', () => {
    files.set('sub/m.js', 'module.exports = __dirname')
    for (const address of [`https://app.test${VIRTUAL_ROOT}/main.js`, `http://app.test${VIRTUAL_ROOT}/main.js`, `https://app.test${VIRTUAL_ROOT}/dir/`]) {
      expect(createRequire(address).resolve.paths('./x'), address).toEqual([address.endsWith('/') ? `${VIRTUAL_ROOT}/dir` : VIRTUAL_ROOT])
    }
    expect(createRequire(`https://app.test${VIRTUAL_ROOT}/main.js`)('./sub/m')).toBe(`${VIRTUAL_ROOT}/sub`)
    expect(() => createRequire('https://app.test/a%2fb.js')).toThrow(/must be a file URL object/)
    expect(() => NodeModule.createRequire('https://app.test/a.js')).toThrow(/must be a file URL object/)
  })

  it('registerBuiltin adds a module a require returns', () => {
    registerBuiltin('my-builtin', { yes: true })
    expect(require()('my-builtin')).toEqual({ yes: true })
    expect(require()('node:my-builtin')).toEqual({ yes: true })
  })

  it('createRequire delegates to it', () => {
    files.set('sub/m.js', 'module.exports = __dirname')
    const r = createRequire(`${VIRTUAL_ROOT}/main.js`)
    expect(r('./sub/m')).toBe(`${VIRTUAL_ROOT}/sub`)
    expect(createRequire(new URL(`https://app.test${VIRTUAL_ROOT}/main.js`))('./sub/m')).toBe(`${VIRTUAL_ROOT}/sub`)
    expect(() => r('nope-pkg')).toThrowError(expect.objectContaining({ code: 'MODULE_NOT_FOUND' }) as Error)
  })

  it('every ready module-map row is in the require table or named as left out', async () => {
    const { SHIM_MODULE_MAP } = await import('../../module-map.js')
    const { hasBuiltin } = await import('../cjs-builtins.js')
    const leftOut = new Set(['child_process', 'wasi', 'worker_threads', 'module', 'sqlite'])
    // These register themselves when imported, as `module` does.
    for (const name of ['v8', 'trace_events', 'cluster', 'inspector', 'inspector/promises', 'domain', 'repl', 'test', 'test/reporters']) leftOut.add(name)
    // A row the Electron module answers ('electron' and its other names) is left out as well.
    const rows = SHIM_MODULE_MAP.filter((row) => row.implementation?.startsWith('../shim-electron/') !== true)
    const missing = rows.map((row) => row.specifier).filter((name) => !hasBuiltin(name) && !leftOut.has(name))
    expect(missing).toEqual([])
  })
})
