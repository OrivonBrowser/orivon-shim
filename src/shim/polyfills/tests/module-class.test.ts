// Module, the class a require is built on, held to Node's own beside it: the shape of the constructor, of an instance and
// of the prototype, and the static members this package builds.

import NodeModule from 'node:module'
import { describe, expect, it } from 'vitest'
import { Module as ShimModule } from '../module-class.js'
import shimModule from '../module.js'

type AnyModule = new (id?: string, parent?: unknown) => Record<string, unknown> & { children: unknown[], parent: unknown, paths?: string[] }
const Shim = ShimModule as unknown as AnyModule
const Node = NodeModule as unknown as AnyModule

/** What a descriptor says without its value. */
function flags (target: object, key: string): { enumerable: boolean | undefined, configurable: boolean | undefined, writable: boolean | undefined, get: boolean, set: boolean } | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  if (descriptor === undefined) return undefined
  return { enumerable: descriptor.enumerable, configurable: descriptor.configurable, writable: descriptor.writable, get: descriptor.get !== undefined, set: descriptor.set !== undefined }
}

/** What an instance shows of itself, so two classes can be compared whatever they are. */
function shapeOf (module: Record<string, unknown> & { children: unknown[] }): unknown {
  return {
    keys: Object.keys(module),
    fields: Object.fromEntries(Object.keys(module).map((key) => [key, key === 'children' ? module.children.length : module[key]])),
    flags: Object.keys(module).map((key) => flags(module, key)),
    paths: module.paths,
    parent: module.parent === undefined || module.parent === null ? module.parent : 'a module'
  }
}

