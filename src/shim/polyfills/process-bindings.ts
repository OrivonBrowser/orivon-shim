// `process.binding` for the ids of Node's whose functions are data or plain calls, in a bundle whose code names it
// (bundler/named-features.ts). Each answers over the shim's own modules. The bindings that are libuv handles
// (`tcp_wrap`, `process_wrap` and the like) have no counterpart, and keep Node's own `No such module`.

import * as childProcess from '../child-process/index.js'
import fs from '../fs/fs.js'
import { isIP } from '../net/isip.js'
import bufferModule, { Buffer } from './buffer.js'
import './os.js'
import { NATIVE_IDS } from './process-natives-ids.js'
import { getStringWidth } from './string-width.js'
import { SYSTEM_ERRORS } from './util-system-errors-table.js'
import { getSystemErrorMap, getSystemErrorMessage, getSystemErrorName } from './util-system-errors.js'
import './util.js'
import { crc32 } from './zlib-crc32.js'

type Call = (...args: never[]) => unknown
type Fs = Record<string, (...args: unknown[]) => unknown>

/** `functions` without a prototype chain, as Node's binding objects answer only their own names. */
const table = (members: Record<string, unknown>): Record<string, unknown> => ({ ...members })

function uv (): unknown {
  // Node names each code after libuv, with UV_ before it.
  const codes = Object.fromEntries(SYSTEM_ERRORS.map(([errno, name]) => [`UV_${name}`, errno]))
  return table({ errname: (errno: number) => getSystemErrorName(errno), ...codes, getErrorMap: () => getSystemErrorMap(), getErrorMessage: (errno: number) => getSystemErrorMessage(errno) })
}

/** Node's source of each of its modules; a page holds none of it, so every id reads one line naming itself. */
function natives (): unknown {
  return table(Object.fromEntries(NATIVE_IDS.map((id) => [id, `// ${id}: Node's own source, which this bundle does not hold.\n`])))
}

type Bytes = Uint8Array
type ShimBuffer = InstanceType<typeof Buffer>
const view = (bytes: Bytes): ShimBuffer => Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength) as ShimBuffer

function buffer (): unknown {
  const from = bufferModule as unknown as Record<string, Call>
  const members: Record<string, unknown> = {
    atob: from['atob'],
    btoa: from['btoa'],
    byteLengthUtf8: (text: string) => Buffer.byteLength(text, 'utf8'),
    compare: (a: Bytes, b: Bytes) => Buffer.compare(a, b),
    copy: (source: Bytes, target: Bytes, targetStart = 0, sourceStart = 0, count = source.byteLength - sourceStart) => view(source).copy(target as ShimBuffer, targetStart, sourceStart, sourceStart + count),
    fill: (bytes: Bytes, value: string | number, start?: number, end?: number, encoding?: string) => { const filled = view(bytes); Reflect.apply(filled.fill, filled, [value, start, end, encoding]) },
    isUtf8: from['isUtf8'],
    isAscii: from['isAscii'],
    swap16: (bytes: Bytes) => { view(bytes).swap16() },
    swap32: (bytes: Bytes) => { view(bytes).swap32() },
    swap64: (bytes: Bytes) => { view(bytes).swap64() },
    kMaxLength: Number.MAX_SAFE_INTEGER,
    kStringMaxLength: 536_870_888
  }
  for (const [name, encoding] of [['ascii', 'ascii'], ['base64', 'base64'], ['base64url', 'base64url'], ['latin1', 'latin1'], ['hex', 'hex'], ['ucs2', 'ucs2'], ['utf8', 'utf8']] as const) {
    // Node calls each with the buffer as `this`.
    members[`${name}Slice`] = function (this: Bytes, start?: number, end?: number) { return view(this).toString(encoding, start, end) }
  }
  for (const [name, encoding] of [['base64', 'base64'], ['base64url', 'base64url'], ['hex', 'hex'], ['ucs2', 'ucs2']] as const) {
    members[`${name}Write`] = function (this: Bytes, text: string, offset = 0, length = this.byteLength - offset) { return view(this).write(text, offset, length, encoding) }
  }
  for (const [name, encoding] of [['ascii', 'ascii'], ['latin1', 'latin1'], ['utf8', 'utf8']] as const) {
    members[`${name}WriteStatic`] = function (this: Bytes, text: string, offset = 0, length = this.byteLength - offset) { return view(this).write(text, offset, length, encoding) }
  }
  return table(members)
}

