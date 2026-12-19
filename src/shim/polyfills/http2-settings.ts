// The three pure functions of `http2` that deal in SETTINGS frames: `getDefaultSettings`, `getPackedSettings` and
// `getUnpackedSettings`, with Node's validation, errors and quirks. Node keeps the settings in a `Uint32Array` that the
// native HTTP/2 library packs, so the same array is kept here and the pack applies the library's own checks, which is
// why a value that passes the range checks (`initialWindowSize` above 2^31 - 1, an `enablePush` of 5 reached through
// `customSettings`) still packs to `undefined`, as it does in Node.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'

type Settings = Record<string, unknown>

const MAX_ADDITIONAL_SETTINGS = 10
const MAX_INT = 2 ** 32 - 1
const MAX_STREAMS = 2 ** 32 - 1
const MAX_FRAME_SIZE = 2 ** 24 - 1
const MIN_FRAME_SIZE = 2 ** 14
const MAX_WINDOW_SIZE = 2 ** 31 - 1

// Where each named setting sits in Node's settings array. The same numbers are what a `customSettings` id of 1 to 6
// reaches (Node tests the id against the position, not against the setting's own id: an id of 2 sets the initial window
// size), so they are kept apart from the ids below.
const POSITION_HEADER_TABLE_SIZE = 0
const POSITION_ENABLE_PUSH = 1
const POSITION_INITIAL_WINDOW_SIZE = 2
const POSITION_MAX_FRAME_SIZE = 3
const POSITION_MAX_CONCURRENT_STREAMS = 4
const POSITION_MAX_HEADER_LIST_SIZE = 5
const POSITION_ENABLE_CONNECT_PROTOCOL = 6
const POSITION_FLAGS = 7

// The settings identifiers of RFC 9113 (and RFC 8441, RFC 9218).
const ID_HEADER_TABLE_SIZE = 1
const ID_ENABLE_PUSH = 2
const ID_MAX_CONCURRENT_STREAMS = 3
const ID_INITIAL_WINDOW_SIZE = 4
const ID_MAX_FRAME_SIZE = 5
const ID_MAX_HEADER_LIST_SIZE = 6
const ID_ENABLE_CONNECT_PROTOCOL = 8
const ID_NO_RFC7540_PRIORITIES = 9

/** The order the native library writes the named settings in, before the custom ones. */
const PACK_ORDER: ReadonlyArray<readonly [position: number, id: number]> = [
  [POSITION_HEADER_TABLE_SIZE, ID_HEADER_TABLE_SIZE],
  [POSITION_ENABLE_PUSH, ID_ENABLE_PUSH],
  [POSITION_MAX_CONCURRENT_STREAMS, ID_MAX_CONCURRENT_STREAMS],
  [POSITION_INITIAL_WINDOW_SIZE, ID_INITIAL_WINDOW_SIZE],
  [POSITION_MAX_FRAME_SIZE, ID_MAX_FRAME_SIZE],
  [POSITION_MAX_HEADER_LIST_SIZE, ID_MAX_HEADER_LIST_SIZE],
  [POSITION_ENABLE_CONNECT_PROTOCOL, ID_ENABLE_CONNECT_PROTOCOL]
]

/** The flags word, the count of custom settings, then an id and a value for each of up to ten of them. */
const SETTINGS_LENGTH = POSITION_FLAGS + 1 + 1 + 2 * MAX_ADDITIONAL_SETTINGS

function invalidSettingValue (Ctor: typeof TypeError | typeof RangeError, name: string, actual: unknown, min?: number, max?: number): Error {
  // The template converts as Node's own does: a Symbol or a null-prototype object throws its TypeError from here.
  const error = codedError(Ctor, 'ERR_HTTP2_INVALID_SETTING_VALUE', `Invalid value for setting "${name}": ${actual as string}`)
  return Object.assign(error, { actual }, min === undefined ? {} : { min, max })
}

function tooManyCustomSettings (): Error {
  return codedError(Error, 'ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS', 'Number of custom settings exceeds MAX_ADDITIONAL_SETTINGS')
}

function assertIsObject (value: unknown, name: string, types: 'Object' | 'Number'): void {
  if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw invalidArgType(name, types === 'Object' ? 'of type object' : 'an instance of Number', value)
  }
}

function assertWithinRange (name: string, value: unknown, min: number, max: number): void {
  if (value !== undefined && (typeof value !== 'number' || value < min || value > max)) {
    throw invalidSettingValue(RangeError, name, value, min, max)
  }
}