describe('module.Module', () => {
  it('is the default export of module, and its own Module', () => {
    expect(shimModule).toBe(ShimModule)
    expect(ShimModule.Module).toBe(ShimModule)
    expect(NodeModule.Module).toBe(NodeModule)
  })

  it('is a function named Module that requires no argument, as Node\'s is', () => {
    expect([typeof ShimModule, ShimModule.name, ShimModule.length]).toEqual([typeof NodeModule, NodeModule.name, NodeModule.length])
    expect(Object.getPrototypeOf(ShimModule)).toBe(Function.prototype)
    expect(Object.getPrototypeOf(ShimModule.prototype)).toBe(Object.prototype)
    expect(flags(ShimModule, 'prototype')).toEqual(flags(NodeModule, 'prototype'))
  })

  it('makes an instance with Node\'s fields in Node\'s order, with and without a parent', () => {
    for (const [id, withParent] of [['/x/a.js', true], ['/x/a.js', false], ['', false], ['internal/preload', true], ['a.js', true]] as const) {
      const shimParent = new Shim('/p.js')
      const nodeParent = new Node('/p.js')
      const shim = withParent ? new Shim(id, shimParent) : new Shim(id)
      const node = withParent ? new Node(id, nodeParent) : new Node(id)
      expect(shapeOf(shim), id).toEqual(shapeOf(node))
      expect(shim.parent === (withParent ? shimParent : undefined), id).toBe(true)
      expect(shimParent.children.length, id).toBe(nodeParent.children.length)
      expect(shimParent.children.includes(shim), id).toBe(withParent)
    }
    const none = new Shim()
    expect([none.id, none.path, none.filename, none.loaded, none.paths]).toEqual(['', '.', null, false, undefined])
  })

  it('has no parent of its own when made with none, and a null parent is kept as it is', () => {
    expect(new Shim('/a.js').parent).toBeUndefined()
    expect(new Shim('/a.js', null).parent).toBeNull()
    expect(new Node('/a.js', null).parent).toBeNull()
  })

  it('answers Module.call on an object of its prototype, which is how a library inherits from it', () => {
    const inherits = (Class: typeof ShimModule | typeof NodeModule): unknown => {
      const instance = Object.create(Class.prototype) as Record<string, unknown>
      ;(Class as unknown as { call: (self: unknown, id: string) => void }).call(instance, '/q/r.js')
      return [instance.id, instance.path, instance.loaded, Object.keys(instance)]
    }
    expect(inherits(ShimModule)).toEqual(inherits(NodeModule))
    const message = (Class: typeof ShimModule | typeof NodeModule): string => { try { (Class as unknown as (id: string) => void)('x'); return 'returned' } catch (error) { return `${(error as Error).constructor.name}` } }
    expect(message(ShimModule)).toBe(message(NodeModule))
  })

  it('keeps the first requirer as parent through an accessor that is no field of the instance', () => {
    const first = new Shim('/first.js')
    const second = new Shim('/second.js')
    const module = new Shim('/m.js', first)
    expect(flags(ShimModule.prototype, 'parent')).toEqual(flags(NodeModule.prototype, 'parent'))
    module.parent = second
    expect(module.parent).toBe(second)
    expect(Object.keys(module)).not.toContain('parent')
    expect(Object.getOwnPropertyNames(module)).not.toContain('parent')
  })

  it('has the members of Node\'s prototype, each with the same length and attributes', () => {
    expect(Object.getOwnPropertyNames(ShimModule.prototype).sort()).toEqual(Object.getOwnPropertyNames(NodeModule.prototype).sort())
    for (const key of ['load', 'require', '_compile', 'isPreloading', 'parent']) {
      expect(flags(ShimModule.prototype, key), key).toEqual(flags(NodeModule.prototype, key))
    }
    for (const key of ['load', 'require', '_compile']) {
      const [shim, node] = [(ShimModule.prototype as unknown as Record<string, () => void>)[key], (NodeModule.prototype as unknown as Record<string, () => void>)[key]]
      expect([typeof shim, shim?.length], key).toEqual([typeof node, node?.length])
    }
    expect(new Shim('/a.js').isPreloading).toBe(false)
  })

  it('answers constructor with itself', () => {
    expect(new Shim('/a.js').constructor).toBe(ShimModule)
    expect(ShimModule.prototype.constructor).toBe(ShimModule)
    expect(NodeModule.prototype.constructor).toBe(NodeModule)
  })

  it('holds Module._cache and Module._extensions as objects with no prototype, the extensions Node has, in Node\'s order', () => {
    expect(Object.getPrototypeOf(ShimModule._cache)).toBeNull()
    expect(Object.getPrototypeOf(ShimModule._extensions)).toBeNull()
    expect(Object.keys(ShimModule._extensions)).toEqual(Object.keys((NodeModule as unknown as { _extensions: object })._extensions))
    expect(Object.keys(ShimModule._extensions)).toEqual(['.js', '.json', '.node'])
    for (const key of ['_cache', '_extensions']) expect(flags(ShimModule, key), key).toEqual(flags(NodeModule, key))
  })

  it('has the statics this package builds, as functions of Node\'s length with Node\'s attributes', () => {
    const built = ['_load', '_resolveFilename', '_findPath', '_resolveLookupPaths', '_nodeModulePaths', '_initPaths', '_preloadModules', '_debug', 'createRequire', 'runMain', 'isBuiltin', 'Module']
    for (const key of built) {
      const [shim, node] = [(ShimModule as unknown as Record<string, (...args: never[]) => unknown>)[key], (NodeModule as unknown as Record<string, (...args: never[]) => unknown>)[key]]
      expect(typeof shim, key).toBe('function')
      expect(shim?.length, key).toBe(node?.length)
      expect(flags(ShimModule, key), key).toEqual(flags(NodeModule, key))
    }
  })

  it('has Node\'s wrap and wrapper, as accessors with Node\'s attributes', () => {
    expect(ShimModule.wrap('x')).toBe(NodeModule.wrap('x'))
    expect(ShimModule.wrap('')).toBe(NodeModule.wrap(''))
    const nodeWrapper = (NodeModule as unknown as { wrapper: string[] }).wrapper
    expect(ShimModule.wrapper).toEqual(nodeWrapper)
    expect(Array.isArray(ShimModule.wrapper)).toBe(Array.isArray(nodeWrapper))
    for (const key of ['wrap', 'wrapper']) expect(flags(ShimModule, key), key).toEqual(flags(NodeModule, key))
  })

  it('names every member of Node\'s module that this package builds on Module itself and not only on the module namespace', () => {
    const shimNames = new Set(Object.keys(ShimModule))
    for (const key of ['_load', '_resolveFilename', '_findPath', '_resolveLookupPaths', '_nodeModulePaths', '_initPaths', '_preloadModules', '_debug', 'createRequire', 'runMain', 'isBuiltin', 'builtinModules', '_cache', '_extensions', 'Module']) {
      expect(shimNames.has(key), key).toBe(true)
    }
  })
})
