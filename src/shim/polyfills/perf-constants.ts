// `perf_hooks.constants`: the numbers Node 24.11.1 reports for garbage-collection entries and for the process milestones its
// performance timeline is built from, written out as data (they name V8's collector kinds and Node's own entry types, so
// they are the same on every host). Built as Node builds them: a plain object whose names are read-only and permanent, the
// eleven garbage-collection ones enumerable and the rest not.

const ENUMERABLE = {
  NODE_PERFORMANCE_GC_MAJOR: 4,
  NODE_PERFORMANCE_GC_MINOR: 1,
  NODE_PERFORMANCE_GC_INCREMENTAL: 8,
  NODE_PERFORMANCE_GC_WEAKCB: 16,
  NODE_PERFORMANCE_GC_FLAGS_NO: 0,
  NODE_PERFORMANCE_GC_FLAGS_CONSTRUCT_RETAINED: 2,
  NODE_PERFORMANCE_GC_FLAGS_FORCED: 4,
  NODE_PERFORMANCE_GC_FLAGS_SYNCHRONOUS_PHANTOM_PROCESSING: 8,
  NODE_PERFORMANCE_GC_FLAGS_ALL_AVAILABLE_GARBAGE: 16,
  NODE_PERFORMANCE_GC_FLAGS_ALL_EXTERNAL_MEMORY: 32,
  NODE_PERFORMANCE_GC_FLAGS_SCHEDULE_IDLE: 64
} as const

const HIDDEN = {
  NODE_PERFORMANCE_ENTRY_TYPE_GC: 0,
  NODE_PERFORMANCE_ENTRY_TYPE_HTTP: 1,
  NODE_PERFORMANCE_ENTRY_TYPE_HTTP2: 2,
  NODE_PERFORMANCE_ENTRY_TYPE_NET: 3,
  NODE_PERFORMANCE_ENTRY_TYPE_DNS: 4,
  NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN_TIMESTAMP: 0,
  NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN: 1,
  NODE_PERFORMANCE_MILESTONE_ENVIRONMENT: 2,
  NODE_PERFORMANCE_MILESTONE_NODE_START: 3,
  NODE_PERFORMANCE_MILESTONE_V8_START: 4,
  NODE_PERFORMANCE_MILESTONE_LOOP_START: 5,
  NODE_PERFORMANCE_MILESTONE_LOOP_EXIT: 6,
  NODE_PERFORMANCE_MILESTONE_BOOTSTRAP_COMPLETE: 7
} as const

export type PerfConstants = Readonly<typeof ENUMERABLE & typeof HIDDEN>

function buildConstants (): PerfConstants {
  const table: Record<string, number> = {}
  for (const [name, value] of Object.entries(ENUMERABLE)) {
    // orivon:locked-global -- `table` is the table of numbers an app reads, never a page global; Node defines every name read-only and permanent
    Object.defineProperty(table, name, { value, writable: false, enumerable: true, configurable: false })
  }
  for (const [name, value] of Object.entries(HIDDEN)) {
    // orivon:locked-global -- `table` is the table of numbers an app reads, never a page global; Node defines every name read-only and permanent
    Object.defineProperty(table, name, { value, writable: false, enumerable: false, configurable: false })
  }
  return table as PerfConstants
}

export const constants: PerfConstants = buildConstants()
