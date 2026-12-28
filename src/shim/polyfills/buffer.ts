// `buffer` module target (module-map.ts): the `buffer` package, plus the
// members Node's buffer module takes from the platform (Blob, atob, btoa,
// File). 'buffer/' names the package rather than this module, which the
// alias map puts at 'buffer' itself.

import bufferPackage from 'buffer/'
import { validateNumber } from './buffer-errors.js'
import { getInspectMaxBytes, installNodeBuffer, K_MAX_LENGTH, K_STRING_MAX_LENGTH, setInspectMaxBytes } from './buffer-node.js'
import { nodeModule } from './module-proxy.js'
import { createTranscode } from './buffer-transcode.js'
import { resolveObjectURL } from './buffer-object-url.js'
import { unshared } from './buffer-encodings.js'
import { pinNames } from '../pin-names.js'

/** The package declares only Buffer; its INSPECT_MAX_BYTES is a real export it leaves untyped. */
interface BufferPackage { Buffer: typeof bufferPackage.Buffer, INSPECT_MAX_BYTES: number }

const { Buffer: packageBuffer, INSPECT_MAX_BYTES } = bufferPackage as unknown as BufferPackage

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

export const Buffer = installNodeBuffer((adopted ?? packageBuffer) as unknown as Parameters<typeof installNodeBuffer>[0]) as unknown as typeof packageBuffer

// The global the page took from the package is the class with Node's call form too, so `require('buffer').Buffer === Buffer`.
if (adopted !== undefined && adopted !== Buffer) Reflect.set(globalThis, 'Buffer', Buffer)
/** Node 24's `SlowBuffer(size)`: a number between 0 and `kMaxLength`, as `Buffer.allocUnsafeSlow` checks it, else Node's error; the memory is the buffer's own, never the pool's. */
export function SlowBuffer (size: unknown): InstanceType<typeof Buffer> {
  validateNumber(size, 'size', 0, K_MAX_LENGTH)
  return (Buffer as unknown as { allocUnsafeSlow: (size: number) => InstanceType<typeof Buffer> }).allocUnsafeSlow(size)
}
export { INSPECT_MAX_BYTES }
/** The largest size of a Buffer and the longest string a Buffer makes, as Node 24 reports them. */
export const kMaxLength = K_MAX_LENGTH
export const kStringMaxLength = K_STRING_MAX_LENGTH
/** `buffer.constants`: both limits, read-only and permanent, as Node defines them. */
export const constants: { readonly MAX_LENGTH: number, readonly MAX_STRING_LENGTH: number } = Object.create(Object.prototype) as never
// orivon:locked-global -- `constants` is the table of numbers `require('buffer').constants` hands an app, never a page global; Node defines every one read-only and permanent
Object.defineProperty(constants, 'MAX_LENGTH', { value: K_MAX_LENGTH, writable: false, enumerable: true, configurable: false })
// orivon:locked-global -- `constants` is the table of numbers `require('buffer').constants` hands an app, never a page global; Node defines every one read-only and permanent
Object.defineProperty(constants, 'MAX_STRING_LENGTH', { value: K_STRING_MAX_LENGTH, writable: false, enumerable: true, configurable: false })
export const Blob = globalThis.Blob
export const atob = globalThis.atob
export const btoa = globalThis.btoa
export const File = globalThis.File
export const transcode = createTranscode(Buffer)
export { resolveObjectURL }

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
    strictUtf8.decode(unshared(bytes))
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

const known = { Buffer, SlowBuffer, kMaxLength, kStringMaxLength, Blob, atob, btoa, File, isUtf8, isAscii, transcode, resolveObjectURL }
// Node defines `constants` as a permanent, read-only member and `INSPECT_MAX_BYTES` as an accessor that checks what it is set to.
// orivon:locked-global -- `known` is the `buffer` module object an app imports, never a page global; Node defines `buffer.constants` read-only and permanent
Object.defineProperty(known, 'constants', { value: constants, writable: false, enumerable: true, configurable: false })
Object.defineProperty(known, 'INSPECT_MAX_BYTES', {
  enumerable: true,
  configurable: true,
  get: getInspectMaxBytes,
  set: (value: unknown) => {
    validateNumber(value, 'INSPECT_MAX_BYTES', 0)
    setInspectMaxBytes(value)
  }
})

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('buffer', known as typeof known & { constants: typeof constants, INSPECT_MAX_BYTES: number }), {
  'Buffer#compare': 'compare',
  'Buffer#copy': 'copy',
  'Buffer#equals': 'equals',
  'Buffer#fill': 'fill',
  'Buffer#includes': 'includes',
  'Buffer#indexOf': 'indexOf',
  'Buffer#inspect': 'inspect',
  'Buffer#lastIndexOf': 'lastIndexOf',
  'Buffer#slice': 'slice',
  'Buffer#subarray': 'subarray',
  'Buffer#swap16': 'swap16',
  'Buffer#swap32': 'swap32',
  'Buffer#swap64': 'swap64',
  'Buffer#toJSON': 'toJSON',
  'Buffer#toLocaleString': 'toString',
  'Buffer#toString': 'toString',
  'Buffer#write': 'write',
  'Buffer.alloc': 'alloc',
  'Buffer.allocUnsafe': 'allocUnsafe',
  'Buffer.allocUnsafeSlow': 'allocUnsafeSlow',
  'Buffer.byteLength': 'byteLength',
  'Buffer.compare': 'compare',
  'Buffer.concat': 'concat',
  'Buffer.copyBytesFrom': 'copyBytesFrom',
  'Buffer.from': 'from',
  'Buffer.isBuffer': 'isBuffer',
  'Buffer.isEncoding': 'isEncoding',
  SlowBuffer: 'SlowBuffer',
  isAscii: 'isAscii',
  isUtf8: 'isUtf8',
  resolveObjectURL: 'resolveObjectURL',
  transcode: 'transcode'
})
