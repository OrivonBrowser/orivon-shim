// The seam between resolution and the app's own fs: what `shimResolveFs` answers over the shim's `fs` when the page has a
// synchronous channel and when it has only `readFileSync`, which errors count as "nothing there" and which are not, and the
// one rule Node has no counterpart for: a request for a native addon is answered as written.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { fakeOrivon, makeModule, type GlobalWithOrivon } from './module-resolve-harness.js'
import { installResolution, isAddonRequest, shimResolveFs } from '../module-resolve-statics.js'

function failure (platformCode: string, code = 'notFound'): Error {
  return Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code, platformCode })
}

/** An `orivon` that has only `readFileSync` (no synchronous twin), over `files`; `denied` throws EACCES. */
function readOnlyOrivon (files: ReadonlyMap<string, string>, denied: readonly string[] = []): Orivon {
  const isFolder = (path: string): boolean => [...files.keys()].some((key) => key.startsWith(`${path}/`))
  return {
    fs: {
      readFileSync: (path: string) => {
        if (denied.includes(path)) throw Object.assign(failure('EACCES', 'denied'), { code: 'denied' })
        const text = files.get(path)
        if (text !== undefined) return new TextEncoder().encode(text)
        if (isFolder(path)) throw failure('EISDIR', 'invalid')
        throw failure('ENOENT')
      },
      readdir: async () => { throw failure('ENOENT') }
    }
  } as unknown as Orivon
}

const FILES = new Map<string, string>([['lib/a.js', 'module.exports = 1'], ['lib/deep/b.json', '{}']])

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
})

describe('shimResolveFs over a page with a synchronous channel', () => {
  beforeEach(() => { (globalThis as GlobalWithOrivon).orivon = fakeOrivon(FILES) })

  it('stats a file as 0, a folder as 1 and what is not there as negative', () => {
    expect(shimResolveFs.stat(`${VIRTUAL_ROOT}/lib/a.js`)).toBe(0)
    expect(shimResolveFs.stat(`${VIRTUAL_ROOT}/lib`)).toBe(1)
    expect(shimResolveFs.stat(`${VIRTUAL_ROOT}/lib/none.js`)).toBeLessThan(0)
  })

  it('reads a file as text, and answers undefined for one that is not there', () => {
    expect(shimResolveFs.readText(`${VIRTUAL_ROOT}/lib/a.js`)).toBe('module.exports = 1')
    expect(shimResolveFs.readText(`${VIRTUAL_ROOT}/lib/none.js`)).toBeUndefined()
    expect(shimResolveFs.readText(`${VIRTUAL_ROOT}/lib`)).toBeUndefined()
  })

  it('answers the path itself for a real path, where it follows no link', () => {
    expect(shimResolveFs.realpath(`${VIRTUAL_ROOT}/lib/a.js`)).toBe(`${VIRTUAL_ROOT}/lib/a.js`)
    expect(shimResolveFs.realpath(`${VIRTUAL_ROOT}/lib/none.js`)).toBe(`${VIRTUAL_ROOT}/lib/none.js`)
  })
})

describe('shimResolveFs over a page with only readFileSync', () => {
  beforeEach(() => { (globalThis as GlobalWithOrivon).orivon = readOnlyOrivon(FILES, ['locked.js']) })

  it('takes a read that works for a file, a read that fails EISDIR for a folder and one that fails ENOENT for nothing', () => {
    expect(shimResolveFs.stat(`${VIRTUAL_ROOT}/lib/a.js`)).toBe(0)
    expect(shimResolveFs.stat(`${VIRTUAL_ROOT}/lib`)).toBe(1)
    expect(shimResolveFs.stat(`${VIRTUAL_ROOT}/lib/deep`)).toBe(1)
    expect(shimResolveFs.stat(`${VIRTUAL_ROOT}/nothing`)).toBeLessThan(0)
  })

  it('does not hide a refusal that is not "nothing there": a denied read is thrown by stat and by readText', () => {
    expect(() => shimResolveFs.stat(`${VIRTUAL_ROOT}/locked.js`)).toThrow(expect.objectContaining({ code: 'denied' }) as Error)
    expect(() => shimResolveFs.readText(`${VIRTUAL_ROOT}/locked.js`)).toThrow(expect.objectContaining({ code: 'denied' }) as Error)
  })

  it('resolves a folder\'s index through the same reads', () => {
    const Module = makeModule()
    installResolution(Module as never, {})
    const statics = Module as unknown as { _findPath: (request: string, paths: string[], isMain: boolean) => string | false }
    expect(statics._findPath('./lib/a', [VIRTUAL_ROOT], false)).toBe(`${VIRTUAL_ROOT}/lib/a.js`)
    expect(statics._findPath('./lib/none', [VIRTUAL_ROOT], false)).toBe(false)
  })
})

describe('a request for a native addon', () => {
  beforeEach(() => { (globalThis as GlobalWithOrivon).orivon = fakeOrivon(FILES) })

  const statics = (answeredAsWritten?: (request: string) => boolean): {
    _findPath: (request: string, paths: string[], isMain: boolean) => string | false
    _resolveFilename: (request: string, parent?: unknown) => string
  } => {
    const Module = makeModule()
    installResolution(Module as never, answeredAsWritten === undefined ? {} : { answeredAsWritten })
    return Module as never
  }

  it('names a .node file and nothing else', () => {
    expect(isAddonRequest('./native/x.node')).toBe(true)
    expect(isAddonRequest('/abs/x.node')).toBe(true)
    expect(isAddonRequest('./x.node.js')).toBe(false)
    expect(isAddonRequest('lodash')).toBe(false)
  })

  it('is answered as written, with no file looked for, when the install says so', () => {
    const module = statics(isAddonRequest)
    expect(module._findPath('./native/x.node', ['/app'], false)).toBe('/app/native/x.node')
    expect(module._findPath('/abs/x.node', ['/ignored'], false)).toBe('/abs/x.node')
    expect(module._findPath('./native/x.node', [], false)).toBe(false)
    expect(() => module._findPath('./native/x.node', [42 as never], false)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })

  it('a bare name that ends in .node is its own answer, and a path of it resolves from its parent', () => {
    const module = statics(isAddonRequest)
    const parent = { id: `${VIRTUAL_ROOT}/app/main.js`, filename: `${VIRTUAL_ROOT}/app/main.js`, paths: [] as string[], parent: null }
    expect(module._resolveFilename('prebuilt.node', parent)).toBe('prebuilt.node')
    expect(module._resolveFilename('./native/rel.node', parent)).toBe(`${VIRTUAL_ROOT}/app/native/rel.node`)
  })

  it('is looked for like any file when the install leaves the rule out, as Node does', () => {
    const module = statics()
    const parent = { id: `${VIRTUAL_ROOT}/app/main.js`, filename: `${VIRTUAL_ROOT}/app/main.js`, paths: [] as string[], parent: null }
    expect(() => module._resolveFilename('./native/rel.node', parent)).toThrow(expect.objectContaining({ code: 'MODULE_NOT_FOUND' }) as Error)
  })
})
