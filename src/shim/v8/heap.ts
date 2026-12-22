// The `v8` functions that report on or steer the engine. A page cannot read the engine's heap spaces, set its flags or
// profile its collector, so each answers with the shape Node's caller reads: every key present, integer values, taken
// from `performance.memory` where the platform has it (Chromium) and fixed otherwise. None of them touches a timer,
// a listener or a global until it is called.

import { asksForGc, exposeGc } from '../expose-gc.js'
import { codedError } from '../node-errors.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { inspect } from '../polyfills/util.js'

interface PlatformMemory {
  readonly usedJSHeapSize: number
  readonly totalJSHeapSize: number
  readonly jsHeapSizeLimit: number
}

/** What the page reports of its heap, whole numbers; the limit is a fixed 2 GiB when the platform reports nothing, so a ratio of used to limit stays finite. */
function platformHeap (): { used: number, total: number, limit: number } {
  const memory = (globalThis.performance as { memory?: Partial<PlatformMemory> } | undefined)?.memory
  const whole = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback
  const used = whole(memory?.usedJSHeapSize, 0)
  const total = Math.max(used, whole(memory?.totalJSHeapSize, used))
  const limit = Math.max(total, whole(memory?.jsHeapSizeLimit, 2 ** 31))
  return { used, total, limit }
}

export interface HeapStatistics {
  total_heap_size: number
  total_heap_size_executable: number
  total_physical_size: number
  total_available_size: number
  used_heap_size: number
  heap_size_limit: number
  malloced_memory: number
  peak_malloced_memory: number
  does_zap_garbage: number
  number_of_native_contexts: number
  number_of_detached_contexts: number
  total_global_handles_size: number
  used_global_handles_size: number
  external_memory: number
}

export function getHeapStatistics (): HeapStatistics {
  const { used, total, limit } = platformHeap()
  return {
    total_heap_size: total,
    total_heap_size_executable: 0,
    total_physical_size: total,
    total_available_size: limit - used,
    used_heap_size: used,
    heap_size_limit: limit,
    malloced_memory: 0,
    peak_malloced_memory: 0,
    does_zap_garbage: 0,
    number_of_native_contexts: 1,
    number_of_detached_contexts: 0,
    total_global_handles_size: 0,
    used_global_handles_size: 0,
    external_memory: 0
  }
}

/** The heap spaces of the Node release this was measured against, in its order. */
const HEAP_SPACES = [
  'read_only_space', 'new_space', 'old_space', 'code_space', 'shared_space', 'trusted_space', 'shared_trusted_space',
  'new_large_object_space', 'large_object_space', 'code_large_object_space', 'shared_large_object_space',
  'shared_trusted_large_object_space', 'trusted_large_object_space'
] as const

export interface HeapSpaceStatistics {
  space_name: string
  space_size: number
  space_used_size: number
  space_available_size: number
  physical_space_size: number
}

/** Every space, with what the page reports of its whole heap in `old_space` and zeros elsewhere. */
export function getHeapSpaceStatistics (): HeapSpaceStatistics[] {
  const { used, total, limit } = platformHeap()
  return HEAP_SPACES.map((name) => name === 'old_space'
    ? { space_name: name, space_size: total, space_used_size: used, space_available_size: limit - used, physical_space_size: total }
    : { space_name: name, space_size: 0, space_used_size: 0, space_available_size: 0, physical_space_size: 0 })
}

export interface HeapCodeStatistics {
  code_and_metadata_size: number
  bytecode_and_metadata_size: number
  external_script_source_size: number
  cpu_profiler_metadata_size: number
}

export function getHeapCodeStatistics (): HeapCodeStatistics {
  return { code_and_metadata_size: 0, bytecode_and_metadata_size: 0, external_script_source_size: 0, cpu_profiler_metadata_size: 0 }
}

type NullProto = Record<string, unknown>

function plain (fields: NullProto): NullProto {
  return Object.assign(Object.create(null) as NullProto, fields)
}

const FREE_LIST_BUCKETS = Array.from({ length: 17 }, (_, index) => 2 ** index)

function cppSpace (name: string, withBuckets: boolean): NullProto {
  return plain({
    name,
    committed_size_bytes: 0,
    resident_size_bytes: 0,
    used_size_bytes: 0,
    page_stats: [],
    free_list_stats: plain(withBuckets
      ? { bucket_size: [...FREE_LIST_BUCKETS], free_count: FREE_LIST_BUCKETS.map(() => 0), free_size: FREE_LIST_BUCKETS.map(() => 0) }
      : { bucket_size: [], free_count: [], free_size: [] })
  })
}

/** The C++ heap (Oilpan) of a page is not exposed: sizes are 0 and the detailed form lists Node's five spaces empty. */
export function getCppHeapStatistics (type: unknown = 'detailed'): NullProto {
  if (type !== 'brief' && type !== 'detailed') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'type' must be one of: 'brief', 'detailed'. Received ${inspect(type)}`)
  }
  return plain({
    committed_size_bytes: 0,
    resident_size_bytes: 0,
    used_size_bytes: 0,
    space_statistics: type === 'brief'
      ? []
      : [cppSpace('NormalPageSpace0', true), cppSpace('NormalPageSpace1', true), cppSpace('NormalPageSpace2', true), cppSpace('NormalPageSpace3', true), cppSpace('LargePageSpace', false)],
    type_names: [],
    detail_level: type
  })
}

/** A 32-bit hash of the engine's identity (its user agent), so a cache keyed on it is dropped when the browser changes. */
export function cachedDataVersionTag (): number {
  const identity = (globalThis.navigator as { userAgent?: string } | undefined)?.userAgent ?? ''
  let hash = 0x811c9dc5
  for (let index = 0; index < identity.length; index++) hash = Math.imul(hash ^ identity.charCodeAt(index), 0x01000193)
  return hash >>> 0
}

/** Node validates the string and hands it to V8. A page has no engine flags to set: only `--expose-gc` acts, by giving the realm a `gc()`. */
export function setFlagsFromString (flags: unknown): void {
  if (typeof flags !== 'string') throw invalidArgType('flags', 'of type string', flags)
  if (asksForGc(flags.split(' '))) exposeGc(globalThis)
}

/** Validated as Node validates it (an integer from 1 to 4294967295); no heap snapshot is ever written. */
export function setHeapSnapshotNearHeapLimit (limit: unknown): void {
  if (typeof limit !== 'number') throw invalidArgType('limit', 'of type number', limit)
  if (!Number.isInteger(limit)) throw outOfRangeError('limit', 'an integer', limit)
  if (limit < 1 || limit > 0xffffffff) throw outOfRangeError('limit', '>= 1 && <= 4294967295', limit)
}

/** Whether the characters all fit one byte: what V8 reports for a string it stored as one-byte; V8 may also store such a string two-byte. */
export function isStringOneByteRepresentation (content: unknown): boolean {
  if (typeof content !== 'string') throw invalidArgType('content', 'of type string', content)
  return /^[\0-\xff]*$/.test(content)
}

export interface GCProfile {
  version: number
  startTime: number
  statistics: unknown[]
  endTime: number
}

/** Records no collections: a page does not report them, so `stop()` answers the profile's frame with an empty `statistics`. */
export class GCProfiler {
  #startTime: number | undefined

  start (): void {
    if (this.#startTime === undefined) this.#startTime = Date.now()
  }

  stop (): GCProfile | undefined {
    if (this.#startTime === undefined) return undefined
    const startTime = this.#startTime
    this.#startTime = undefined
    return { version: 1, startTime, statistics: [], endTime: Date.now() }
  }
}
