// The `v8` module around the serializer: its surface as Node lists it, the statistics and flag functions, `GCProfiler`,
// `startupSnapshot`, and the four members that refuse by name. Expected values were read from Node 24.

import nodeV8 from 'node:v8'
import { describe, expect, it, vi } from 'vitest'
import { loadBuiltin } from '../../polyfills/cjs-builtins.js'
import * as named from '../v8.js'
import v8 from '../v8.js'

const SURFACE: ReadonlyArray<readonly [string, number]> = [
  ['cachedDataVersionTag', 0], ['getHeapSnapshot', 1], ['getHeapStatistics', 0], ['getHeapSpaceStatistics', 0], ['getHeapCodeStatistics', 0], ['getCppHeapStatistics', 0],
  ['setFlagsFromString', 1], ['Serializer', 0], ['Deserializer', 1], ['DefaultSerializer', 0], ['DefaultDeserializer', 0], ['deserialize', 1], ['takeCoverage', 0],
  ['stopCoverage', 0], ['serialize', 1], ['writeHeapSnapshot', 2], ['promiseHooks', -1], ['queryObjects', 1], ['startupSnapshot', -1],
  ['setHeapSnapshotNearHeapLimit', 1], ['GCProfiler', 0], ['isStringOneByteRepresentation', 1]
]

function thrown (run: () => unknown): { code?: string, name: string, message: string } {
  try { run() } catch (error) { return error as Error }
  throw new Error('did not throw')
}

const LIVE = typeof nodeV8.getCppHeapStatistics === 'function'

