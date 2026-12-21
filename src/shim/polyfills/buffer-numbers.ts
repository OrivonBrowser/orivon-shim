// The numeric methods of Node's Buffer: `readUInt8` to `readDoubleBE` and their `write` twins, with the checks and the
// errors Node's `lib/internal/buffer.js` makes, over a plain indexable `this`. One routine per width and direction,
// built from the same steps Node takes (the offset checked as a number, the first and last byte looked up, the value
// range checked before the bounds), so a bad argument fails the way it fails there.
//
// Portions follow Node.js's lib/internal/buffer.js, MIT licence, Copyright Joyent, Inc. and other Node contributors.

import { invalidArgType, outOfBounds, outOfRange, validateNumber } from './buffer-errors.js'

type Indexed = { [index: number]: number | undefined, length: number }
type Method = (this: Indexed, ...args: any[]) => number | bigint

const float32 = new Float32Array(1)
const float32Bytes = new Uint8Array(float32.buffer)
const float64 = new Float64Array(1)
const float64Bytes = new Uint8Array(float64.buffer)

/** Throws what Node throws for an offset (or a `byteLength`, with `type`) that does not fit: a non-integer, an overrun, or a range. */
function boundsError (value: number, length: number, type?: string): never {
  if (Math.floor(value) !== value) {
    validateNumber(value, type as string)
    throw outOfRange(type ?? 'offset', 'an integer', value)
  }
  if (length < 0) throw outOfBounds()
  throw outOfRange(type ?? 'offset', `>= ${type !== undefined ? 1 : 0} and <= ${length}`, value)
}

function checkBounds (buf: Indexed, offset: number, last: number): void {
  validateNumber(offset, 'offset')
  if (buf[offset] === undefined || buf[offset + last] === undefined) boundsError(offset, buf.length - (last + 1))
}

function checkInt (value: number | bigint, min: number | bigint, max: number | bigint, buf: Indexed, offset: number, last: number): void {
  if (value > max || value < min) {
    const n = typeof min === 'bigint' ? 'n' : ''
    let range: string
    if (last > 3) {
      range = min === 0 || min === 0n
        ? `>= 0${n} and < 2${n} ** ${(last + 1) * 8}${n}`
        : `>= -(2${n} ** ${(last + 1) * 8 - 1}${n}) and < 2${n} ** ${(last + 1) * 8 - 1}${n}`
    } else {
      range = `>= ${String(min)}${n} and <= ${String(max)}${n}`
    }
    throw outOfRange('value', range, value)
  }
  checkBounds(buf, offset, last)
}

// ---- reading ----

/** The value of `width` bytes at `offset`, first byte least significant when `little`, as an unsigned number. */
function readUnsigned (buf: Indexed, offset: number, width: number, little: boolean): number {
  validateNumber(offset, 'offset')
  const first = buf[offset]
  const last = buf[offset + width - 1]
  if (first === undefined || last === undefined) boundsError(offset, buf.length - width)
  let value = 0
  for (let at = 0; at < width; at++) {
    const byte = buf[offset + (little ? width - 1 - at : at)]!
    value = value * 256 + byte
  }
  return value
}

function readSigned (buf: Indexed, offset: number, width: number, little: boolean): number {
  const value = readUnsigned(buf, offset, width, little)
  return value >= 2 ** (width * 8 - 1) ? value - 2 ** (width * 8) : value
}

function reader (width: number, little: boolean, signed: boolean): Method {
  return function (this: Indexed, offset: number = 0): number { return signed ? readSigned(this, offset, width, little) : readUnsigned(this, offset, width, little) }
}

/** `readUIntLE(offset, byteLength)` and its three siblings: the width picks the routine by strict equality, as Node's does. */
function readVariable (little: boolean, signed: boolean): Method {
  return function (this: Indexed, offset: number, byteLength: number): number {
    if (offset === undefined) throw invalidArgType('offset', 'number', offset)
    if (byteLength === 6 || byteLength === 5 || byteLength === 4 || byteLength === 3 || byteLength === 2 || byteLength === 1) {
      return signed ? readSigned(this, offset, byteLength, little) : readUnsigned(this, offset, byteLength, little)
    }
    return boundsError(byteLength, 6, 'byteLength')
  }
}

