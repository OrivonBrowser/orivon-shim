// `resourceLimits` of a worker_threads Worker, as Node reports them. None is enforced: a Web Worker has no heap or stack
// limit of its own to set, so a thread over its limit is never stopped and `ERR_WORKER_OUT_OF_MEMORY` never comes.

export interface ResourceLimits {
  maxYoungGenerationSizeMb: number
  maxOldGenerationSizeMb: number
  codeRangeSizeMb: number
  stackSizeMb: number
}

/**
 * What Node 24.11.1 reports for a limit nobody set, once the thread is running. Recorded on a 64-bit Linux machine with
 * 23 GB of memory: Node derives the old generation's size from the machine's memory, so another machine reports its
 * own figure, which a page cannot read.
 */
export const DEFAULT_RESOURCE_LIMITS: Readonly<ResourceLimits> = {
  maxYoungGenerationSizeMb: 192,
  maxOldGenerationSizeMb: 4096,
  codeRangeSizeMb: 0,
  stackSizeMb: 4
}

/** The limits as given: a number is taken whatever its value (the old generation never below 2), anything else is left unset (-1). */
export function givenResourceLimits (given: unknown): ResourceLimits {
  const read = (key: keyof ResourceLimits): number | undefined => {
    const value = typeof given === 'object' && given !== null ? (given as Record<string, unknown>)[key] : undefined
    return typeof value === 'number' ? value : undefined
  }
  const old = read('maxOldGenerationSizeMb')
  return {
    maxYoungGenerationSizeMb: read('maxYoungGenerationSizeMb') ?? -1,
    maxOldGenerationSizeMb: old === undefined ? -1 : Math.max(old, 2),
    codeRangeSizeMb: read('codeRangeSizeMb') ?? -1,
    stackSizeMb: read('stackSizeMb') ?? -1
  }
}

/** `worker.resourceLimits` before the thread is up: Node holds only what was given (the stack at its default) until then. */
export function startingResourceLimits (given: unknown): ResourceLimits {
  const limits = givenResourceLimits(given)
  return typeof given === 'object' && given !== null
    ? { ...limits, stackSizeMb: limits.stackSizeMb === -1 ? DEFAULT_RESOURCE_LIMITS.stackSizeMb : limits.stackSizeMb }
    : { ...DEFAULT_RESOURCE_LIMITS }
}

/** What the thread reports once it runs, in it and from `worker.resourceLimits`: the given limits over the defaults. */
export function settledResourceLimits (given: unknown): ResourceLimits {
  const limits = givenResourceLimits(given)
  const pick = (key: keyof ResourceLimits): number => limits[key] === -1 ? DEFAULT_RESOURCE_LIMITS[key] : limits[key]
  return {
    maxYoungGenerationSizeMb: pick('maxYoungGenerationSizeMb'),
    maxOldGenerationSizeMb: pick('maxOldGenerationSizeMb'),
    codeRangeSizeMb: pick('codeRangeSizeMb'),
    stackSizeMb: pick('stackSizeMb')
  }
}