// ICU's error names by number, as `u_errorName` gives the first thirty.
const ICU_ERRORS = ('U_ZERO_ERROR U_ILLEGAL_ARGUMENT_ERROR U_MISSING_RESOURCE_ERROR U_INVALID_FORMAT_ERROR U_FILE_ACCESS_ERROR ' +
  'U_INTERNAL_PROGRAM_ERROR U_MESSAGE_PARSE_ERROR U_MEMORY_ALLOCATION_ERROR U_INDEX_OUTOFBOUNDS_ERROR U_PARSE_ERROR ' +
  'U_INVALID_CHAR_FOUND U_TRUNCATED_CHAR_FOUND U_ILLEGAL_CHAR_FOUND U_INVALID_TABLE_FORMAT U_INVALID_TABLE_FILE ' +
  'U_BUFFER_OVERFLOW_ERROR U_UNSUPPORTED_ERROR U_RESOURCE_TYPE_MISMATCH U_ILLEGAL_ESCAPE_SEQUENCE U_UNSUPPORTED_ESCAPE_SEQUENCE ' +
  'U_NO_SPACE_AVAILABLE U_CE_NOT_FOUND_ERROR U_PRIMARY_TOO_LONG_ERROR U_STATE_TOO_OLD_ERROR U_TOO_MANY_ALIASES_ERROR ' +
  'U_ENUM_OUT_OF_SYNC_ERROR U_INVARIANT_CONVERSION_ERROR U_INVALID_STATE_ERROR U_COLLATOR_VERSION_MISMATCH U_USELESS_COLLATOR_ERROR').split(' ')

function icu (): unknown {
  const transcode = (bufferModule as unknown as Record<string, Call>)['transcode']
  return table({ getStringWidth: (text: string) => getStringWidth(text), icuErrName: (code: number) => ICU_ERRORS[code] ?? '[BOGUS UErrorCode]', transcode })
}

// c-ares's sentence for each of its codes, in order from 0.
const CARES_ERRORS = ('Successful completion|DNS server returned answer with no data|DNS server claims query was misformatted|' +
  'DNS server returned general failure|Domain name not found|DNS server does not implement requested operation|DNS server refused query|' +
  'Misformatted DNS query|Misformatted domain name|Unsupported address family|Misformatted DNS reply|Could not contact DNS servers|' +
  'Timeout while contacting DNS servers|End of file|Error reading file|Out of memory|Channel is being destroyed|Misformatted string|' +
  'Illegal flags specified|Given hostname is not numeric|Illegal hints flags specified|c-ares library initialization not yet performed|' +
  'Error loading iphlpapi.dll|Could not find GetNetworkParams function|DNS query cancelled|Invalid service name or number|No DNS servers were configured').split('|')

/** The one spelling inet_ntop gives an address: undefined for text that is no address. */
function canonicalizeIP (text: unknown): string | undefined {
  const address = String(text)
  const family = isIP(address)
  if (family === 4) return address
  if (family !== 6) return undefined
  const compressed = new URL(`http://[${address.split('%')[0] as string}]/`).hostname.slice(1, -1)
  // inet_ntop writes the last 32 bits of a mapped or compatible address as dotted IPv4; URL writes them in hex.
  return compressed.replace(/^(::(?:ffff:)?)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/, (_whole, prefix: string, high: string, low: string) => {
    const bits = (Number.parseInt(high, 16) << 16 | Number.parseInt(low, 16)) >>> 0
    return `${prefix}${[24, 16, 8, 0].map((shift) => (bits >>> shift) & 255).join('.')}`
  })
}

function caresWrap (): unknown {
  return table({
    canonicalizeIP,
    strerror: (code: number) => CARES_ERRORS[code] ?? 'unknown',
    AF_INET: 2,
    AF_INET6: 10,
    AF_UNSPEC: 0,
    AI_ADDRCONFIG: 32,
    AI_ALL: 16,
    AI_V4MAPPED: 8,
    DNS_ORDER_VERBATIM: 0,
    DNS_ORDER_IPV4_FIRST: 1,
    DNS_ORDER_IPV6_FIRST: 2
  })
}

