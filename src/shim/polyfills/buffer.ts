// `buffer` module target (module-map.ts): the `buffer` package, plus the
// members Node's buffer module takes from the platform (Blob, atob, btoa,
// File). 'buffer/' names the package rather than this module, which the
// alias map puts at 'buffer' itself.

import bufferPackage from 'buffer/'
import { validateNumber } from './buffer-errors.js'
import { installNodeBuffer, K_MAX_LENGTH, K_STRING_MAX_LENGTH } from './buffer-node.js'
import { nodeModule } from './module-proxy.js'
import { createTranscode } from './buffer-transcode.js'
import { resolveObjectURL } from './buffer-object-url.js'

/** The package declares only Buffer; the other three are real exports it leaves untyped. */
interface BufferPackage { Buffer: typeof bufferPackage.Buffer, SlowBuffer: unknown, INSPECT_MAX_BYTES: number }

const { Buffer: packageBuffer, SlowBuffer: packageSlowBuffer, INSPECT_MAX_BYTES } = bufferPackage as unknown as BufferPackage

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

/** The byte count after which `<Buffer ...>` stops listing bytes: `buffer.INSPECT_MAX_BYTES`, which an app may set. */
let inspectMaxBytes = INSPECT_MAX_BYTES
installNodeBuffer(Buffer as unknown as Parameters<typeof installNodeBuffer>[0], { inspectMaxBytes: () => inspectMaxBytes })
/** The package's own SlowBuffer, over whichever class Buffer is. */
export const SlowBuffer = adopted === undefined
  ? packageSlowBuffer
  : (size: unknown) => adopted.alloc(Number(size) == size ? Number(size) : 0) // eslint-disable-line eqeqeq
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

const known = { Buffer, SlowBuffer, kMaxLength, kStringMaxLength, Blob, atob, btoa, File, isUtf8, isAscii, transcode, resolveObjectURL }
// Node defines `constants` as a permanent, read-only member and `INSPECT_MAX_BYTES` as an accessor that checks what it is set to.
// orivon:locked-global -- `known` is the `buffer` module object an app imports, never a page global; Node defines `buffer.constants` read-only and permanent
Object.defineProperty(known, 'constants', { value: constants, writable: false, enumerable: true, configurable: false })
Object.defineProperty(known, 'INSPECT_MAX_BYTES', {
  enumerable: true,
  configurable: true,
  get: () => inspectMaxBytes,
  set: (value: unknown) => {
    validateNumber(value, 'INSPECT_MAX_BYTES', 0)
    inspectMaxBytes = value
  }
})

export default nodeModule('buffer', known as typeof known & { constants: typeof constants, INSPECT_MAX_BYTES: number })
