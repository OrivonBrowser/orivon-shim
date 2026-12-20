// `module.stripTypeScriptTypes` against Node's own: the same engine, so every answer and every error is the same text.
// Node's function runs beside the shim's in this process (`node:module`, which a test file does not alias to the shim).

import { createRequire } from 'node:module'
import { stripTypeScriptTypes as nodeStrip } from 'node:module'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { stripTypeScriptTypes } from '../module-typescript.js'

const realRequire = createRequire(import.meta.url)

/** What a call answered or threw, as a program can read it: for an error its name, code, message and the head of its stack up to the first frame. */
function outcome (run: () => string): unknown {
  try {
    return { returned: run() }
  } catch (error) {
    const { name, code, message, stack } = error as { name: string, code?: string, message: string, stack: string }
    return { threw: { name, code, message, head: stack.split('\n    at ')[0] } }
  }
}

const CORPUS: Record<string, string> = {
  annotation: 'const a: number = 1',
  'generics, as, satisfies': 'function f<T>(x: T): T { return x }\nconst y = f<number>(1) as number\nconst z = { a: 1 } satisfies object',
  'interface, type, import type, export type': 'interface I { a: number }\ntype T = string\nexport type { I }\nimport type { J } from "x"\nexport const k: T = "a"',
  'optional members, abstract, declare field': 'abstract class A { abstract f(): void; private x?: number; declare y: string }',
  'non-null assertion': 'const a = b!.c!',
  'arrow with a generic': 'const f = <T,>(x: T) => x',
  'overloads and declare': 'declare const x: number\nfunction f(a: string): void\nfunction f(a: number): void\nfunction f(a: any) {}',
  decorator: '@dec class A {}',
  accessor: 'class A { accessor x: number = 1 }',
  enum: 'enum E { A, B }',
  'const enum': 'const enum E { A = 1 }\nconsole.log(E.A)',
  namespace: 'namespace N { export const a = 1 }',
  'parameter property': 'class A { constructor(private x: number) {} }',
  'import equals': 'import a = require("a")',
  'export assignment': 'export = 1',
  'angle-bracket assertion': 'const a = <number>b',
  'syntax error': 'const a: = 1',
  'syntax error on the third line': 'let a = 1\nlet b = 2\nlet c: = 3',
  unicode: 'const π: number = 1 // é',
  'CRLF line ends': 'const a: number = 1\r\nconst b: string = "x"\r\n',
  'byte order mark': '﻿const a: number = 1',
  shebang: '#!/usr/bin/env node\nconst a: number = 1',
  'plain JavaScript': 'a?.b?.c ?? d',
  empty: ''
}

const OPTIONS: Record<string, unknown> = {
  'no options': undefined,
  'empty options': {},
  strip: { mode: 'strip' },
  transform: { mode: 'transform' },
  'strip with a source URL': { sourceUrl: 'file:///x.ts' },
  'transform with a source map': { mode: 'transform', sourceMap: true },
  'transform with a source map and a source URL': { mode: 'transform', sourceMap: true, sourceUrl: 'file:///dir/é.ts' },
  'transform with a source URL': { mode: 'transform', sourceUrl: 'x.ts' },
  'transform, source map false': { mode: 'transform', sourceMap: false },
  'strip, source map false': { mode: 'strip', sourceMap: false },
  'undefined mode': { mode: undefined },
  'undefined source map and URL': { sourceMap: undefined, sourceUrl: undefined }
}

