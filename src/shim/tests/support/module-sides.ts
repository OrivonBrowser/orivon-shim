// The shim's Module held to Node's own: the same files for each (in the app's fs for the shim, in a temporary folder for
// Node), one scenario run on both sides and the two answers compared. A test file calls `moduleSides()` once at its top.

import NodeModule from 'node:module'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import ShimModule from '../../polyfills/module.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'

/**
 * A test of a scenario that names a path or a file URL, held to what Node answers beside it, which the running Node can
 * answer as Node on Linux does everywhere but on Windows. There its loader answers Windows paths: a drive, backslashes,
 * `file:///C:/` URLs with the `~` of a short name escaped, a cache keyed by them. The shim's guest is POSIX whatever
 * the host, so on Windows that comparison has no answer of Node's to hold the shim to, and it is made on Linux and
 * macOS (as module-resolve.test.ts does for the resolution itself).
 */
export const itBesideNode = it.skipIf(process.platform === 'win32')

export interface Mod {
  id: string
  path: string
  filename: string | null
  loaded: boolean
  exports: unknown
  children: Mod[]
  parent: Mod | null | undefined
  paths?: string[]
  isPreloading: boolean
  load (filename: string): void
  require (id: unknown): unknown
  _compile: (content: string, filename: string) => unknown
}

export type Req = ((id: unknown) => unknown) & {
  resolve: ((id: unknown, options?: unknown) => string) & { paths: (id: unknown) => string[] | null }
  cache: unknown
  extensions: unknown
  main: unknown
}

/** The members of Node's `module` a comparison reaches, typed loosely: both sides are driven through the same code. */
export interface ModClass {
  new (id?: string, parent?: Mod | null): Mod
  _cache: Record<string, Mod | undefined>
  _extensions: Record<string, ((module: Mod, filename: string) => unknown) | undefined>
  _load: (request: string, parent?: Mod | null, isMain?: boolean) => unknown
  _resolveFilename: (request: string, parent?: Mod | null, isMain?: boolean, options?: unknown) => string
  _preloadModules: (requests: unknown) => unknown
  _debug: (...args: unknown[]) => unknown
  createRequire: (filename: string | URL) => Req
  runMain: (main?: string) => unknown
  wrap: (script: string) => string
  wrapper: string[]
}

/** One side of a comparison: a class of modules, the folder its files are in, and a `require` of a module at `<root>/main.js`. */
export interface Side {
  name: 'shim' | 'node'
  Module: ModClass
  root: string
  require: Req
}

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

export const nodeClass = NodeModule as unknown as ModClass
export const shimClass = ShimModule as unknown as ModClass

function fail (code: string): Error {
  return Object.assign(new Error(code), { name: 'OrivonError', code: code === 'ENOENT' ? 'notFound' : code === 'EISDIR' ? 'invalid' : 'denied', platformCode: code })
}

/** A path as a scenario reports it, the same on both sides. */
export function scrub (side: Side, value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'string' ? item.split(side.root).join('<root>') : item === undefined ? '<undefined>' : item)) as unknown
}

/** What a call throws, as far as a program can tell. */
export function thrown (call: () => unknown): unknown {
  try {
    call()
  } catch (error) {
    const caught = error as Error & { code?: string }
    return { name: caught.constructor.name, code: caught.code, message: caught.message.split('\n')[0] }
  }
  return 'did not throw'
}

/** `Module[name]` replaced for the length of `body`. */
export function patched<K extends keyof ModClass, T> (side: Side, name: K, replacement: ModClass[K], body: () => T): T {
  const original = side.Module[name]
  side.Module[name] = replacement
  try {
    return body()
  } finally {
    side.Module[name] = original
  }
}

/** Installs the app's fs and the cleanup of both sides' caches around each test, and returns the helpers that build a comparison. */
export function moduleSides (): {
  both: (tree: Record<string, string>) => [Side, Side]
  compare: (tree: Record<string, string>, scenario: (side: Side) => unknown) => unknown
} {
  const files = new Map<string, string>()
  const roots: string[] = []

  /** A folder the tree's files sit in: reading it fails as a folder does, which is how a page with no `stat` tells a folder from a missing file. */
  function isFolder (path: string): boolean {
    const folder = path.replace(/\/+$/, '')
    return folder !== '' && [...files.keys()].some((name) => name.startsWith(`${folder}/`))
  }

  beforeEach(() => {
    files.clear()
    ;(globalThis as GlobalWithOrivon).orivon = {
      fs: {
        readFileSync: (path: string) => {
          if (path.endsWith('.d') || path === 'lib' || isFolder(path)) throw fail('EISDIR')
          const text = files.get(path)
          if (text === undefined) throw fail('ENOENT')
          return new TextEncoder().encode(text)
        }
      }
    } as unknown as Orivon
    for (const key of Object.keys(shimClass._cache)) delete shimClass._cache[key]
  })

  afterEach(() => {
    delete (globalThis as GlobalWithOrivon).orivon
    for (const root of roots.splice(0)) {
      for (const key of Object.keys(nodeClass._cache)) if (key.startsWith(root)) delete nodeClass._cache[key]
      rmSync(root, { recursive: true, force: true })
    }
    vi.restoreAllMocks()
  })

  function both (tree: Record<string, string>): [Side, Side] {
    // The folder's real path: Node's loader names a file by its real path (a macOS temporary folder is a link, /var to /private/var).
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'module-sides-')))
    roots.push(root)
    for (const [path, text] of Object.entries(tree)) {
      files.set(path, text)
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    return [
      { name: 'shim', Module: shimClass, root: VIRTUAL_ROOT, require: shimClass.createRequire(`${VIRTUAL_ROOT}/main.js`) },
      { name: 'node', Module: nodeClass, root, require: nodeClass.createRequire(join(root, 'main.js')) }
    ]
  }

  /** What a scenario reports, run on both sides and required to be the same; the answer is returned for a literal check. */
  function compare (tree: Record<string, string>, scenario: (side: Side) => unknown): unknown {
    const [shim, node] = both(tree)
    const shimResult = scrub(shim, scenario(shim))
    const nodeResult = scrub(node, scenario(node))
    expect(shimResult).toEqual(nodeResult)
    return shimResult
  }

  return { both, compare }
}
