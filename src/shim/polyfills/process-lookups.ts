// What `process.getBuiltinModule`, `process.binding` and `process.loadEnvFile` read from the module system. `globals.ts`
// installs `process` alone and may import nothing, so each of the three finds its data at call time in a slot set on
// the realm's global under `Symbol.for('orivon.process.<name>')`. cjs-builtins.ts, which holds the registry a run-time
// `require` answers from, sets them as it loads: a page whose bundle never loads it has none, and the three answer
// as their row notes say.

import { parseEnv } from './dotenv.js'

// `require('module').builtinModules` of Node 24.11.1, without its four `node:`-only entries (below). The registry also
// holds modules that are not Node's (`electron`), which no id of this list reaches.
const NODE_BUILTIN_IDS: ReadonlySet<string> = new Set([
  '_http_agent', '_http_client', '_http_common', '_http_incoming', '_http_outgoing', '_http_server', '_stream_duplex',
  '_stream_passthrough', '_stream_readable', '_stream_transform', '_stream_wrap', '_stream_writable', '_tls_common',
  '_tls_wrap', 'assert', 'assert/strict', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants',
  'crypto', 'dgram', 'diagnostics_channel', 'dns', 'dns/promises', 'domain', 'events', 'fs', 'fs/promises', 'http',
  'http2', 'https', 'inspector', 'inspector/promises', 'module', 'net', 'os', 'path', 'path/posix', 'path/win32',
  'perf_hooks', 'process', 'punycode', 'querystring', 'readline', 'readline/promises', 'repl', 'stream',
  'stream/consumers', 'stream/promises', 'stream/web', 'string_decoder', 'sys', 'timers', 'timers/promises', 'tls',
  'trace_events', 'tty', 'url', 'util', 'util/types', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib'
])

/** Node's built-ins that exist only under the `node:` prefix: `getBuiltinModule('test')` is `undefined`, `('node:test')` is the module. */
const PREFIX_ONLY_IDS: ReadonlySet<string> = new Set(['sea', 'sqlite', 'test', 'test/reporters'])

const nullProto = <T extends object>(table: T): T => Object.assign(Object.create(null) as T, table)

// `process.binding('constants').trace` and `.internal`, which no module of Node exposes, read from Node 24.11.1.
const TRACE_CONSTANTS = nullProto({
  TRACE_EVENT_PHASE_BEGIN: 66,
  TRACE_EVENT_PHASE_END: 69,
  TRACE_EVENT_PHASE_COMPLETE: 88,
  TRACE_EVENT_PHASE_INSTANT: 73,
  TRACE_EVENT_PHASE_ASYNC_BEGIN: 83,
  TRACE_EVENT_PHASE_ASYNC_STEP_INTO: 84,
  TRACE_EVENT_PHASE_ASYNC_STEP_PAST: 112,
  TRACE_EVENT_PHASE_ASYNC_END: 70,
  TRACE_EVENT_PHASE_NESTABLE_ASYNC_BEGIN: 98,
  TRACE_EVENT_PHASE_NESTABLE_ASYNC_END: 101,
  TRACE_EVENT_PHASE_NESTABLE_ASYNC_INSTANT: 110,
  TRACE_EVENT_PHASE_FLOW_BEGIN: 115,
  TRACE_EVENT_PHASE_FLOW_STEP: 116,
  TRACE_EVENT_PHASE_FLOW_END: 102,
  TRACE_EVENT_PHASE_METADATA: 77,
  TRACE_EVENT_PHASE_COUNTER: 67,
  TRACE_EVENT_PHASE_SAMPLE: 80,
  TRACE_EVENT_PHASE_CREATE_OBJECT: 78,
  TRACE_EVENT_PHASE_SNAPSHOT_OBJECT: 79,
  TRACE_EVENT_PHASE_DELETE_OBJECT: 68,
  TRACE_EVENT_PHASE_MEMORY_DUMP: 118,
  TRACE_EVENT_PHASE_MARK: 82,
  TRACE_EVENT_PHASE_CLOCK_SYNC: 99,
  TRACE_EVENT_PHASE_ENTER_CONTEXT: 40,
  TRACE_EVENT_PHASE_LEAVE_CONTEXT: 41,
  TRACE_EVENT_PHASE_LINK_IDS: 61
})
const INTERNAL_CONSTANTS = nullProto({ EXTENSIONLESS_FORMAT_JAVASCRIPT: 0, EXTENSIONLESS_FORMAT_WASM: 1 })