describe('stripTypeScriptTypes', () => {
  beforeAll(() => { vi.spyOn(process, 'emitWarning').mockImplementation(() => {}) })

  describe.each(Object.entries(OPTIONS))('with %s', (_label, options) => {
    it.each(Object.entries(CORPUS))('answers %s as Node does', (_name, source) => {
      const call = (strip: (code: string, options?: object) => string): unknown => outcome(() => options === undefined ? strip(source) : strip(source, options as object))
      expect(call(stripTypeScriptTypes as never)).toEqual(call(nodeStrip as never))
    })
  })

  it('blanks types with spaces in strip mode, so every position stays', () => {
    expect(stripTypeScriptTypes('const a: number = 1')).toBe('const a         = 1')
    expect(stripTypeScriptTypes('enum E { A }', { mode: 'transform' })).toContain('E[E["A"] = 0] = "A"')
  })

  it('appends the source map as a base64 data URL, and a source URL as a comment', () => {
    const code = stripTypeScriptTypes('const a: number = 1', { mode: 'transform', sourceMap: true, sourceUrl: 'a.ts' })
    expect(code).toMatch(/\n\n\/\/# sourceMappingURL=data:application\/json;base64,[A-Za-z0-9+/=]+$/)
    expect(JSON.parse(atob(code.split('base64,')[1] as string)).sources).toEqual(['a.ts'])
    expect(stripTypeScriptTypes('1', { sourceUrl: 'a.ts' })).toBe('1\n\n//# sourceURL=a.ts')
  })

  it('is a function of one argument, named as Node names it', () => {
    expect([stripTypeScriptTypes.name, stripTypeScriptTypes.length]).toEqual([nodeStrip.name, nodeStrip.length])
  })

  describe('checks its arguments in Node\'s order, with Node\'s errors', () => {
    const bad: Array<[string, unknown[]]> = [
      ['no code', []],
      ['code a number', [5]],
      ['code a Buffer', [Buffer.from('1')]],
      ['options null', ['1', null]],
      ['options a string', ['1', 'strip']],
      ['options an array', ['1', []]],
      ['options a function', ['1', () => {}]],
      ['mode unknown', ['1', { mode: 'x' }]],
      ['mode null', ['1', { mode: null }]],
      ['mode a number', ['1', { mode: 5 }]],
      ['mode an object', ['1', { mode: { a: 1 } }]],
      ['source map a string', ['1', { mode: 'transform', sourceMap: 'yes' }]],
      ['source map null', ['1', { sourceMap: null }]],
      ['source map true in strip mode', ['1', { mode: 'strip', sourceMap: true }]],
      ['source map true by default', ['1', { sourceMap: true }]],
      ['source URL a number', ['1', { sourceUrl: 5 }]],
      ['source URL null', ['1', { sourceUrl: null }]],
      ['a bad mode before a bad source map', ['1', { mode: 'x', sourceMap: 'y', sourceUrl: 5 }]],
      ['a bad source map before a bad source URL', ['1', { sourceMap: 'y', sourceUrl: 5 }]]
    ]
    it.each(bad)('%s', (_name, args) => {
      const call = (strip: (...args: unknown[]) => string): unknown => outcome(() => strip(...args))
      const answer = call(stripTypeScriptTypes as never) as { threw?: object }
      expect(answer.threw).toBeDefined()
      expect(answer).toEqual(call(nodeStrip as never))
    })
  })

  it('reads the options once, as a destructuring does', () => {
    const reads: string[] = []
    const options = { get mode () { reads.push('mode'); return 'transform' }, get sourceMap () { reads.push('sourceMap'); return false }, get sourceUrl () { reads.push('sourceUrl'); return '' } }
    stripTypeScriptTypes('1', options)
    const shim = [...reads]
    reads.length = 0
    nodeStrip('1', options as never)
    expect(shim).toEqual(reads)
  })

  describe('warns, as Node does', () => {
    it('with one ExperimentalWarning, the first time and never again, even for a call that throws', async () => {
      vi.resetModules()
      const emit = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
      emit.mockClear()
      const fresh = await import('../module-typescript.js')
      expect(emit).not.toHaveBeenCalled()
      expect(() => fresh.stripTypeScriptTypes(5 as never)).toThrow()
      fresh.stripTypeScriptTypes('1')
      fresh.stripTypeScriptTypes('2')
      expect(emit.mock.calls).toEqual([['stripTypeScriptTypes is an experimental feature and might change at any time', 'ExperimentalWarning']])
    })
  })

  describe('loads its engine on the first call, not at import', () => {
    const loaded = (): boolean => Object.keys(realRequire.cache).some((file) => /[\\/]node_modules[\\/]amaro[\\/]/.test(file))

    it('requires amaro, and so builds its WebAssembly module, only when it is first called', async () => {
      for (const file of Object.keys(realRequire.cache)) if (/[\\/]node_modules[\\/]amaro[\\/]/.test(file)) delete realRequire.cache[file]
      vi.resetModules()
      const built: number[] = []
      const OriginalModule = WebAssembly.Module
      WebAssembly.Module = new Proxy(OriginalModule, {
        construct (target, args, newTarget) {
          built.push((args[0] as ArrayBuffer).byteLength)
          return Reflect.construct(target, args, newTarget) as WebAssembly.Module
        }
      })
      try {
        const fresh = await import('../module-typescript.js')
        expect(loaded()).toBe(false)
        expect(built).toEqual([])
        fresh.stripTypeScriptTypes('const a: number = 1')
        expect(loaded()).toBe(true)
        expect(built).toHaveLength(1)
        expect(built[0]).toBeGreaterThan(1_000_000)
        fresh.stripTypeScriptTypes('const b: number = 2', { mode: 'transform' })
        expect(built).toHaveLength(1)
      } finally {
        WebAssembly.Module = OriginalModule
      }
    })
  })
})