/** Node's validation of a settings object: each named setting in range, the two booleans booleans, and at most ten custom settings in range. */
function validateSettings (settings: Settings | undefined): void {
  if (settings === undefined) return
  assertIsObject(settings.customSettings, 'customSettings', 'Number')
  if (settings.customSettings) {
    const entries = Object.entries(settings.customSettings as object)
    if (entries.length > MAX_ADDITIONAL_SETTINGS) throw tooManyCustomSettings()
    for (const [key, value] of entries) {
      assertWithinRange('customSettings:id', Number(key), 0, 0xffff)
      assertWithinRange('customSettings:value', Number(value), 0, MAX_INT)
    }
  }

  assertWithinRange('headerTableSize', settings.headerTableSize, 0, MAX_INT)
  assertWithinRange('initialWindowSize', settings.initialWindowSize, 0, MAX_INT)
  assertWithinRange('maxFrameSize', settings.maxFrameSize, MIN_FRAME_SIZE, MAX_FRAME_SIZE)
  assertWithinRange('maxConcurrentStreams', settings.maxConcurrentStreams, 0, MAX_STREAMS)
  assertWithinRange('maxHeaderListSize', settings.maxHeaderListSize, 0, MAX_INT)
  assertWithinRange('maxHeaderSize', settings.maxHeaderSize, 0, MAX_INT)
  if (settings.enablePush !== undefined && typeof settings.enablePush !== 'boolean') {
    throw invalidSettingValue(TypeError, 'enablePush', settings.enablePush)
  }
  if (settings.enableConnectProtocol !== undefined && typeof settings.enableConnectProtocol !== 'boolean') {
    throw invalidSettingValue(TypeError, 'enableConnectProtocol', settings.enableConnectProtocol)
  }
}

/** Writes a settings object into the array the way Node does, including what it does with a `customSettings` id below 7 and with a custom value that is not a number (it is skipped). */
function updateSettingsBuffer (settings: Settings, buffer: Uint32Array): void {
  let flags = 0
  let numCustomSettings = 0

  if (typeof settings.customSettings === 'object') {
    const customSettings = settings.customSettings as object
    for (const setting in customSettings) {
      const val = (customSettings as Settings)[setting]
      if (typeof val !== 'number') continue
      const nsetting = Number(setting)
      if (Number.isNaN(nsetting) || nsetting <= 0 || nsetting > 0xffff) throw invalidSettingValue(RangeError, 'Range Error', nsetting, 0, 0xffff)
      if (Number.isNaN(val) || val <= 0 || val > 0xffffffff) throw invalidSettingValue(RangeError, 'Range Error', val, 0, 0xffffffff)
      if (Number.isInteger(nsetting) && nsetting < POSITION_FLAGS) {
        flags |= 1 << nsetting
        buffer[nsetting] = val
        continue
      }
      let i = 0
      while (i < numCustomSettings) {
        if (buffer[POSITION_FLAGS + 1 + 2 * i + 1] === nsetting) {
          buffer[POSITION_FLAGS + 1 + 2 * i + 2] = val
          break
        }
        i++
      }
      if (i === numCustomSettings) {
        if (numCustomSettings === MAX_ADDITIONAL_SETTINGS) throw tooManyCustomSettings()
        buffer[POSITION_FLAGS + 1 + 2 * numCustomSettings + 1] = nsetting
        buffer[POSITION_FLAGS + 1 + 2 * numCustomSettings + 2] = val
        numCustomSettings++
      }
    }
  }
  buffer[POSITION_FLAGS + 1] = numCustomSettings

  if (typeof settings.headerTableSize === 'number') {
    flags |= 1 << POSITION_HEADER_TABLE_SIZE
    buffer[POSITION_HEADER_TABLE_SIZE] = settings.headerTableSize
  }
  if (typeof settings.maxConcurrentStreams === 'number') {
    flags |= 1 << POSITION_MAX_CONCURRENT_STREAMS
    buffer[POSITION_MAX_CONCURRENT_STREAMS] = settings.maxConcurrentStreams
  }
  if (typeof settings.initialWindowSize === 'number') {
    flags |= 1 << POSITION_INITIAL_WINDOW_SIZE
    buffer[POSITION_INITIAL_WINDOW_SIZE] = settings.initialWindowSize
  }
  if (typeof settings.maxFrameSize === 'number') {
    flags |= 1 << POSITION_MAX_FRAME_SIZE
    buffer[POSITION_MAX_FRAME_SIZE] = settings.maxFrameSize
  }
  if (typeof settings.maxHeaderListSize === 'number' || typeof settings.maxHeaderSize === 'number') {
    flags |= 1 << POSITION_MAX_HEADER_LIST_SIZE
    if (settings.maxHeaderSize !== undefined && settings.maxHeaderSize !== settings.maxHeaderListSize) {
      globalThis.process.emitWarning('settings.maxHeaderSize overwrite settings.maxHeaderListSize')
      buffer[POSITION_MAX_HEADER_LIST_SIZE] = settings.maxHeaderSize as number
    } else {
      buffer[POSITION_MAX_HEADER_LIST_SIZE] = settings.maxHeaderListSize as number
    }
  }
  if (typeof settings.enablePush === 'boolean') {
    flags |= 1 << POSITION_ENABLE_PUSH
    buffer[POSITION_ENABLE_PUSH] = Number(settings.enablePush)
  }
  if (typeof settings.enableConnectProtocol === 'boolean') {
    flags |= 1 << POSITION_ENABLE_CONNECT_PROTOCOL
    buffer[POSITION_ENABLE_CONNECT_PROTOCOL] = Number(settings.enableConnectProtocol)
  }

  buffer[POSITION_FLAGS] = flags
}