/** The 16 predicates Node's `util` binding exposes through `process.binding('util')`: the names `util.types` has. */
const UTIL_BINDING_NAMES = [
  'isArrayBuffer', 'isAsyncFunction', 'isDataView', 'isDate', 'isExternal', 'isMap', 'isMapIterator', 'isNativeError',
  'isPromise', 'isRegExp', 'isSet', 'isSetIterator', 'isAnyArrayBuffer', 'isArrayBufferView', 'isTypedArray', 'isUint8Array'
] as const

interface OsModule {
  constants: unknown
  hostname: () => string
  loadavg: () => number[]
  uptime: () => number
  totalmem: () => number
  homedir: () => string
  availableParallelism: () => number
  type: () => string
  version: () => string
  release: () => string
  machine: () => string
}

/** Node's `process.binding(name)` for the names a page can answer, from the registry's modules; `undefined` for any other. */
function bindingOf (name: string, registry: ReadonlyMap<string, unknown>): unknown {
  if (name === 'constants') {
    const constantsOf = (id: string): unknown => (registry.get(id) as { constants?: unknown } | undefined)?.constants
    return { os: constantsOf('os'), fs: constantsOf('fs'), crypto: constantsOf('crypto'), zlib: constantsOf('zlib'), trace: TRACE_CONSTANTS, internal: INTERNAL_CONSTANTS }
  }
  if (name === 'util') {
    const types = registry.get('util/types') as Record<string, unknown> | undefined
    if (types === undefined) return undefined
    return Object.fromEntries(UTIL_BINDING_NAMES.map((member) => [member, types[member]]))
  }
  if (name === 'os') {
    const os = registry.get('os') as OsModule | undefined
    if (os === undefined) return undefined
    return {
      getHostname: () => os.hostname(),
      getLoadAvg: (into: ArrayLike<number> & { [index: number]: number }) => { os.loadavg().forEach((value, at) => { into[at] = value }) },
      getUptime: () => os.uptime(),
      getTotalMem: () => os.totalmem(),
      // os.freemem() answers Number.MAX_VALUE: the engine's free heap is the one memory figure a page has.
      getFreeMem: () => (globalThis as unknown as { process: { availableMemory: () => number } }).process.availableMemory(),
      getHomeDirectory: () => os.homedir(),
      getAvailableParallelism: () => os.availableParallelism(),
      getOSInformation: () => [os.type(), os.version(), os.release(), os.machine()],
      isBigEndian: false
    }
  }
  return undefined
}

/** Fills the three slots from `registry`: the built-ins a run-time `require` answers with. */
export function installProcessLookups (registry: ReadonlyMap<string, unknown>): void {
  const slots = globalThis as unknown as Record<symbol, unknown>
  slots[Symbol.for('orivon.process.builtins')] = (id: string): unknown => {
    const prefixed = id.startsWith('node:')
    const bare = prefixed ? id.slice('node:'.length) : id
    if (!(PREFIX_ONLY_IDS.has(bare) ? prefixed : NODE_BUILTIN_IDS.has(bare))) return undefined
    return registry.get(bare)
  }
  slots[Symbol.for('orivon.process.binding')] = (name: string): unknown => bindingOf(name, registry)
  slots[Symbol.for('orivon.process.parseEnv')] = parseEnv
}
