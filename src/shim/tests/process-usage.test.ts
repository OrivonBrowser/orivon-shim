// process.cpuUsage, threadCpuUsage, resourceUsage, availableMemory and constrainedMemory. The shape and the argument
// checks are Node's, compared with the Node running this test; the values are estimates (a page cannot read its CPU
// time), so they are checked for what a reader relies on: integers, never decreasing, the heap figures the engine gives.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import type { ShimProcess } from '../globals-types.js'

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target.process as ShimProcess
}

/** How a call ends, as far as a caller can tell: the class, the code, the text Node prints, and which keys are enumerable. (Not the stack: vitest rewrites its header.) */
function outcome (call: () => unknown): { threw: false, value: unknown } | { threw: true, name: string, code: unknown, text: string, keys: string[] } {
  try {
    return { threw: false, value: call() }
  } catch (error) {
    const failure = error as Error & { code?: unknown }
    return { threw: true, name: failure.name, code: failure.code, text: String(failure), keys: Object.keys(failure) }
  }
}

const nodeProcess = globalThis.process as unknown as { cpuUsage: (previous?: unknown) => unknown, threadCpuUsage: (previous?: unknown) => unknown }

const WRONG_PREVIOUS: Array<[string, unknown]> = [
  ['a number', 1],
  ['a string', 'a'],
  ['an array', []],
  ['a function', () => {}],
  ['an empty object', {}],
  ['no system', { user: 1 }],
  ['no user', { system: 0 }],
  ['a string user', { user: 'a', system: 0 }],
  ['a string system', { user: 1, system: 'a' }],
  ['a bigint user', { user: 1n, system: 0 }],
  ['a null user', { user: null, system: 0 }],
  ['a negative user', { user: -1, system: 0 }],
  ['a negative system', { user: 0, system: -1 }],
  ['a NaN user', { user: Number.NaN, system: 0 }],
  ['an infinite user', { user: Number.POSITIVE_INFINITY, system: 0 }],
  ['a user past the safe integers', { user: 1e18, system: 0 }],
  ['a long string', 'x'.repeat(40)]
]

describe('process.cpuUsage and threadCpuUsage', () => {
  for (const name of ['cpuUsage', 'threadCpuUsage'] as const) {
    it(`${name}() answers { user, system } in whole microseconds that never decrease`, () => {
      const process = install()
      const first = process[name]()
      expect(Object.keys(first)).toEqual(['user', 'system'])
      expect(Number.isInteger(first.user)).toBe(true)
      expect(Number.isInteger(first.system)).toBe(true)
      expect(first.user).toBeGreaterThan(0)
      const second = process[name]()
      expect(second.user).toBeGreaterThanOrEqual(first.user)
    })

    it(`${name}(previous) is the difference since a previous reading, as Node's is`, () => {
      const process = install()
      const before = process[name]()
      const delta = process[name](before)
      expect(Object.keys(delta)).toEqual(['user', 'system'])
      expect(delta.user).toBeGreaterThanOrEqual(0)
      expect(delta.system).toBe(0)
      // A fractional previous reading is a number, so it is taken (Node's answer is its own difference).
      expect(process[name]({ user: 1.5, system: 0 }).user).toBeGreaterThan(0)
    })

    it(`${name} checks its argument with Node's own errors and messages`, () => {
      const process = install()
      for (const [label, previous] of WRONG_PREVIOUS) {
        const shim = outcome(() => process[name](previous as never))
        const node = outcome(() => nodeProcess[name](previous))
        expect(node.threw, label).toBe(true)
        expect(shim, label).toEqual(node)
      }
    })

    it(`${name} ignores a previous value that is falsy, as Node does`, () => {
      const process = install()
      for (const previous of [undefined, null, 0, '', false]) {
        expect(Object.keys(process[name](previous as never))).toEqual(['user', 'system'])
      }
    })

    it(`${name} takes one argument`, () => {
      expect(install()[name].length).toBe(1)
    })
  }
})