interface SpawnOptions { file: string, args: string[], envPairs?: string[], cwd?: string, timeout?: number, maxBuffer?: number, stdio?: ReadonlyArray<{ input?: unknown } | undefined> }
interface SpawnResult { pid?: number, status: number | null, signal: string | null, stdout: unknown, stderr: unknown, error?: { errno?: number } }

function spawnSync (): unknown {
  const run = childProcess.spawnSync as unknown as (file: string, args: string[], options: Record<string, unknown>) => SpawnResult
  return table({
    spawn: (options: SpawnOptions) => {
      const env = Object.fromEntries((options.envPairs ?? []).map((pair) => { const at = pair.indexOf('='); return [pair.slice(0, at), pair.slice(at + 1)] }))
      const { file, args, cwd, timeout, maxBuffer } = options
      const input = options.stdio?.[0]?.input
      const ran = run(file, args.slice(1), { env, ...(cwd === undefined ? {} : { cwd }), ...(timeout === undefined ? {} : { timeout }), ...(maxBuffer === undefined ? {} : { maxBuffer }), ...(input === undefined ? {} : { input }) })
      if (ran.error !== undefined && ran.status === null && ran.signal === null) return { error: ran.error.errno, status: null, signal: null, output: null, pid: ran.pid ?? 0 }
      return { status: ran.status, signal: ran.signal, output: [null, ran.stdout, ran.stderr], pid: ran.pid }
    }
  })
}

/** The `fs` binding's calls that are a path call and nothing else, in their synchronous form (no request argument). */
function fsBinding (): unknown {
  const files = fs as unknown as Fs
  const call = (name: string, arity: number, run: (...args: any[]) => unknown): [string, unknown] => [name, (...args: unknown[]) => {
    if (args.slice(arity).some((extra) => extra !== undefined)) throw new Error(`process.binding('fs').${name} answers only its synchronous form`)
    return run(...args.slice(0, arity))
  }]
  return table(Object.fromEntries([
    call('access', 2, (path, mode) => files['accessSync']!(path, mode)),
    call('chmod', 2, (path, mode) => files['chmodSync']!(path, mode)),
    call('close', 1, (fd) => files['closeSync']!(fd)),
    call('copyFile', 3, (from, to, mode) => files['copyFileSync']!(from, to, mode)),
    call('existsSync', 1, (path) => files['existsSync']!(path)),
    call('fdatasync', 1, (fd) => files['fdatasyncSync']!(fd)),
    call('fsync', 1, (fd) => files['fsyncSync']!(fd)),
    call('ftruncate', 2, (fd, length) => files['ftruncateSync']!(fd, length)),
    call('internalModuleStat', 1, (path) => {
      try { return (files['statSync']!(path) as { isDirectory: () => boolean }).isDirectory() ? 1 : 0 } catch (error) { return (error as { errno?: number }).errno ?? -2 }
    }),
    call('mkdir', 3, (path, mode, recursive) => files['mkdirSync']!(path, { mode, recursive })),
    call('open', 3, (path, flags, mode) => files['openSync']!(path, flags, mode)),
    call('readFileUtf8', 2, (path, flags) => files['readFileSync']!(path, { encoding: 'utf8', flag: flags || 'r' })),
    call('readlink', 2, (path, encoding) => files['readlinkSync']!(path, encoding)),
    call('realpath', 2, (path, encoding) => files['realpathSync']!(path, encoding)),
    call('rename', 2, (from, to) => files['renameSync']!(from, to)),
    call('rmdir', 1, (path) => files['rmdirSync']!(path)),
    call('unlink', 1, (path) => files['unlinkSync']!(path)),
    call('writeFileUtf8', 4, (path, data, flag, mode) => files['writeFileSync']!(path, data, { flag: flag || 'w', mode }))
  ]))
}

const BINDINGS: Readonly<Record<string, () => unknown>> = {
  buffer,
  cares_wrap: caresWrap,
  fs: fsBinding,
  icu,
  natives,
  spawn_sync: spawnSync,
  tty_wrap: () => table({ isTTY: () => false }),
  uv,
  zlib: () => table({ crc32: (data: unknown, value?: unknown) => crc32(data, value), ZLIB_VERSION: '1.3.1' })
}

;(globalThis as unknown as Record<symbol, unknown>)[Symbol.for('orivon.process.bindings')] = (id: string): unknown => Object.hasOwn(BINDINGS, id) ? BINDINGS[id]!() : undefined