function readBig (little: boolean, signed: boolean): Method {
  return function (this: Indexed, offset: number = 0): bigint {
    validateNumber(offset, 'offset')
    const first = this[offset]
    const last = this[offset + 7]
    if (first === undefined || last === undefined) boundsError(offset, this.length - 8)
    let value = 0n
    for (let at = 0; at < 8; at++) value = (value << 8n) | BigInt(this[offset + (little ? 7 - at : at)]!)
    return signed ? BigInt.asIntN(64, value) : value
  }
}

function readFloat (width: 4 | 8, little: boolean): Method {
  const view = width === 4 ? float32Bytes : float64Bytes
  const cell = width === 4 ? float32 : float64
  return function (this: Indexed, offset: number = 0): number {
    validateNumber(offset, 'offset')
    const first = this[offset]
    const last = this[offset + width - 1]
    if (first === undefined || last === undefined) boundsError(offset, this.length - width)
    for (let at = 0; at < width; at++) view[at] = this[offset + (little ? at : width - 1 - at)]!
    return cell[0]!
  }
}

// ---- writing ----

/** Writes the low `width` bytes of an integer value, the way Node does: a byte per assignment, `>>> 8` between them, and the bytes beyond the fourth from the value divided by 2^32. */
function writeBytes (buf: Indexed, value: number, offset: number, width: number, little: boolean): number {
  const at = (index: number): number => (little ? offset + index : offset + width - 1 - index)
  let rest = value
  for (let index = 0; index < Math.min(width, 4); index++) {
    buf[at(index)] = rest
    rest = rest >>> 8
  }
  if (width === 5) buf[at(4)] = Math.floor(value * 2 ** -32)
  if (width === 6) {
    const high = Math.floor(value * 2 ** -32)
    buf[at(4)] = high
    buf[at(5)] = high >>> 8
  }
  return offset + width
}

type Core = (buf: Indexed, value: number, offset: number) => number

/** One width's write: the value coerced, its range checked, then the bounds, as Node orders them. */
function writeCore (width: number, little: boolean, min: number, max: number): Core {
  if (width === 1) {
    return (buf, value, offset) => {
      value = +value
      // `checkInt` cannot be used here because it checks two entries.
      validateNumber(offset, 'offset')
      if (value > max || value < min) throw outOfRange('value', `>= ${min} and <= ${max}`, value)
      if (buf[offset] === undefined) boundsError(offset, buf.length - 1)
      buf[offset] = value
      return offset + 1
    }
  }
  return (buf, value, offset) => {
    value = +value
    checkInt(value, min, max, buf, offset, width - 1)
    return writeBytes(buf, value, offset, width, little)
  }
}

function writeInt (width: number, little: boolean, min: number, max: number): Method {
  const core = writeCore(width, little, min, max)
  return function (this: Indexed, value: number, offset: number = 0): number { return core(this, value, offset) }
}

/** The `byteLength` dispatch of `writeUIntLE` and its siblings, over the per-width routines. */
function writeVariable (little: boolean, signed: boolean): Method {
  const cores = new Map<number, Core>()
  for (let width = 1; width <= 6; width++) {
    const bits = width * 8
    cores.set(width, writeCore(width, little, signed ? -(2 ** (bits - 1)) : 0, signed ? 2 ** (bits - 1) - 1 : 2 ** bits - 1))
  }
  return function (this: Indexed, value: number, offset: number, byteLength: number): number {
    const core = cores.get(byteLength)
    if (core === undefined) return boundsError(byteLength, 6, 'byteLength')
    return core(this, value, offset)
  }
}

