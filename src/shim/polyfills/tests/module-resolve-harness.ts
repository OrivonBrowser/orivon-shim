// The two sides of a comparison of the shim's module resolution with Node's: a real temporary folder holding the fixture
// tree, which Node resolves in, and the same tree as the files of an app behind a fake `orivon.fs`, which the shim resolves
// in. Each lookup runs on both and answers the same shape: the answer, or the error with its class, code, message and path
// fields, and the warnings it emitted, the tree's root written as `<root>`.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import NodeModule from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { installResolution } from '../module-resolve-statics.js'
import { FILES, type Lookup } from './module-resolve-fixture.js'

export type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
const SYNCHRONOUS = Symbol.for('orivon.synchronous')

export interface NodeModuleStatics {
  _resolveFilename: (request: string, parent: unknown, isMain?: boolean, options?: unknown) => string
  _nodeModulePaths: (from: string) => string[]
  _pathCache: Record<string, string>
  isBuiltin: (id: string) => boolean
  findPackageJSON: (...args: unknown[]) => string | undefined
}

export const nodeModule = NodeModule as unknown as NodeModuleStatics

function notFound (): Error {
  return Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
}

function isDirectory (files: ReadonlyMap<string, string>, confined: string): boolean {
  if (confined === '.') return true
  const prefix = `${confined}/`
  for (const key of files.keys()) if (key.startsWith(prefix)) return true
  return false
}

/** `orivon.fs` of an app whose own folder holds `files`: the whole-file read and the synchronous twin's stat that resolution reads through. */
export function fakeOrivon (files: ReadonlyMap<string, string>): Orivon {
  const stat = (path: string): { size: number, isFile: boolean, isDirectory: boolean, mtimeMs: number } => {
    const text = files.get(path)
    if (text !== undefined) return { size: text.length, isFile: true, isDirectory: false, mtimeMs: 0 }
    if (isDirectory(files, path)) return { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }
    throw notFound()
  }
  const orivon = {
    fs: {
      readFileSync: (path: string) => {
        const text = files.get(path)
        if (text !== undefined) return new TextEncoder().encode(text)
        if (isDirectory(files, path)) throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'invalid', platformCode: 'EISDIR' })
        throw notFound()
      }
    },
    [SYNCHRONOUS]: { fs: { stat, readdir: () => { throw notFound() } } }
  }
  return withNoLinksOrivon(orivon) as unknown as Orivon
}

/** A stand-in for the `Module` class: a function that takes `(id, parent)` and carries `_extensions` with the three handlers Node has. */
export function makeModule (): Function & Record<string, unknown> {
  function Module (this: { id: string, filename: string | null, paths: string[], parent: unknown }, id = '', parent?: unknown): void {
    this.id = id
    this.filename = null
    this.paths = []
    this.parent = parent ?? null
  }
  const handler = (): void => {}
  Module._extensions = Object.assign(Object.create(null) as Record<string, unknown>, { '.js': handler, '.json': handler, '.node': handler })
  return Module as unknown as Function & Record<string, unknown>
}

export interface Outcome {
  answer?: unknown
  error?: Record<string, unknown>
  warnings: Array<{ type: unknown, code: unknown, message: string }>
}

const ERROR_FIELDS = ['requireStack', 'path', 'requestPath', 'url', 'input'] as const

export function describeError (error: unknown, normalise: (text: string) => string): Record<string, unknown> {
  const subject = error as Error & Record<string, unknown>
  const out: Record<string, unknown> = { constructor: subject.constructor.name, name: subject.name, code: subject.code, message: normalise(subject.message) }
  for (const key of ERROR_FIELDS) {
    const value = subject[key]
    if (value !== undefined) out[key] = Array.isArray(value) ? (value as string[]).map(normalise) : typeof value === 'string' ? normalise(value) : value
  }
  return out
}

function lookupRoot (lookup: Lookup, root: string): Lookup {
  const swap = (text: string): string => text.replace('/__ROOT__', root).replace(/^__ROOT__/, root)
  if (lookup.op === 'resolve') {
    return { ...lookup, request: swap(lookup.request), ...(lookup.options?.paths === undefined ? {} : { options: { paths: (lookup.options.paths as string[]).map(swap) } }) }
  }
  return { ...lookup, specifier: swap(lookup.specifier), ...(lookup.base === undefined ? {} : { base: swap(lookup.base) }) }
}

export function labelOf (lookup: Lookup): string {
  return lookup.op === 'resolve'
    ? `resolve ${JSON.stringify(lookup.request)} from ${lookup.from}${lookup.options === undefined ? '' : ` with paths ${JSON.stringify(lookup.options.paths)}`}`
    : `findPackageJSON ${JSON.stringify(lookup.specifier)}${lookup.base === undefined ? '' : ` from ${lookup.base}`}`
}

