// The constants of V8's value wire format, version 15: the tag byte that starts each kind of value, the sub-tags of
// an error and of an array buffer view, and the bits of a regular expression's flags. Read from the bytes Node's own
// `v8.serialize` writes (the tests hold the writer to them), shared by the writer and the reader.

export const WIRE_VERSION = 15
/** The oldest version `Deserializer#readHeader` accepts: an older stream is the legacy format, which Node refuses. */
export const OLDEST_VERSION = 13

/** The byte that starts a value, written as the character V8 documents it by. */
export const Tag = {
  version: 0xff,
  padding: 0x00,
  verifyObjectCount: 0x3f, // ?
  theHole: 0x2d, // -
  undefined: 0x5f, // _
  null: 0x30, // 0
  true: 0x54, // T
  false: 0x46, // F
  int32: 0x49, // I
  uint32: 0x55, // U
  double: 0x4e, // N
  bigInt: 0x5a, // Z
  utf8String: 0x53, // S
  oneByteString: 0x22, // "
  twoByteString: 0x63, // c
  objectReference: 0x5e, // ^
  beginObject: 0x6f, // o
  endObject: 0x7b, // {
  beginSparseArray: 0x61, // a
  endSparseArray: 0x40, // @
  beginDenseArray: 0x41, // A
  endDenseArray: 0x24, // $
  date: 0x44, // D
  trueObject: 0x79, // y
  falseObject: 0x78, // x
  numberObject: 0x6e, // n
  bigIntObject: 0x7a, // z
  stringObject: 0x73, // s
  regExp: 0x52, // R
  beginMap: 0x3b, // ;
  endMap: 0x3a, // :
  beginSet: 0x27, // '
  endSet: 0x2c, // ,
  arrayBuffer: 0x42, // B
  resizableArrayBuffer: 0x7e, // ~
  arrayBufferTransfer: 0x74, // t
  arrayBufferView: 0x56, // V
  sharedArrayBuffer: 0x75, // u
  hostObject: 0x5c, // \
  error: 0x72 // r
} as const

/** The sub-tags of an error: which prototype it has, then its message, stack and cause, then the end. */
export const ErrorTag = {
  evalError: 0x45, // E
  rangeError: 0x52, // R
  referenceError: 0x46, // F
  syntaxError: 0x53, // S
  typeError: 0x54, // T
  uriError: 0x55, // U
  message: 0x6d, // m
  cause: 0x63, // c
  stack: 0x73, // s
  end: 0x2e // .
} as const

/** The kind of an array buffer view, written after its buffer. */
export const ViewTag = {
  Int8Array: 0x62, // b
  Uint8Array: 0x42, // B
  Uint8ClampedArray: 0x43, // C
  Int16Array: 0x77, // w
  Uint16Array: 0x57, // W
  Int32Array: 0x64, // d
  Uint32Array: 0x44, // D
  Float16Array: 0x68, // h
  Float32Array: 0x66, // f
  Float64Array: 0x46, // F
  BigInt64Array: 0x71, // q
  BigUint64Array: 0x51, // Q
  DataView: 0x3f // ?
} as const

/** The flags of a view over a resizable buffer. */
export const ViewFlag = { lengthTracking: 1, backedByResizableBuffer: 2 } as const

/** A regular expression's flags as the bits V8 writes: `/a/dgimsuy` is 191 and `v` is 256. */
export const REGEXP_FLAG_BITS: ReadonlyArray<readonly [string, number]> = [
  ['g', 1], ['i', 2], ['m', 4], ['y', 8], ['u', 16], ['s', 32], ['d', 128], ['v', 256]
]

/** Node's words for a stream V8 cannot read, and for one whose version it does not know. */
export const DESERIALIZE_ERROR = 'Unable to deserialize cloned data.'
export const VERSION_ERROR = 'Unable to deserialize cloned data due to invalid or unsupported version.'