function writeBig (little: boolean, min: bigint, max: bigint): Method {
  return function (this: Indexed, value: bigint, offset: number = 0): number {
    checkInt(value, min, max, this, offset, 7)
    let low = Number(value & 0xffffffffn)
    let high = Number((value >> 32n) & 0xffffffffn)
    for (let index = 0; index < 4; index++) {
      this[little ? offset + index : offset + 7 - index] = low
      low = low >> 8
      this[little ? offset + 4 + index : offset + 3 - index] = high
      high = high >> 8
    }
    return offset + 8
  }
}

function writeFloat (width: 4 | 8, little: boolean): Method {
  const view = width === 4 ? float32Bytes : float64Bytes
  const cell = width === 4 ? float32 : float64
  return function (this: Indexed, value: number, offset: number = 0): number {
    value = +value
    checkBounds(this, offset, width - 1)
    cell[0] = value
    for (let at = 0; at < width; at++) this[offset + (little ? at : width - 1 - at)] = view[at]!
    return offset + width
  }
}

/** `fn` named as Node names its method, so `readUInt8.name` and a stack trace read the same. */
export function named<F extends (...args: any[]) => unknown> (fn: F, name: string): F {
  Object.defineProperty(fn, 'name', { value: name, configurable: true })
  return fn
}

/** Puts every numeric method of Node's Buffer on `proto`, each spelling of the unsigned ones included. */
export function installNumberMethods (proto: object): void {
  const table: Record<string, Method> = {}
  fill(table)
  const target = proto as Record<string, Method>
  for (const [name, fn] of Object.entries(table)) {
    // An unsigned method has two spellings, `UInt` and `Uint`: one function, named by the first.
    // Node names the float routines for the direction they walk the bytes in, forwards on a little-endian machine.
    const float = /^(read|write)(Float|Double)(LE|BE)$/.exec(name)
    if (float !== null) named(fn, `${float[1]!}${float[2]!}${float[3] === 'LE' ? 'Forwards' : 'Backwards'}`)
    else if (!name.includes('Uint')) named(fn, name)
    target[name] = fn
  }
}

function fill (target: Record<string, Method>): void {
  for (const [spelling, little] of [['LE', true], ['BE', false]] as const) {
    target[`readUInt${spelling}`] = target[`readUint${spelling}`] = readVariable(little, false)
    target[`readInt${spelling}`] = readVariable(little, true)
    target[`writeUInt${spelling}`] = target[`writeUint${spelling}`] = writeVariable(little, false)
    target[`writeInt${spelling}`] = writeVariable(little, true)
    for (const width of [16, 32] as const) {
      target[`readUInt${width}${spelling}`] = target[`readUint${width}${spelling}`] = reader(width / 8, little, false)
      target[`readInt${width}${spelling}`] = reader(width / 8, little, true)
      target[`writeUInt${width}${spelling}`] = target[`writeUint${width}${spelling}`] = writeInt(width / 8, little, 0, 2 ** width - 1)
      target[`writeInt${width}${spelling}`] = writeInt(width / 8, little, -(2 ** (width - 1)), 2 ** (width - 1) - 1)
    }
    target[`readBigUInt64${spelling}`] = target[`readBigUint64${spelling}`] = readBig(little, false)
    target[`readBigInt64${spelling}`] = readBig(little, true)
    target[`writeBigUInt64${spelling}`] = target[`writeBigUint64${spelling}`] = writeBig(little, 0n, 0xffffffffffffffffn)
    target[`writeBigInt64${spelling}`] = writeBig(little, -0x8000000000000000n, 0x7fffffffffffffffn)
    target[`readFloat${spelling}`] = readFloat(4, little)
    target[`readDouble${spelling}`] = readFloat(8, little)
    target[`writeFloat${spelling}`] = writeFloat(4, little)
    target[`writeDouble${spelling}`] = writeFloat(8, little)
  }
  target.readUInt8 = target.readUint8 = reader(1, true, false)
  target.readInt8 = reader(1, true, true)
  target.writeUInt8 = target.writeUint8 = writeInt(1, true, 0, 0xff)
  target.writeInt8 = writeInt(1, true, -0x80, 0x7f)
}
