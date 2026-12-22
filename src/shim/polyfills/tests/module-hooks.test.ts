// `module.registerHooks` and `module.syncBuiltinESMExports` against Node's own, which runs beside the shim here
// (`node:module`, which a test file does not alias to the shim): what the handle is, what a bad argument throws, and what a
// named import keeps after a patch. The chains themselves, through each side's own `require`, are in module-hooks-chain.test.ts.

import { execFileSync } from 'node:child_process'
import { registerHooks as nodeRegisterHooks } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import fsDefault, * as fsNamespace from '../../fs/fs.js'
import shimModule from '../module.js'
import { registerHooks, syncBuiltinESMExports, type ModuleHooks } from '../module-customization.js'
import { register } from '../module-import.js'

type Register = (hooks?: unknown) => ModuleHooks

/** What a call answered or threw, as a program can read it. */
function outcome (run: () => unknown): unknown {
  try {
    return { returned: run() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { threw: { name, code, message } }
  }
}

/** The handle `registerHooks` answers, as a program can read it, undone again. */
function handleShape (register: Register, hooks: unknown): unknown {
  const handle = register(hooks)
  try {
    const prototype = Object.getPrototypeOf(handle) as { constructor: { name: string, length: number } }
    const deregister = Object.getOwnPropertyDescriptor(prototype, 'deregister')
    return {
      keys: Object.keys(handle),
      names: Object.getOwnPropertyNames(handle),
      symbols: Object.getOwnPropertySymbols(handle).map((symbol) => symbol.description),
      own: Object.entries(Object.getOwnPropertyDescriptors(handle)).map(([key, d]) => [key, d.writable, d.enumerable, d.configurable, typeof d.value]),
      frozen: Object.isFrozen(handle),
      constructorName: prototype.constructor.name,
      constructorLength: prototype.constructor.length,
      prototypeNames: Object.getOwnPropertyNames(prototype),
      deregister: [deregister?.enumerable, deregister?.writable, deregister?.configurable, handle.deregister.length, handle.deregister.name],
      string: String(handle),
      resolveKept: handle.resolve === (hooks as { resolve?: unknown } | undefined)?.resolve,
      loadKept: handle.load === (hooks as { load?: unknown } | undefined)?.load
    }
  } finally {
    handle.deregister()
  }
}

const noop = (() => {}) as never

const ARGUMENTS: Array<[string, unknown]> = [
  ['an empty object', {}],
  ['a resolve hook', { resolve: noop }],
  ['a load hook', { load: noop }],
  ['both hooks', { resolve: noop, load: noop }],
  ['a number', 5],
  ['a string', 'x'],
  ['a falsy resolve', { resolve: 0 }],
  ['an empty-string load', { load: '' }],
  ['null hooks', { resolve: null, load: undefined }],
  ['a class as a hook', { resolve: class A {} }]
]

const REFUSED: Array<[string, unknown[]]> = [
  ['no argument', []],
  ['null', [null]],
  ['undefined', [undefined]],
  ['a string resolve', [{ resolve: 'x' }]],
  ['a number load', [{ load: 5 }]],
  ['an object resolve', [{ resolve: {} }]],
  ['a true resolve', [{ resolve: true }]],
  ['an array load', [{ load: [] }]],
  ['a bad resolve before a bad load', [{ resolve: 'x', load: 5 }]]
]

describe('registerHooks', () => {
  const kept: ModuleHooks[] = []
  afterEach(() => { for (const handle of kept.splice(0)) handle.deregister() })

  it.each(ARGUMENTS)('answers a handle shaped as Node\'s for %s', (_name, hooks) => {
    expect(handleShape(registerHooks as Register, hooks)).toEqual(handleShape(nodeRegisterHooks as unknown as Register, hooks))
  })

  it.each(REFUSED)('throws what Node throws for %s', (_name, args) => {
    const call = (register: (...args: unknown[]) => unknown): unknown => outcome(() => register(...args))
    const answer = call(registerHooks as never) as { threw?: object }
    expect(answer.threw).toBeDefined()
    expect(answer).toEqual(call(nodeRegisterHooks as never))
  })

  it('is a function of one argument, named as Node names it', () => {
    expect([registerHooks.name, registerHooks.length]).toEqual([nodeRegisterHooks.name, nodeRegisterHooks.length])
  })

  it('deregisters twice without complaint, and refuses a handle with no `this`, as Node does', () => {
    const shim = registerHooks({})
    const node = nodeRegisterHooks({})
    expect(outcome(() => { shim.deregister(); shim.deregister() })).toEqual(outcome(() => { node.deregister(); node.deregister() }))
    const detached = (handle: { deregister: () => void }): unknown => outcome(() => { handle.deregister.call(undefined) })
    expect(detached(registerHooks({}))).toEqual(detached(nodeRegisterHooks({})))
    expect(outcome(() => { shim.deregister.call({}) })).toEqual(outcome(() => { node.deregister.call({}) }))
  })

  it('reads each hook once from the object it is given, as a destructuring does', () => {
    const reads: string[] = []
    const hooks = { get resolve () { reads.push('resolve'); return noop }, get load () { reads.push('load'); return noop } }
    kept.push(registerHooks(hooks))
    const shim = [...reads]
    reads.length = 0
    nodeRegisterHooks(hooks as never).deregister()
    expect(shim).toEqual(reads)
  })

  it('cannot have its hooks replaced once registered', () => {
    const handle = registerHooks({ resolve: noop })
    kept.push(handle)
    const assign = (target: object): unknown => outcome(() => { 'use strict'; (target as { resolve: unknown }).resolve = 3 })
    expect(assign(handle)).toEqual(assign(nodeRegisterHooks({ resolve: noop })))
  })
})

describe('syncBuiltinESMExports', () => {
  it('is a function of no argument that answers undefined', () => {
    expect([syncBuiltinESMExports.name, syncBuiltinESMExports.length, syncBuiltinESMExports()]).toEqual(['syncBuiltinESMExports', 0, undefined])
  })

  // Node: the named export follows the patch once this is called. Measured here, in a Node of its own.
  it('is where Node differs: a named import follows a patch of the default object only in Node', () => {
    const script = `
      import fs, * as ns from 'node:fs'
      import { syncBuiltinESMExports } from 'node:module'
      const original = fs.readFileSync
      const patched = () => 'patched'
      fs.readFileSync = patched
      const before = ns.readFileSync === original
      syncBuiltinESMExports()
      console.log(JSON.stringify({ before, after: ns.readFileSync === patched }))
    `
    const node = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })) as { before: boolean, after: boolean }
    expect(node).toEqual({ before: true, after: true })

    const members = fsDefault as unknown as Record<string, unknown>
    const original = members.readFileSync
    const named = fsNamespace.readFileSync
    const patched = (): string => 'patched'
    members.readFileSync = patched
    try {
      expect(fsNamespace.readFileSync).toBe(named)
      expect(syncBuiltinESMExports()).toBeUndefined()
      expect(fsNamespace.readFileSync).toBe(named)
      expect(fsNamespace.readFileSync).not.toBe(patched)
    } finally {
      members.readFileSync = original
    }
  })
})

describe('register', () => {
  it('answers undefined for a hook module it can resolve, and throws what Node throws for one it cannot', () => {
    expect(register('data:text/javascript,', 'data:')).toBeUndefined()
    expect(() => register('node:nowhere')).toThrow(expect.objectContaining({ code: 'ERR_UNKNOWN_BUILTIN_MODULE' }))
    expect(() => register(5)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('is the member `require(\'module\')` holds, with registerHooks and syncBuiltinESMExports beside it', () => {
    const members = shimModule as unknown as Record<string, unknown>
    expect([members.register, members.registerHooks, members.syncBuiltinESMExports]).toEqual([register, registerHooks, syncBuiltinESMExports])
  })
})
