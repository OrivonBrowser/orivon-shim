// `perf_hooks.constants` against Node 24.11.1's own: every key in its order, every descriptor, the prototype, whether the table can still
// be extended, and the descriptor of the property on the module. Nothing about it may drift from Node's without a test saying so.

import nodePerfHooks, { constants as nodeConstants } from 'node:perf_hooks'
import { describe, expect, it } from 'vitest'
import perfHooks, * as perfHooksNamespace from '../perf-hooks.js'
import { constants } from '../perf-constants.js'

describe('perf_hooks.constants is Node\'s table', () => {
  it('has Node\'s own keys in Node\'s order, 24 names of which 11 are enumerable', () => {
    expect(Reflect.ownKeys(constants)).toEqual(Reflect.ownKeys(nodeConstants))
    expect(Reflect.ownKeys(constants)).toHaveLength(24)
    expect(Object.keys(constants)).toEqual(Object.keys(nodeConstants))
    expect(Object.keys(constants)).toHaveLength(11)
  })

  it('gives every name Node\'s whole descriptor: its value, read-only, permanent, and enumerable or not as Node\'s is', () => {
    expect(Object.getOwnPropertyDescriptors(constants)).toEqual(Object.getOwnPropertyDescriptors(nodeConstants))
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(constants))) {
      expect(descriptor.writable, name).toBe(false)
      expect(descriptor.configurable, name).toBe(false)
    }
  })

  it('is a plain object, as extensible as Node\'s, and refuses a write and a delete as Node\'s does', () => {
    expect(Object.getPrototypeOf(constants)).toBe(Object.getPrototypeOf(nodeConstants))
    expect(Object.getPrototypeOf(constants)).toBe(Object.prototype)
    expect(Object.isExtensible(constants)).toBe(Object.isExtensible(nodeConstants))
    expect(Object.isSealed(constants)).toBe(Object.isSealed(nodeConstants))
    expect(Object.isFrozen(constants)).toBe(Object.isFrozen(nodeConstants))
    const attempt = (table: Record<string, unknown>, act: (table: Record<string, unknown>) => unknown): string => {
      try { return `ok ${String(act(table))}` } catch (error) { return `throws ${(error as Error).name}` }
    }
    const writes = (table: Record<string, unknown>): unknown => { table.NODE_PERFORMANCE_GC_MAJOR = 99; return table.NODE_PERFORMANCE_GC_MAJOR }
    const deletes = (table: Record<string, unknown>): unknown => delete table.NODE_PERFORMANCE_GC_MINOR
    for (const act of [writes, deletes]) {
      expect(attempt(constants as unknown as Record<string, unknown>, act)).toBe(attempt(nodeConstants as unknown as Record<string, unknown>, act))
    }
  })

  it('is the same property on the module as Node\'s: read-only, enumerable and permanent, the one table every way an app reaches it', () => {
    expect(Object.getOwnPropertyDescriptor(perfHooks, 'constants')).toEqual({ ...Object.getOwnPropertyDescriptor(nodePerfHooks, 'constants'), value: constants })
    expect(Object.getOwnPropertyDescriptor(nodePerfHooks, 'constants')).toMatchObject({ writable: false, enumerable: true, configurable: false })
    expect(perfHooks.constants).toBe(constants)
    expect(perfHooksNamespace.constants).toBe(constants)
  })
})