describe('the v8 module surface', () => {
  it('lists the members Node lists, in its order, as named exports and as the default export', () => {
    expect(Object.keys(v8)).toEqual(SURFACE.map(([name]) => name))
    for (const [name] of SURFACE) expect((named as Record<string, unknown>)[name], name).toBe((v8 as unknown as Record<string, unknown>)[name])
  })

  it('gives each function the length and name Node gives it', () => {
    for (const [name, length] of SURFACE) {
      const member = (v8 as unknown as Record<string, unknown>)[name]
      if (length < 0) { expect(typeof member, name).toBe(name === 'promiseHooks' ? 'function' : 'object'); continue }
      expect(member, name).toBeTypeOf('function')
      expect((member as { length: number }).length, name).toBe(length)
      expect((member as { name: string }).name, name).toBe(name)
    }
  })

  it('is what require returns', () => {
    expect(loadBuiltin('v8')).toBe(v8)
    expect(loadBuiltin('node:v8')).toBe(v8)
  })

  it('declares only at evaluation: no timer, listener or global is touched until a function is called', async () => {
    vi.resetModules()
    const timers = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval'), vi.spyOn(globalThis, 'setImmediate'), vi.spyOn(globalThis, 'queueMicrotask')]
    const listeners = [vi.spyOn(process, 'on'), vi.spyOn(process, 'once'), vi.spyOn(EventTarget.prototype, 'addEventListener')]
    const globalsBefore = Object.getOwnPropertyNames(globalThis)
    await import('../v8.js')
    await import('../../polyfills/trace-events.js')
    expect(Object.getOwnPropertyNames(globalThis)).toEqual(globalsBefore)
    for (const spy of [...timers, ...listeners]) expect(spy).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

describe('the statistics functions', () => {
  const HEAP_KEYS = [
    'total_heap_size', 'total_heap_size_executable', 'total_physical_size', 'total_available_size', 'used_heap_size', 'heap_size_limit', 'malloced_memory',
    'peak_malloced_memory', 'does_zap_garbage', 'number_of_native_contexts', 'number_of_detached_contexts', 'total_global_handles_size', 'used_global_handles_size', 'external_memory'
  ]

  it('getHeapStatistics has every key of Node as a whole number, and a limit that holds the used heap', () => {
    const statistics = v8.getHeapStatistics()
    expect(Object.keys(statistics)).toEqual(HEAP_KEYS)
    for (const value of Object.values(statistics)) expect(Number.isInteger(value)).toBe(true)
    expect(statistics.heap_size_limit).toBeGreaterThanOrEqual(statistics.used_heap_size)
    expect(statistics.total_available_size).toBe(statistics.heap_size_limit - statistics.used_heap_size)
    expect(v8.getHeapStatistics()).not.toBe(statistics)
  })

  it('getHeapSpaceStatistics lists the spaces of Node 24, each with the four sizes', () => {
    const spaces = v8.getHeapSpaceStatistics()
    expect(spaces.map((space) => space.space_name)).toEqual([
      'read_only_space', 'new_space', 'old_space', 'code_space', 'shared_space', 'trusted_space', 'shared_trusted_space', 'new_large_object_space',
      'large_object_space', 'code_large_object_space', 'shared_large_object_space', 'shared_trusted_large_object_space', 'trusted_large_object_space'
    ])
    for (const space of spaces) {
      expect(Object.keys(space)).toEqual(['space_name', 'space_size', 'space_used_size', 'space_available_size', 'physical_space_size'])
      for (const value of Object.values(space).slice(1)) expect(Number.isInteger(value)).toBe(true)
    }
  })

  it('getHeapCodeStatistics has the four keys of Node', () => {
    expect(Object.keys(v8.getHeapCodeStatistics())).toEqual(['code_and_metadata_size', 'bytecode_and_metadata_size', 'external_script_source_size', 'cpu_profiler_metadata_size'])
  })

  it.skipIf(!LIVE)('getCppHeapStatistics has the keys of Node\'s, brief and detailed, with every size 0', () => {
    for (const type of ['brief', 'detailed', undefined] as const) {
      const ours = v8.getCppHeapStatistics(type) as Record<string, any>
      const theirs = nodeV8.getCppHeapStatistics(type) as unknown as Record<string, any>
      expect(Object.keys(ours), String(type)).toEqual(Object.keys(theirs))
      expect(Object.getPrototypeOf(ours)).toBeNull()
      expect(ours.detail_level).toBe(theirs.detail_level)
      expect(ours.space_statistics.map((space: Record<string, any>) => space.name)).toEqual(theirs.space_statistics.map((space: Record<string, any>) => space.name))
      ours.space_statistics.forEach((space: Record<string, any>, index: number) => {
        const other = theirs.space_statistics[index] as Record<string, any>
        expect(Object.keys(space)).toEqual(Object.keys(other))
        expect(Object.keys(space.free_list_stats)).toEqual(Object.keys(other.free_list_stats))
        expect(space.free_list_stats.bucket_size).toEqual(other.free_list_stats.bucket_size)
        expect(space.committed_size_bytes + space.resident_size_bytes + space.used_size_bytes).toBe(0)
      })
    }
  })

  it('getCppHeapStatistics refuses a level it does not know as Node does', () => {
    for (const [value, shown] of [['x', "'x'"], [null, 'null'], [1, '1']] as const) {
      const error = thrown(() => v8.getCppHeapStatistics(value as never))
      expect(error).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_VALUE', message: `The argument 'type' must be one of: 'brief', 'detailed'. Received ${shown}` })
    }
  })

  it('cachedDataVersionTag is the same unsigned 32-bit whole number each time', () => {
    const tag = v8.cachedDataVersionTag()
    expect(Number.isInteger(tag) && tag >= 0 && tag <= 0xffffffff).toBe(true)
    expect(v8.cachedDataVersionTag()).toBe(tag)
  })
})

describe('the functions that steer the engine', () => {
  it('setFlagsFromString validates its argument and sets nothing', () => {
    expect(v8.setFlagsFromString('--no-such-flag')).toBeUndefined()
    expect(v8.setFlagsFromString('')).toBeUndefined()
    for (const [value, received] of [[5, 'type number (5)'], [undefined, 'undefined'], [null, 'null'], [{}, 'an instance of Object']] as const) {
      expect(thrown(() => v8.setFlagsFromString(value as never))).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: `The "flags" argument must be of type string. Received ${received}` })
    }
  })

  it('setHeapSnapshotNearHeapLimit takes a whole number from 1 to 4294967295, as Node does', () => {
    expect(v8.setHeapSnapshotNearHeapLimit(1)).toBeUndefined()
    expect(v8.setHeapSnapshotNearHeapLimit(2 ** 32 - 1)).toBeUndefined()
    expect(thrown(() => v8.setHeapSnapshotNearHeapLimit('1' as never))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "limit" argument must be of type number. Received type string (\'1\')' })
    expect(thrown(() => v8.setHeapSnapshotNearHeapLimit(undefined as never))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "limit" argument must be of type number. Received undefined' })
    for (const [value, requirement] of [[0, '>= 1 && <= 4294967295'], [-1, '>= 1 && <= 4294967295'], [1.5, 'an integer'], [NaN, 'an integer'], [2 ** 32, '>= 1 && <= 4294967295']] as const) {
      expect(thrown(() => v8.setHeapSnapshotNearHeapLimit(value))).toMatchObject({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: `The value of "limit" is out of range. It must be ${requirement}. Received ${value}` })
    }
  })

  it('isStringOneByteRepresentation says whether every character fits one byte, and validates its argument', () => {
    expect([v8.isStringOneByteRepresentation('a'), v8.isStringOneByteRepresentation('\xff'), v8.isStringOneByteRepresentation(''), v8.isStringOneByteRepresentation('Ā')]).toEqual([true, true, true, false])
    expect(thrown(() => v8.isStringOneByteRepresentation(5 as never))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "content" argument must be of type string. Received type number (5)' })
    expect(thrown(() => v8.isStringOneByteRepresentation(new String('a') as never))).toMatchObject({ message: 'The "content" argument must be of type string. Received an instance of String' })
  })

  it('takeCoverage and stopCoverage do nothing', () => {
    expect([v8.takeCoverage(), v8.stopCoverage()]).toEqual([undefined, undefined])
  })
})

describe('GCProfiler', () => {
  it('answers a frame with no collections, once, between start and stop', () => {
    const profiler = new v8.GCProfiler()
    expect(profiler.stop()).toBeUndefined()
    expect(profiler.start()).toBeUndefined()
    profiler.start()
    const profile = profiler.stop()!
    expect(Object.keys(profile)).toEqual(['version', 'startTime', 'statistics', 'endTime'])
    expect(profile).toMatchObject({ version: 1, statistics: [] })
    expect(profile.endTime).toBeGreaterThanOrEqual(profile.startTime)
    expect(profiler.stop()).toBeUndefined()
  })

  it('is a class, with its own start and stop', () => {
    expect(Object.getOwnPropertyNames(v8.GCProfiler.prototype)).toEqual(['constructor', 'start', 'stop'])
    expect(() => (v8.GCProfiler as unknown as () => void)()).toThrow(TypeError)
    expect(Object.getOwnPropertyNames(new v8.GCProfiler())).toEqual([])
  })
})

describe('startupSnapshot', () => {
  it('lists its four functions as Node does, with their lengths', () => {
    expect(Object.keys(v8.startupSnapshot)).toEqual(['addDeserializeCallback', 'addSerializeCallback', 'setDeserializeMainFunction', 'isBuildingSnapshot'])
    expect(Object.values(v8.startupSnapshot).map((member) => member.length)).toEqual([2, 2, 2, 0])
    expect(Object.getPrototypeOf(v8.startupSnapshot)).toBe(Object.prototype)
  })

  it('is never building a snapshot, and refuses the registration calls as Node does outside one', () => {
    expect(v8.startupSnapshot.isBuildingSnapshot()).toBe(0)
    for (const call of [() => v8.startupSnapshot.addSerializeCallback(() => {}), () => v8.startupSnapshot.addDeserializeCallback(5 as never), () => v8.startupSnapshot.setDeserializeMainFunction(() => {})]) {
      expect(thrown(call)).toMatchObject({ name: 'Error', code: 'ERR_NOT_BUILDING_SNAPSHOT', message: 'Operation cannot be invoked when not building startup snapshot' })
    }
  })
})

describe('what refuses by name', () => {
  it.each([
    ['getHeapSnapshot', () => v8.getHeapSnapshot()],
    ['writeHeapSnapshot', () => v8.writeHeapSnapshot('x.heapsnapshot')],
    ['queryObjects', () => v8.queryObjects(Object)],
    ['promiseHooks', () => (v8.promiseHooks as unknown as () => void)()],
    ['promiseHooks.createHook', () => v8.promiseHooks.createHook()],
    ['promiseHooks.onInit', () => v8.promiseHooks.onInit(() => {})],
    ['promiseHooks.onBefore', () => v8.promiseHooks.onBefore(() => {})],
    ['promiseHooks.onAfter', () => v8.promiseHooks.onAfter(() => {})],
    ['promiseHooks.onSettled', () => v8.promiseHooks.onSettled(() => {})]
  ])('v8.%s says which engine surface a page cannot reach', (name, call) => {
    expect(thrown(call)).toMatchObject({ name: 'OrivonShimError', api: `v8.${name}`, reason: 'not-applicable' })
    expect(thrown(call).message).toContain(`v8.${name}`)
  })

  it('lists the promise hooks Node lists', () => {
    expect(Object.keys(v8.promiseHooks)).toEqual(['createHook', 'onInit', 'onBefore', 'onAfter', 'onSettled'])
  })
})