/** Both sides, made once for a suite: `open()` in `beforeAll`, `close()` in `afterAll`. */
export class Sides {
  diskRoot = ''
  private scratch = ''
  readonly files = new Map<string, string>(Object.entries(FILES))
  readonly shimModule = makeModule()
  /** The entries `Module._pathCache` of Node held before any lookup of the suite. */
  nodeCacheBefore: string[] = []

  open (): void {
    this.scratch = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-module-resolve-')))
    this.diskRoot = join(this.scratch, 'tree')
    for (const [relative, text] of Object.entries(FILES)) {
      const file = join(this.diskRoot, relative)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
    ;(globalThis as GlobalWithOrivon).orivon = fakeOrivon(this.files)
    installResolution(this.shimModule as never, {
      isBuiltin: (request) => nodeModule.isBuiltin(request),
      canBeRequiredWithoutScheme: (id) => !id.startsWith('node:') && nodeModule.isBuiltin(id)
    })
    this.nodeCacheBefore = Object.keys(nodeModule._pathCache)
  }

  close (): void {
    delete (globalThis as GlobalWithOrivon).orivon
    rmSync(this.scratch, { recursive: true, force: true })
  }

  private outcome (run: () => unknown, normalise: (text: string) => string): Outcome {
    const warnings: Outcome['warnings'] = []
    const spy = vi.spyOn(process, 'emitWarning').mockImplementation(((message: unknown, type?: unknown, code?: unknown) => {
      warnings.push({ type, code, message: normalise(String(message)) })
    }) as typeof process.emitWarning)
    const result: Outcome = { warnings }
    try {
      result.answer = run()
      if (typeof result.answer === 'string') result.answer = normalise(result.answer)
    } catch (error) {
      result.error = describeError(error, normalise)
    } finally {
      spy.mockRestore()
    }
    return result
  }

  onNode (lookup: Lookup): Outcome {
    const real = lookupRoot(lookup, this.diskRoot)
    return this.outcome(() => {
      if (real.op === 'resolve') {
        const parentName = join(this.diskRoot, real.from)
        const parent = new NodeModule(parentName, undefined) as unknown as { filename: string, paths: string[] }
        parent.filename = parentName
        parent.paths = nodeModule._nodeModulePaths(dirname(parentName))
        const options = real.options === undefined ? undefined : { paths: real.options.paths }
        return nodeModule._resolveFilename(real.request, parent, false, options)
      }
      return real.base === undefined ? nodeModule.findPackageJSON(real.specifier) : nodeModule.findPackageJSON(real.specifier, real.base)
    }, (text) => text.replaceAll(this.diskRoot, '<root>'))
  }

  onShim (lookup: Lookup): Outcome {
    const virtual = lookupRoot(lookup, VIRTUAL_ROOT)
    const statics = this.shimModule as unknown as {
      _resolveFilename: (request: string, parent: unknown, isMain?: boolean, options?: unknown) => string
      _nodeModulePaths: (from: string) => string[]
      findPackageJSON: (...args: unknown[]) => string | undefined
    }
    return this.outcome(() => {
      if (virtual.op === 'resolve') {
        const parentName = `${VIRTUAL_ROOT}/${virtual.from}`
        const Module = this.shimModule as unknown as new (id: string) => { filename: string | null, paths: string[] }
        const parent = new Module(parentName)
        parent.filename = parentName
        parent.paths = statics._nodeModulePaths(dirname(parentName))
        const options = virtual.options === undefined ? undefined : { paths: virtual.options.paths }
        return statics._resolveFilename(virtual.request, parent, false, options)
      }
      return virtual.base === undefined ? statics.findPackageJSON(virtual.specifier) : statics.findPackageJSON(virtual.specifier, virtual.base)
    }, (text) => text.replaceAll(VIRTUAL_ROOT, '<root>'))
  }

  /** `Module._pathCache` of each side as `[key, value]` pairs of the lookups of the suite: the request and the folders of the tree that were searched, in the order they were made, the root written as `<root>`. */
  cacheEntries (side: 'node' | 'shim'): Array<[string, string]> {
    const root = side === 'node' ? this.diskRoot : VIRTUAL_ROOT
    const cache = side === 'node' ? nodeModule._pathCache : (this.shimModule as unknown as { _pathCache: Record<string, string> })._pathCache
    const text = (value: string): string => value.replaceAll(root, '<root>')
    return Object.keys(cache)
      .filter((key) => (side !== 'node' || !this.nodeCacheBefore.includes(key)) && key.includes(root))
      .map((key) => {
        const [request, ...folders] = key.split('\x00')
        const inside = folders.filter((folder) => (folder === root || folder.startsWith(`${root}/`)) && !/\/\.node_(modules|libraries)$/.test(folder))
        return [text([request, ...inside].join('\x00')), text(cache[key] as string)]
      })
  }
}
