// What `process.getBuiltinModule` reads from the module system. `globals.ts` installs `process` alone and may import
// nothing, so it finds the registry at call time in a slot set on the realm's global, `Symbol.for('orivon.process.builtins')`.
// cjs-builtins.ts, which holds the registry a run-time `require` answers from, sets it as it loads: a page whose bundle
// never loads it has none, and `getBuiltinModule` answers `undefined`. `process.binding` and `process.loadEnvFile` read
// what the modules that hold their data register (process-slots.ts), not this registry.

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

/** Fills the slot `process.getBuiltinModule` reads from `registry`: the built-ins a run-time `require` answers with. */
export function installProcessLookups (registry: Pick<ReadonlyMap<string, unknown>, 'get'>): void {
  const slots = globalThis as unknown as Record<symbol, unknown>
  slots[Symbol.for('orivon.process.builtins')] = (id: string): unknown => {
    const prefixed = id.startsWith('node:')
    const bare = prefixed ? id.slice('node:'.length) : id
    if (!(PREFIX_ONLY_IDS.has(bare) ? prefixed : NODE_BUILTIN_IDS.has(bare))) return undefined
    return registry.get(bare)
  }
}
