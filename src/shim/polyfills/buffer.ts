// `buffer` module target (module-map.ts): the `buffer` package, plus the
// members Node's buffer module takes from the platform (Blob, atob, btoa,
// File). 'buffer/' names the package rather than this module, which the
// alias map puts at 'buffer' itself.

import bufferPackage from 'buffer/'
import { pinNames } from '../pin-names.js'
import { nodeModule } from './module-proxy.js'

/** The package declares only Buffer; the other three are real exports it leaves untyped. */
interface BufferPackage { Buffer: typeof bufferPackage.Buffer, SlowBuffer: unknown, INSPECT_MAX_BYTES: number, kMaxLength: number }

const { Buffer: packageBuffer, SlowBuffer: packageSlowBuffer, INSPECT_MAX_BYTES, kMaxLength } = bufferPackage as unknown as BufferPackage

/**
 * The page's `Buffer` global when it is this package's class, which an app
 * tab's preload installs (src/preload/page-buffer.ts): adopting it keeps
 * `require('buffer').Buffer === Buffer`, so instanceof agrees between the
 * two. Node's own Buffer, the global under test, has no TYPED_ARRAY_SUPPORT.
 */
function pageGlobalBuffer (): typeof packageBuffer | undefined {
  const candidate = (globalThis as unknown as { Buffer?: typeof packageBuffer }).Buffer
  return typeof candidate === 'function' && 'TYPED_ARRAY_SUPPORT' in candidate ? candidate : undefined
}

const adopted = pageGlobalBuffer()

export const Buffer = adopted ?? packageBuffer
/** The package's own SlowBuffer, over whichever class Buffer is. */
export const SlowBuffer = adopted === undefined
  ? packageSlowBuffer
  : (size: unknown) => adopted.alloc(Number(size) == size ? Number(size) : 0) // eslint-disable-line eqeqeq
export { INSPECT_MAX_BYTES, kMaxLength }
export const Blob = globalThis.Blob
export const atob = globalThis.atob
export const btoa = globalThis.btoa
export const File = globalThis.File

function bytesOf (input: unknown, api: string): Uint8Array {
  if (input instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && input instanceof SharedArrayBuffer)) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  throw Object.assign(new TypeError(`The "input" argument must be an instance of ArrayBuffer, Buffer or TypedArray. Received ${typeof input}`), { code: 'ERR_INVALID_ARG_TYPE', api })
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** True when `input` holds well-formed UTF-8 (`ws` asks before it hands a text frame on). */
export function isUtf8 (input: unknown): boolean {
  const bytes = bytesOf(input, 'buffer.isUtf8')
  try {
    strictUtf8.decode(bytes)
    return true
  } catch {
    return false
  }
}