/** The HTTP/2 library's own check of a SETTINGS payload: a value its protocol forbids makes the pack fail. */
function allowedByProtocol (id: number, value: number): boolean {
  switch (id) {
    case ID_ENABLE_PUSH:
    case ID_ENABLE_CONNECT_PROTOCOL:
    case ID_NO_RFC7540_PRIORITIES:
      return value <= 1
    case ID_INITIAL_WINDOW_SIZE:
      return value <= MAX_WINDOW_SIZE
    case ID_MAX_FRAME_SIZE:
      return value >= MIN_FRAME_SIZE && value <= MAX_FRAME_SIZE
    default:
      return true
  }
}

/** The SETTINGS payload of what the array holds, six bytes a setting, or `undefined` when the protocol forbids one of the values. */
function packSettings (buffer: Uint32Array): Buffer | undefined {
  const flags = buffer[POSITION_FLAGS]!
  const entries: Array<readonly [id: number, value: number]> = []
  for (const [position, id] of PACK_ORDER) {
    if ((flags & (1 << position)) !== 0) entries.push([id, buffer[position]!])
  }
  const custom = buffer[POSITION_FLAGS + 1]!
  for (let i = 0; i < custom; i++) entries.push([buffer[POSITION_FLAGS + 2 + 2 * i]!, buffer[POSITION_FLAGS + 3 + 2 * i]!])
  if (!entries.every(([id, value]) => allowedByProtocol(id, value))) return undefined
  const payload = Buffer.alloc(entries.length * 6)
  entries.forEach(([id, value], index) => {
    payload.writeUInt16BE(id, index * 6)
    payload.writeUInt32BE(value, index * 6 + 2)
  })
  return payload
}

/** The settings a new HTTP/2 session starts from, as a null-prototype object with the keys in Node's order. */
export function getDefaultSettings (): Settings {
  return {
    __proto__: null,
    headerTableSize: 4096,
    enablePush: true,
    initialWindowSize: 65535,
    maxFrameSize: 16384,
    maxConcurrentStreams: 4294967295,
    maxHeaderSize: 65535,
    maxHeaderListSize: 65535,
    enableConnectProtocol: false
  }
}

/** The payload of a SETTINGS frame for `settings` (the bytes of an `HTTP2-Settings` header, before base64url). */
export function getPackedSettings (settings?: Settings): Buffer | undefined {
  assertIsObject(settings, 'settings', 'Object')
  validateSettings(settings)
  const buffer = new Uint32Array(SETTINGS_LENGTH)
  updateSettingsBuffer({ ...settings }, buffer)
  return packSettings(buffer)
}

/** The first of `buf`'s two bytes as the high byte of a 16-bit number, and the next four as one 32-bit number, by the arithmetic Node's `Buffer` reads use on any typed array. */
function readUInt16BE (buf: ArrayLike<number>, offset: number): number {
  return buf[offset]! * 2 ** 8 + buf[offset + 1]!
}

function readUInt32BE (buf: ArrayLike<number>, offset: number): number {
  return buf[offset]! * 2 ** 24 + buf[offset + 1]! * 2 ** 16 + buf[offset + 2]! * 2 ** 8 + buf[offset + 3]!
}

/** The settings a SETTINGS payload holds; with `{ validate: true }` they are checked as `getPackedSettings` checks its own. */
export function getUnpackedSettings (buf: ArrayBufferView & { length?: number }, options: { validate?: unknown } | null = {}): Settings {
  if (!ArrayBuffer.isView(buf) || buf.length === undefined) throw invalidArgType('buf', 'an instance of Buffer or TypedArray', buf)
  const bytes = buf as unknown as ArrayLike<number>
  if (bytes.length % 6 !== 0) {
    throw codedError(RangeError, 'ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH', 'Packed settings length must be a multiple of six')
  }
  const settings: Settings = {}
  let offset = 0
  while (offset < bytes.length) {
    const id = readUInt16BE(bytes, offset)
    offset += 2
    const value = readUInt32BE(bytes, offset)
    switch (id) {
      case ID_HEADER_TABLE_SIZE:
        settings.headerTableSize = value
        break
      case ID_ENABLE_PUSH:
        settings.enablePush = value !== 0
        break
      case ID_MAX_CONCURRENT_STREAMS:
        settings.maxConcurrentStreams = value
        break
      case ID_INITIAL_WINDOW_SIZE:
        settings.initialWindowSize = value
        break
      case ID_MAX_FRAME_SIZE:
        settings.maxFrameSize = value
        break
      case ID_MAX_HEADER_LIST_SIZE:
        settings.maxHeaderListSize = settings.maxHeaderSize = value
        break
      case ID_ENABLE_CONNECT_PROTOCOL:
        settings.enableConnectProtocol = value !== 0
        break
      default: {
        const custom = (settings.customSettings ??= {}) as Record<number, number>
        custom[id] = value
      }
    }
    offset += 4
  }

  if (options !== null && options !== undefined && options.validate) validateSettings(settings)

  return settings
}
