// `vm.measureMemory`, against Node's own `vm`: the arguments are checked with Node's errors, thrown at the call and not
// as a rejection, and the answer has Node's shape. The numbers come from what the page offers, which a test stands in for
// by a `performance` that answers (or refuses) as Chromium's does.

import { execFileSync } from 'node:child_process'
import nodeVm from 'node:vm'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrivonShimError } from '../../errors.js'
import * as shimVm from '../vm.js'

type Vm = typeof nodeVm

const shim = shimVm as unknown as Vm

/** What a call threw at once, as a string; a call that returned reads `returned`, whatever the Promise later does. */
function thrown (vm: Vm, options?: unknown): string {
  try {
    ;(vm.measureMemory as (options?: unknown) => Promise<unknown>)(...(options === undefined ? [] : [options])).catch(() => undefined)
    return 'returned'
  } catch (error) {
    const failure = error as { constructor: { name: string }, code?: string, message: string }
    return `THROW ${failure.constructor.name} [${failure.code ?? ''}] ${failure.message}`
  }
}

/** The names of the keys of a result, level by level: its shape. */
function shapeOf (value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shapeOf)
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shapeOf(inner)]))
  return typeof value
}

beforeEach(() => {
  // Node tells of an experimental feature on its stderr: the call under test is not what a test run should print.
  vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('measureMemory arguments', () => {
  const bad: unknown[] = [
    1, null, 'x', true, [], () => 1, Symbol('s'), 1n, NaN,
    { mode: 'x' }, { mode: 1 }, { mode: null }, { mode: '' }, { mode: 'Summary' }, { mode: Symbol('q') }, { mode: {} }, { mode: [] },
    { mode: 'a'.repeat(40) }, { mode: 'it\'s' },
    { execution: 'x' }, { execution: 1 }, { execution: null }, { execution: {} },
    { mode: 'summary', execution: 'x' }, { mode: 'x', execution: 'x' }
  ]
  for (const options of bad) {
    it(`throws as Node does for ${inspect(options)}, at the call and not as a rejection`, () => {
      expect(thrown(shim, options)).toBe(thrown(nodeVm, options))
      expect(thrown(shim, options)).toMatch(/^THROW TypeError \[ERR_INVALID_ARG_(TYPE|VALUE)\]/)
    })
  }

  for (const options of [undefined, {}, { mode: undefined }, { mode: undefined, execution: undefined }, { mode: 'detailed', execution: 'eager' }, { context: {} }]) {
    it(`accepts ${inspect(options)} and returns a Promise`, () => {
      expect(thrown(shim, options)).toBe('returned')
      expect(thrown(nodeVm, options)).toBe('returned')
    })
  }

  it('checks options before it measures anything, so a bad one never reaches performance', () => {
    const measure = vi.fn(async () => ({ bytes: 1 }))
    vi.stubGlobal('performance', { measureUserAgentSpecificMemory: measure })
    expect(() => shim.measureMemory({ mode: 'x' } as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(measure).not.toHaveBeenCalled()
  })

  it('is a function of no declared parameter with Node\'s name', () => {
    expect([shim.measureMemory.length, shim.measureMemory.name]).toEqual([nodeVm.measureMemory.length, nodeVm.measureMemory.name])
  })
})

/**
 * Node's two answers from a fresh Node, a process with one context as a page is one realm: in this test process Node's
 * detailed `other` also lists whatever contexts earlier tests left (a Windows runner showed one), which says nothing of Node.
 */
function nodeAnswersInOneContext (): { summary: unknown, detailed: unknown } {
  const script = "const vm = require('vm'); Promise.all([vm.measureMemory(), vm.measureMemory({ mode: 'detailed', execution: 'eager' })]).then(([summary, detailed]) => { process.stdout.write(JSON.stringify({ summary, detailed })) })"
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) as { summary: unknown, detailed: unknown }
}

describe('measureMemory answers', () => {
  it('has the shape of Node\'s answer, for summary and for detailed', async () => {
    vi.stubGlobal('performance', { measureUserAgentSpecificMemory: async () => ({ bytes: 4096, breakdown: [] }) })
    const summary = await shim.measureMemory()
    const detailed = await shim.measureMemory({ mode: 'detailed', execution: 'eager' })
    const node = nodeAnswersInOneContext()
    expect(shapeOf(summary)).toEqual(shapeOf(node.summary))
    expect(shapeOf(detailed)).toEqual(shapeOf(node.detailed))
    // In the test process itself Node answers with the same keys.
    expect(Object.keys(await nodeVm.measureMemory({ mode: 'detailed', execution: 'eager' }))).toEqual(Object.keys(node.detailed as object))
    expect(Object.keys(detailed)).toEqual(['total', 'WebAssembly', 'current', 'other'])
    expect(Object.getPrototypeOf(summary)).toBe(Object.prototype)
  })

  it('reads a cross-origin isolated page\'s own measurement: the estimate is both ends of the range, and WebAssembly is not told apart', async () => {
    vi.stubGlobal('performance', { measureUserAgentSpecificMemory: async () => ({ bytes: 4096, breakdown: [] }), memory: { usedJSHeapSize: 1, totalJSHeapSize: 2 } })
    expect(await shim.measureMemory()).toEqual({ total: { jsMemoryEstimate: 4096, jsMemoryRange: [4096, 4096] }, WebAssembly: { code: 0, metadata: 0 } })
    expect(await shim.measureMemory({ mode: 'detailed' })).toEqual({
      total: { jsMemoryEstimate: 4096, jsMemoryRange: [4096, 4096] },
      WebAssembly: { code: 0, metadata: 0 },
      current: { jsMemoryEstimate: 4096, jsMemoryRange: [4096, 4096] },
      other: []
    })
  })

  it('falls back to Chromium\'s performance.memory when the page is not isolated: used is the estimate, total the upper end', async () => {
    const refused = Object.assign(new Error('Failed to execute \'measureUserAgentSpecificMemory\' on \'Performance\': Cross-origin isolation is required.'), { name: 'SecurityError' })
    vi.stubGlobal('performance', { measureUserAgentSpecificMemory: async () => { throw refused }, memory: { usedJSHeapSize: 500, totalJSHeapSize: 800, jsHeapSizeLimit: 9000 } })
    expect((await shim.measureMemory()).total).toEqual({ jsMemoryEstimate: 500, jsMemoryRange: [500, 800] })
    vi.stubGlobal('performance', { memory: { usedJSHeapSize: 500, totalJSHeapSize: 300 } })
    expect((await shim.measureMemory()).total).toEqual({ jsMemoryEstimate: 500, jsMemoryRange: [500, 500] })
    vi.stubGlobal('performance', { memory: { usedJSHeapSize: 500 } })
    expect((await shim.measureMemory()).total).toEqual({ jsMemoryEstimate: 500, jsMemoryRange: [500, 500] })
  })

  it('does not hand out one list of numbers twice in a detailed answer', async () => {
    vi.stubGlobal('performance', { memory: { usedJSHeapSize: 5, totalJSHeapSize: 9 } })
    const answer = await shim.measureMemory({ mode: 'detailed' }) as unknown as { total: { jsMemoryRange: number[] }, current: { jsMemoryRange: number[] } }
    expect(answer.current.jsMemoryRange).not.toBe(answer.total.jsMemoryRange)
  })

  it('rejects, naming vm.measureMemory, on a page with neither source, and with a measurement that is no count', async () => {
    for (const performanceObject of [{}, undefined, { memory: {} }, { memory: { usedJSHeapSize: -1 } }, { memory: { usedJSHeapSize: Infinity } }, { measureUserAgentSpecificMemory: async () => ({ bytes: 'many' }) }]) {
      vi.stubGlobal('performance', performanceObject)
      const failure = await shim.measureMemory().then(() => undefined, (error: unknown) => error)
      expect(failure).toBeInstanceOf(OrivonShimError)
      expect(failure).toMatchObject({ name: 'OrivonShimError', api: 'vm.measureMemory', reason: 'not-applicable' })
    }
  })

  it('is reached through the default export, and rejects there the same way', async () => {
    vi.stubGlobal('performance', {})
    await expect(shimVm.default.measureMemory()).rejects.toMatchObject({ api: 'vm.measureMemory' })
  })
})

describe('measureMemory warns as Node does', () => {
  it('tells of the experimental feature once, before it checks anything', async () => {
    vi.resetModules()
    const vm = await import('../vm.js')
    expect(() => vm.measureMemory(1 as never)).toThrow(TypeError)
    expect(() => vm.measureMemory({ mode: 'x' } as never)).toThrow(TypeError)
    vi.stubGlobal('performance', { memory: { usedJSHeapSize: 1 } })
    await vm.measureMemory()
    expect(process.emitWarning).toHaveBeenCalledTimes(1)
    expect(process.emitWarning).toHaveBeenCalledWith('vm.measureMemory is an experimental feature and might change at any time', 'ExperimentalWarning')
  })

  it('stays quiet on a page that has no process.emitWarning', async () => {
    vi.resetModules()
    const emit = process.emitWarning
    ;(process as { emitWarning?: unknown }).emitWarning = undefined
    try {
      const vm = await import('../vm.js')
      vi.stubGlobal('performance', { memory: { usedJSHeapSize: 1 } })
      await expect(vm.measureMemory()).resolves.toBeDefined()
    } finally {
      process.emitWarning = emit
    }
  })
})