/** True when every byte of `input` is 7-bit ASCII. */
export function isAscii (input: unknown): boolean {
  return bytesOf(input, 'buffer.isAscii').every((byte) => byte < 0x80)
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/buffer.js'

// A bundle renames a binding (`Buffer` becomes `Buffer3`) and a minified one drops a method's name, so the class, its
// methods and the module's functions are pinned as Node names them; an alias (`readUint8`) takes its target's name.
export default pinNames(nodeModule('buffer', { Buffer, SlowBuffer, INSPECT_MAX_BYTES, kMaxLength, Blob, atob, btoa, File, isUtf8, isAscii }), {
  Buffer: 'Buffer',
  'Buffer#compare': 'compare',
  'Buffer#copy': 'copy',
  'Buffer#equals': 'equals',
  'Buffer#fill': 'fill',
  'Buffer#includes': 'includes',
  'Buffer#indexOf': 'indexOf',
  'Buffer#inspect': 'inspect',
  'Buffer#lastIndexOf': 'lastIndexOf',
  'Buffer#readBigInt64BE': 'readBigInt64BE',
  'Buffer#readBigInt64LE': 'readBigInt64LE',
  'Buffer#readBigUInt64BE': 'readBigUInt64BE',
  'Buffer#readBigUInt64LE': 'readBigUInt64LE',
  'Buffer#readDoubleBE': 'readDoubleBE',
  'Buffer#readDoubleLE': 'readDoubleLE',
  'Buffer#readFloatBE': 'readFloatBE',
  'Buffer#readFloatLE': 'readFloatLE',
  'Buffer#readInt16BE': 'readInt16BE',
  'Buffer#readInt16LE': 'readInt16LE',
  'Buffer#readInt32BE': 'readInt32BE',
  'Buffer#readInt32LE': 'readInt32LE',
  'Buffer#readInt8': 'readInt8',
  'Buffer#readIntBE': 'readIntBE',
  'Buffer#readIntLE': 'readIntLE',
  'Buffer#readUInt16BE': 'readUInt16BE',
  'Buffer#readUInt16LE': 'readUInt16LE',
  'Buffer#readUInt32BE': 'readUInt32BE',
  'Buffer#readUInt32LE': 'readUInt32LE',
  'Buffer#readUInt8': 'readUInt8',
  'Buffer#readUIntBE': 'readUIntBE',
  'Buffer#readUIntLE': 'readUIntLE',
  'Buffer#readUint16BE': 'readUInt16BE',
  'Buffer#readUint16LE': 'readUInt16LE',
  'Buffer#readUint32BE': 'readUInt32BE',
  'Buffer#readUint32LE': 'readUInt32LE',
  'Buffer#readUint8': 'readUInt8',
  'Buffer#readUintBE': 'readUIntBE',
  'Buffer#readUintLE': 'readUIntLE',
  'Buffer#slice': 'slice',
  'Buffer#swap16': 'swap16',
  'Buffer#swap32': 'swap32',
  'Buffer#swap64': 'swap64',
  'Buffer#toJSON': 'toJSON',
  'Buffer#toLocaleString': 'toString',
  'Buffer#toString': 'toString',
  'Buffer#write': 'write',
  'Buffer#writeBigInt64BE': 'writeBigInt64BE',
  'Buffer#writeBigInt64LE': 'writeBigInt64LE',
  'Buffer#writeBigUInt64BE': 'writeBigUInt64BE',
  'Buffer#writeBigUInt64LE': 'writeBigUInt64LE',
  'Buffer#writeDoubleBE': 'writeDoubleBE',
  'Buffer#writeDoubleLE': 'writeDoubleLE',
  'Buffer#writeFloatBE': 'writeFloatBE',
  'Buffer#writeFloatLE': 'writeFloatLE',
  'Buffer#writeInt16BE': 'writeInt16BE',
  'Buffer#writeInt16LE': 'writeInt16LE',
  'Buffer#writeInt32BE': 'writeInt32BE',
  'Buffer#writeInt32LE': 'writeInt32LE',
  'Buffer#writeInt8': 'writeInt8',
  'Buffer#writeIntBE': 'writeIntBE',
  'Buffer#writeIntLE': 'writeIntLE',
  'Buffer#writeUInt16BE': 'writeUInt16BE',
  'Buffer#writeUInt16LE': 'writeUInt16LE',
  'Buffer#writeUInt32BE': 'writeUInt32BE',
  'Buffer#writeUInt32LE': 'writeUInt32LE',
  'Buffer#writeUInt8': 'writeUInt8',
  'Buffer#writeUIntBE': 'writeUIntBE',
  'Buffer#writeUIntLE': 'writeUIntLE',
  'Buffer#writeUint16BE': 'writeUInt16BE',
  'Buffer#writeUint16LE': 'writeUInt16LE',
  'Buffer#writeUint32BE': 'writeUInt32BE',
  'Buffer#writeUint32LE': 'writeUInt32LE',
  'Buffer#writeUint8': 'writeUInt8',
  'Buffer#writeUintBE': 'writeUIntBE',
  'Buffer#writeUintLE': 'writeUIntLE',
  'Buffer.alloc': 'alloc',
  'Buffer.allocUnsafe': 'allocUnsafe',
  'Buffer.allocUnsafeSlow': 'allocUnsafeSlow',
  'Buffer.byteLength': 'byteLength',
  'Buffer.compare': 'compare',
  'Buffer.concat': 'concat',
  'Buffer.from': 'from',
  'Buffer.isBuffer': 'isBuffer',
  'Buffer.isEncoding': 'isEncoding',
  SlowBuffer: 'SlowBuffer',
  isAscii: 'isAscii',
  isUtf8: 'isUtf8'
})
