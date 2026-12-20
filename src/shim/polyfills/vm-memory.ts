// `vm.measureMemory`: a Promise of Node's answer, `{ total: { jsMemoryEstimate, jsMemoryRange }, WebAssembly: { code,
// metadata } }` (and, for `mode: 'detailed'`, `current` and `other` too), with the arguments checked as Node checks them.
//
// The numbers are the page's, never a context's: a `vm` context here is a scope in the page's own realm (vm-context.ts),
// so there is one JavaScript heap to measure and `other`, the list of the other contexts, is empty. They come from
// `performance.measureUserAgentSpecificMemory()` where the page is cross-origin isolated (the one answer the platform
// gives for the whole agent cluster, with no range: the estimate is both bounds), else from Chromium's
// `performance.memory` (`usedJSHeapSize` is the estimate, `totalJSHeapSize` the upper bound). Neither separates
// WebAssembly memory, so `WebAssembly` is zero in both fields. A page with neither rejects with a refusal naming
// `vm.measureMemory`.

import { refuseShim } from '../errors.js'
import { invalidArgValue, validateObject } from '../net/validators.js'

interface MemoryEstimate {
  jsMemoryEstimate: number
  jsMemoryRange: [number, number]
}

export interface MemoryMeasurement {
  total: MemoryEstimate
  WebAssembly: { code: number, metadata: number }
  current?: MemoryEstimate
  other?: MemoryEstimate[]
}

interface PerformanceWithMemory {
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>
  memory?: { usedJSHeapSize?: number, totalJSHeapSize?: number }
}

const modes = ['summary', 'detailed'] as const
const executions = ['default', 'eager'] as const

/** Node's `validateOneOf`: the value must be one of the listed strings, or the argument is refused naming them. */
function validateOneOf (value: unknown, name: string, allowed: readonly string[]): void {
  if (!allowed.includes(value as string)) throw invalidArgValue(name, value, `must be one of: ${allowed.map((entry) => `'${entry}'`).join(', ')}`)
}

const warned = new Set<string>()

/** Node tells of an experimental feature once per process, through `process.emitWarning`. */
function emitExperimentalWarning (feature: string): void {
  if (warned.has(feature)) return
  warned.add(feature)
  const host = (globalThis as { process?: { emitWarning?: (message: string, type?: string) => void } }).process
  if (typeof host?.emitWarning === 'function') host.emitWarning(`${feature} is an experimental feature and might change at any time`, 'ExperimentalWarning')
}

function estimateOf (low: number, high: number): MemoryEstimate {
  return { jsMemoryEstimate: low, jsMemoryRange: [low, Math.max(low, high)] }
}

function isCount (value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** The page's JavaScript memory from the platform's own measurement, or `undefined` where it has none to give. */
async function measuredMemory (): Promise<MemoryEstimate | undefined> {
  const performanceObject = (globalThis as { performance?: PerformanceWithMemory }).performance
  if (typeof performanceObject?.measureUserAgentSpecificMemory === 'function') {
    try {
      // A page that is not cross-origin isolated has this member and gets a SecurityError from it: the other source answers.
      const { bytes } = await performanceObject.measureUserAgentSpecificMemory()
      if (isCount(bytes)) return estimateOf(bytes, bytes)
    } catch {
      // Falls through to `performance.memory`.
    }
  }
  const memory = performanceObject?.memory
  if (isCount(memory?.usedJSHeapSize)) return estimateOf(memory.usedJSHeapSize, isCount(memory.totalJSHeapSize) ? memory.totalJSHeapSize : memory.usedJSHeapSize)
  return undefined
}

/**
 * `vm.measureMemory(options)`: how much memory the page's JavaScript holds. A bad `options`, `mode` or `execution` throws
 * before anything is measured, as Node's does; `execution` is accepted and changes nothing, as a page cannot start a collection.
 */
export function measureMemory (options: unknown = {}): Promise<MemoryMeasurement> {
  emitExperimentalWarning('vm.measureMemory')
  validateObject(options, 'options')
  const { mode = 'summary', execution = 'default' } = options
  validateOneOf(mode, 'options.mode', modes)
  validateOneOf(execution, 'options.execution', executions)
  return measuredMemory().then((total) => {
    if (total === undefined) {
      throw refuseShim('vm.measureMemory', 'not-applicable',
        'vm.measureMemory needs performance.measureUserAgentSpecificMemory() on a cross-origin isolated page, or performance.memory in Chromium; this page has neither')
    }
    const answer: MemoryMeasurement = { total, WebAssembly: { code: 0, metadata: 0 } }
    if (mode === 'detailed') {
      answer.current = { jsMemoryEstimate: total.jsMemoryEstimate, jsMemoryRange: [...total.jsMemoryRange] }
      answer.other = []
    }
    return answer
  })
}
