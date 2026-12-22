// The arguments of `dgram.Socket`'s calls, read as Node 24's `lib/dgram.js` reads them (MIT): which of the forms of
// `send` a call is, what its message is, and the errors those checks throw.

import { Buffer } from 'buffer'
import { invalidArgType, invalidProperty, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { validatePort } from './args.js'

export type SendCallback = (error: Error | null, bytes?: number) => void

export interface SendCall {
  /** The message, one buffer for each entry of the array form. An empty array is one empty buffer. */
  list: Uint8Array[]
  /** The port asked for, or `undefined` for a connected socket, which sends to its peer. */
  port: number | undefined
  address: string | undefined
  callback: SendCallback | undefined
}

const BUFFER_TYPES = 'of type string or an instance of Buffer, TypedArray, or DataView'

/** A port a datagram can go to: 1 to 65535, with Node's words for one that is not. */
export function peerPort (port: unknown): number {
  try {
    return validatePort(port, 'Port', false)
  } catch (error) {
    const refused = error as Error
    refused.message = refused.message.replace('>= 0', '> 0')
    throw refused
  }
}

/** The bytes of a message over the same memory, or `undefined` for what `send` does not take. */
function bytesOf (value: unknown): Uint8Array | undefined {
  if (typeof value === 'string') return Buffer.from(value)
  if (value instanceof Uint8Array) return value
  return ArrayBuffer.isView(value) ? Buffer.from(value.buffer as ArrayBuffer, value.byteOffset, value.byteLength) : undefined
}

function sliceBuffer (value: unknown, offset: unknown, length: unknown): Uint8Array {
  const bytes = bytesOf(value)
  if (bytes === undefined) throw invalidArgType('buffer', BUFFER_TYPES, value)
  const start = (offset as number) >>> 0
  const size = (length as number) >>> 0
  if (start > bytes.length) throw codedError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"offset" is outside of buffer bounds')
  if (start + size > bytes.length) throw codedError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"length" is outside of buffer bounds')
  return bytes.subarray(start, start + size)
}

export function validateString (name: string, value: unknown): void {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value)
}

export function validateNumber (name: string, value: unknown): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
}

export function validateUint32 (name: string, value: unknown): void {
  if (typeof value !== 'number') throw invalidProperty(name, 'of type number', value)
  const number = value as number
  if (!Number.isInteger(number)) throw outOfRangeError(name, 'an integer', number)
  if (number < 0 || number > 4294967295) throw outOfRangeError(name, '>= 0 && <= 4294967295', number)
}

/**
 * Node's forms. Unconnected: `(buffer, offset, length, port[, address][, callback])` or
 * `(bufferOrList, port[, address][, callback])`. Connected: `(buffer, offset, length[, callback])` or
 * `(bufferOrList[, callback])`, and a port or an address is refused.
 */
export function readSend (args: readonly unknown[], connected: boolean): SendCall {
  let [buffer, offset, length, port, address, callback] = args
  if (!connected) {
    if (Boolean(address) || (Boolean(port) && typeof port !== 'function')) {
      buffer = sliceBuffer(buffer, offset, length)
    } else {
      callback = port
      port = offset
      address = length
    }
  } else {
    if (typeof length === 'number') {
      buffer = sliceBuffer(buffer, offset, length)
      if (typeof port === 'function') { callback = port; port = null }
    } else {
      callback = offset
    }
    if (Boolean(port) || Boolean(address)) throw codedError(Error, 'ERR_SOCKET_DGRAM_IS_CONNECTED', 'Already connected')
  }

  let list: Uint8Array[]
  if (!Array.isArray(buffer)) {
    const bytes = bytesOf(buffer)
    if (bytes === undefined) throw invalidArgType('buffer', BUFFER_TYPES, buffer)
    list = [bytes]
  } else {
    list = buffer.map((entry: unknown) => {
      const bytes = bytesOf(entry)
      if (bytes === undefined) throw invalidArgType('buffer list arguments', BUFFER_TYPES, buffer)
      return bytes
    })
    if (list.length === 0) list.push(Buffer.alloc(0))
  }

  const to = connected ? undefined : peerPort(port)
  if (typeof callback !== 'function') callback = undefined
  if (typeof address === 'function') {
    callback = address
    address = undefined
  } else if (!connected && address !== undefined && address !== null) {
    validateString('address', address)
  }
  return {
    list,
    port: to,
    address: !connected && typeof address === 'string' && address !== '' ? address : undefined,
    callback: callback as SendCallback | undefined
  }
}