describe('process.resourceUsage', () => {
  it('answers Node\'s sixteen keys, in Node\'s order, as integers', () => {
    const usage = install().resourceUsage()
    const node = (globalThis.process as unknown as { resourceUsage: () => Record<string, unknown> }).resourceUsage()
    expect(Object.keys(usage)).toEqual(Object.keys(node))
    for (const value of Object.values(usage)) expect(Number.isInteger(value)).toBe(true)
  })

  it('reports the CPU times as cpuUsage does and counts nothing it cannot read', () => {
    const process = install()
    const usage = process.resourceUsage()
    expect(usage['userCPUTime']).toBeGreaterThan(0)
    expect(usage['systemCPUTime']).toBe(0)
    for (const key of ['sharedMemorySize', 'unsharedDataSize', 'unsharedStackSize', 'minorPageFault', 'majorPageFault', 'swappedOut', 'fsRead', 'fsWrite', 'ipcSent', 'ipcReceived', 'signalsCount', 'voluntaryContextSwitches', 'involuntaryContextSwitches']) {
      expect(usage[key], key).toBe(0)
    }
  })

  describe('with a heap reading from the engine', () => {
    const performanceWithMemory = performance as unknown as { memory?: unknown }
    afterEach(() => { delete performanceWithMemory.memory })

    it('maxRSS is the largest total heap seen, in kilobytes, and never shrinks', () => {
      const process = install()
      expect(process.resourceUsage()['maxRSS']).toBe(0)
      performanceWithMemory.memory = { usedJSHeapSize: 1, totalJSHeapSize: 10_240_001, jsHeapSizeLimit: 4e9 }
      expect(process.resourceUsage()['maxRSS']).toBe(10_001)
      performanceWithMemory.memory = { usedJSHeapSize: 1, totalJSHeapSize: 2048, jsHeapSizeLimit: 4e9 }
      expect(process.resourceUsage()['maxRSS']).toBe(10_001)
    })
  })
})

describe('process.availableMemory and constrainedMemory', () => {
  const performanceWithMemory = performance as unknown as { memory?: unknown }
  afterEach(() => {
    delete performanceWithMemory.memory
    vi.unstubAllGlobals()
  })

  it('availableMemory is the heap the engine may still grow into, where it reports one', () => {
    const process = install()
    performanceWithMemory.memory = { usedJSHeapSize: 3_000_000, totalJSHeapSize: 5_000_000, jsHeapSizeLimit: 4_000_000_000 }
    expect(process.availableMemory()).toBe(3_997_000_000)
    performanceWithMemory.memory = { usedJSHeapSize: 5, totalJSHeapSize: 5, jsHeapSizeLimit: 1 }
    expect(process.availableMemory()).toBe(0)
  })

  it('availableMemory falls back to the device memory the browser reports, in bytes', () => {
    vi.stubGlobal('navigator', { deviceMemory: 4 })
    expect(install().availableMemory()).toBe(4 * 2 ** 30)
  })

  it('availableMemory with nothing to read is a large finite whole number, as Node\'s is a whole number', () => {
    vi.stubGlobal('navigator', {})
    const free = install().availableMemory()
    expect(Number.isSafeInteger(free)).toBe(true)
    expect(free).toBeGreaterThan(2 ** 40)
  })

  it('constrainedMemory is what Node answers with no limit, and both take no argument', () => {
    const process = install()
    const node = (globalThis.process as unknown as { constrainedMemory: () => number }).constrainedMemory()
    // A machine with a cgroup limit answers a smaller number: the limit-free value is 2 ** 64.
    if (node === 2 ** 64) expect(process.constrainedMemory()).toBe(node)
    expect(process.constrainedMemory()).toBe(2 ** 64)
    expect(process.availableMemory.length).toBe(0)
    expect(process.constrainedMemory.length).toBe(0)
  })
})
