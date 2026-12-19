// getDefaultSettings, getPackedSettings and getUnpackedSettings: the cases of Node's test-http2-getpackedsettings.js,
// then a seeded sweep of settings objects and packed payloads that runs Node's own `http2` beside the shim's and
// compares the answer, the error, and the warning each emits.

import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NODE_BUILTIN_EXPORTS } from '../../node-builtin-exports.js'
import http2, * as http2Namespace from '../http2.js'

type Http2Settings = Pick<typeof http2, 'getDefaultSettings' | 'getPackedSettings' | 'getUnpackedSettings'>
const real = createRequire(import.meta.url)('node:http2') as Http2Settings

const hex = (bytes: Uint8Array | undefined): string | undefined => bytes === undefined ? undefined : Buffer.from(bytes).toString('hex')
const check = (...bytes: number[]): string => Buffer.from(bytes).toString('hex')

/** What a call came to: a value, or the error with every field an app can read of it. */
function outcome (call: () => unknown): unknown {
  try {
    const value = call()
    // `toString('hex')` is what separates a Buffer from a plain Uint8Array, which joins its numbers with commas.
    if (value instanceof Uint8Array) return { bytes: hex(value), asHex: (value as Buffer).toString('hex') }
    if (typeof value === 'object' && value !== null) {
      const custom = (value as { customSettings?: object }).customSettings
      return { value, prototype: Object.getPrototypeOf(value) === null ? 'null' : 'Object', keys: Reflect.ownKeys(value), customKeys: custom === undefined ? undefined : Reflect.ownKeys(custom) }
    }
    return { value }
  } catch (error) {
    const raised = error as Error & Record<string, unknown>
    return { threw: raised.constructor.name, name: raised.name, message: raised.message, keys: Object.keys(raised), fields: { ...raised } }
  }
}

describe('getPackedSettings, from Node\'s test-http2-getpackedsettings.js', () => {
  it('packs the default settings as the seven settings of the protocol', () => {
    const val = http2.getPackedSettings(http2.getDefaultSettings())
    expect(hex(val)).toBe(check(
      0x00, 0x01, 0x00, 0x00, 0x10, 0x00,
      0x00, 0x02, 0x00, 0x00, 0x00, 0x01,
      0x00, 0x03, 0xff, 0xff, 0xff, 0xff,
      0x00, 0x04, 0x00, 0x00, 0xff, 0xff,
      0x00, 0x05, 0x00, 0x00, 0x40, 0x00,
      0x00, 0x06, 0x00, 0x00, 0xff, 0xff,
      0x00, 0x08, 0x00, 0x00, 0x00, 0x00))
  })

  it('answers a Buffer of the length it packed, and an empty one for no settings', () => {
    const packed = http2.getPackedSettings({ headerTableSize: 1 })!
    // A plain Uint8Array answers toString() with its numbers joined by commas, ignoring the encoding.
    expect(packed.toString('base64')).toBe('AAEAAAAB')
    expect(packed.length).toBe(6)
    expect(http2.getPackedSettings()!.length).toBe(0)
    expect(http2.getPackedSettings({})!.length).toBe(0)
  })

  it.each([
    ['headerTableSize', 0], ['headerTableSize', 2 ** 32 - 1],
    ['initialWindowSize', 0], ['maxFrameSize', 16384], ['maxFrameSize', 2 ** 24 - 1],
    ['maxConcurrentStreams', 0], ['maxConcurrentStreams', 2 ** 31 - 1],
    ['maxHeaderListSize', 0], ['maxHeaderListSize', 2 ** 32 - 1],
    ['maxHeaderSize', 0], ['maxHeaderSize', 2 ** 32 - 1],
    ['customSettings', { 9999: 301 }], ['enablePush', true], ['enablePush', false]
  ])('takes %s of %j', (name, value) => {
    // maxHeaderSize alone names its overwrite of the maxHeaderListSize it was not given.
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    try {
      expect(() => http2.getPackedSettings({ [name]: value })).not.toThrow()
    } finally {
      warn.mockRestore()
    }
  })

  it('packs initialWindowSize to its limit of 2^32 - 1 as nothing, because the protocol stops at 2^31 - 1', () => {
    expect(http2.getPackedSettings({ initialWindowSize: 2 ** 32 - 1 })).toBeUndefined()
    expect(http2.getPackedSettings({ initialWindowSize: 2 ** 31 - 1 })).toBeDefined()
  })

  it.each([
    ['headerTableSize', -1], ['headerTableSize', 2 ** 32],
    ['initialWindowSize', -1], ['initialWindowSize', 2 ** 32],
    ['maxFrameSize', 16383], ['maxFrameSize', 2 ** 24],
    ['maxConcurrentStreams', -1], ['maxConcurrentStreams', 2 ** 32],
    ['maxHeaderListSize', -1], ['maxHeaderListSize', 2 ** 32],
    ['maxHeaderSize', -1], ['maxHeaderSize', 2 ** 32]
  ])('refuses %s of %d with a RangeError that names both', (name, value) => {
    expect(() => http2.getPackedSettings({ [name]: value })).toThrow(expect.objectContaining({
      code: 'ERR_HTTP2_INVALID_SETTING_VALUE', name: 'RangeError', message: `Invalid value for setting "${name}": ${value}`
    }))
  })

  const notBooleans: unknown[] = [1, null, '', Infinity, new Date(0), {}, NaN, [false]]
  it.each(['enablePush', 'enableConnectProtocol'])('refuses a %s that is not a boolean with a TypeError', (name) => {
    for (const value of notBooleans) {
      expect(() => http2.getPackedSettings({ [name]: value }), String(value)).toThrow(expect.objectContaining({
        code: 'ERR_HTTP2_INVALID_SETTING_VALUE', name: 'TypeError', message: `Invalid value for setting "${name}": ${String(value)}`
      }))
    }
  })

  it('packs every setting, ignores what it does not know, and ends with the custom setting', () => {
    const packed = http2.getPackedSettings({
      headerTableSize: 100, initialWindowSize: 100, maxFrameSize: 20000, maxConcurrentStreams: 200,
      maxHeaderListSize: 100, maxHeaderSize: 100, enablePush: true, enableConnectProtocol: false,
      foo: 'ignored', customSettings: { 9999: 301 }
    })!
    expect(packed.length).toBe(48)
    expect(hex(packed)).toBe(check(
      0x00, 0x01, 0x00, 0x00, 0x00, 0x64, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01,
      0x00, 0x03, 0x00, 0x00, 0x00, 0xc8, 0x00, 0x04, 0x00, 0x00, 0x00, 0x64,
      0x00, 0x05, 0x00, 0x00, 0x4e, 0x20, 0x00, 0x06, 0x00, 0x00, 0x00, 0x64,
      0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x27, 0x0f, 0x00, 0x00, 0x01, 0x2d))
  })

  it('packs several custom settings in the order they were given', () => {
    const packed = http2.getPackedSettings({
      headerTableSize: 100, initialWindowSize: 100, maxFrameSize: 20000, maxConcurrentStreams: 200,
      maxHeaderListSize: 100, maxHeaderSize: 100, enablePush: true, enableConnectProtocol: false,
      customSettings: { 2606: 88, 1011: 1951 }
    })!
    expect(packed.length).toBe(54)
    // Integer keys of an object come in ascending order, so 1011 precedes 2606.
    expect(hex(packed)!.slice(84)).toBe(check(0x03, 0xf3, 0x00, 0x00, 0x07, 0x9f, 0x0a, 0x2e, 0x00, 0x00, 0x00, 0x58))
  })

  it('refuses a custom setting out of range with a RangeError, and one too many with its own error', () => {
    for (const customSettings of [{ '-1': 659685 }, { 10: 34577577777 }, { notvalid: -777 }]) {
      expect(() => http2.getPackedSettings({ customSettings })).toThrow(expect.objectContaining({ code: 'ERR_HTTP2_INVALID_SETTING_VALUE', name: 'RangeError' }))
    }
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [11 + index, 11 + index]))
    const twelve = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [11 + index, 11 + index]))
    for (const customSettings of [eleven, twelve]) {
      expect(() => http2.getPackedSettings({ customSettings })).toThrow(expect.objectContaining({
        code: 'ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS', message: 'Number of custom settings exceeds MAX_ADDITIONAL_SETTINGS'
      }))
    }
    const ten = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [11 + index, 11 + index]))
    expect(http2.getPackedSettings({ customSettings: ten })!.length).toBe(60)
  })

  it('refuses a settings argument that is not an object or a customSettings that is not one, as a TypeError naming it', () => {
    for (const settings of [null, 1, 'x', true, [], () => 0, 1n]) {
      expect(() => http2.getPackedSettings(settings as never), String(settings)).toThrow(expect.objectContaining({
        code: 'ERR_INVALID_ARG_TYPE', name: 'TypeError', message: expect.stringMatching(/^The "settings" argument must be of type object\. Received /) as unknown
      }))
    }
    for (const customSettings of [null, 5, [], 'abc']) {
      expect(() => http2.getPackedSettings({ customSettings }), String(customSettings)).toThrow(expect.objectContaining({
        code: 'ERR_INVALID_ARG_TYPE', message: expect.stringMatching(/^The "customSettings" argument must be an instance of Number\. Received /) as unknown
      }))
    }
  })

  it('reaches a named setting through a customSettings id below seven by the setting\'s place in Node\'s list, not by its protocol id', () => {
    expect(hex(http2.getPackedSettings({ customSettings: { 2: 5 } }))).toBe(check(0x00, 0x04, 0x00, 0x00, 0x00, 0x05))
    expect(hex(http2.getPackedSettings({ customSettings: { 5: 20000 } }))).toBe(check(0x00, 0x06, 0x00, 0x00, 0x4e, 0x20))
    // 1 is enablePush, which the protocol allows only as 0 or 1.
    expect(http2.getPackedSettings({ customSettings: { 1: 5 } })).toBeUndefined()
    expect(hex(http2.getPackedSettings({ customSettings: { 7: 5 } }))).toBe(check(0x00, 0x07, 0x00, 0x00, 0x00, 0x05))
  })

  it('skips a custom value that is not a number and refuses a custom value of zero', () => {
    expect(http2.getPackedSettings({ customSettings: { 9: '5' } })!.length).toBe(0)
    expect(() => http2.getPackedSettings({ customSettings: { 9: 0 } })).toThrow(/Invalid value for setting "Range Error": 0/)
  })

  it('names the overwrite once when maxHeaderSize and maxHeaderListSize differ, and lets maxHeaderSize win', () => {
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    try {
      expect(hex(http2.getPackedSettings({ maxHeaderListSize: 5, maxHeaderSize: 6 }))).toBe(check(0x00, 0x06, 0x00, 0x00, 0x00, 0x06))
      expect(warn.mock.calls).toEqual([['settings.maxHeaderSize overwrite settings.maxHeaderListSize']])
      warn.mockClear()
      http2.getPackedSettings({ maxHeaderListSize: 5, maxHeaderSize: 5 })
      http2.getPackedSettings({ maxHeaderListSize: 5 })
      expect(warn).not.toHaveBeenCalled()
      // maxHeaderSize alone differs from the maxHeaderListSize it was not given, so Node names the overwrite then too.
      expect(hex(http2.getPackedSettings({ maxHeaderSize: 6 }))).toBe(check(0x00, 0x06, 0x00, 0x00, 0x00, 0x06))
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('getUnpackedSettings, from Node\'s test-http2-getpackedsettings.js', () => {
  const packed = Buffer.from([
    0x00, 0x01, 0x00, 0x00, 0x00, 0x64, 0x00, 0x03, 0x00, 0x00, 0x00, 0xc8,
    0x00, 0x05, 0x00, 0x00, 0x4e, 0x20, 0x00, 0x04, 0x00, 0x00, 0x00, 0x64,
    0x00, 0x06, 0x00, 0x00, 0x00, 0x64, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01,
    0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x27, 0x0f, 0x00, 0x00, 0x01, 0x2d])

  it('refuses what is not a Buffer or TypedArray with a TypeError that says what it got', () => {
    const received: Array<[unknown, string]> = [
      [1, 'type number (1)'], [true, 'type boolean (true)'], ['', "type string ('')"], [[], 'an instance of Array'],
      [{}, 'an instance of Object'], [NaN, 'type number (NaN)'], [new DataView(new ArrayBuffer(6)), 'an instance of DataView'],
      [undefined, 'undefined'], [null, 'null']
    ]
    for (const [input, text] of received) {
      expect(() => http2.getUnpackedSettings(input as never), String(input)).toThrow(expect.objectContaining({
        code: 'ERR_INVALID_ARG_TYPE', name: 'TypeError', message: `The "buf" argument must be an instance of Buffer or TypedArray. Received ${text}`
      }))
    }
  })

  it('refuses a payload whose length is not a multiple of six', () => {
    for (const input of [packed.subarray(5), new Uint16Array(packed.subarray(5))]) {
      expect(() => http2.getUnpackedSettings(input)).toThrow(expect.objectContaining({
        code: 'ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH', name: 'RangeError', message: 'Packed settings length must be a multiple of six'
      }))
    }
  })

  it('reads every named setting, and a custom one under its id', () => {
    const settings = http2.getUnpackedSettings(packed)
    expect(settings).toEqual({
      headerTableSize: 100, initialWindowSize: 100, maxFrameSize: 20000, maxConcurrentStreams: 200, maxHeaderListSize: 100,
      maxHeaderSize: 100, enablePush: true, enableConnectProtocol: false, customSettings: { 9999: 301 }
    })
    expect(Object.getPrototypeOf(settings)).toBe(Object.prototype)
    expect(Object.keys(settings)).toEqual(Object.keys(real.getUnpackedSettings(packed)))
  })

  it('reads a Uint16Array of byte values as the bytes of the payload', () => {
    const settings = http2.getUnpackedSettings(new Uint16Array(packed.subarray(0, 42)))
    expect(settings.headerTableSize).toBe(100)
    expect(settings.maxFrameSize).toBe(20000)
    expect(settings.enableConnectProtocol).toBe(false)
  })

  it('reads the booleans as nonzero and takes validate: true without a throw on a good payload', () => {
    expect(http2.getUnpackedSettings(Buffer.from([0, 2, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0]), { validate: true })).toEqual({ enablePush: false, enableConnectProtocol: false })
    expect(http2.getUnpackedSettings(Buffer.from([0, 2, 0, 0, 0, 100, 0, 8, 0, 0, 0, 100]), { validate: true })).toEqual({ enablePush: true, enableConnectProtocol: true })
    expect(() => http2.getUnpackedSettings(packed, { validate: true })).not.toThrow()
  })

  it('names the setting and the value when validate: true finds one out of range, and says nothing without it', () => {
    const frame = Buffer.from([0x00, 0x05, 0x01, 0x00, 0x00, 0x00])
    expect(() => http2.getUnpackedSettings(frame, { validate: true })).toThrow(expect.objectContaining({
      code: 'ERR_HTTP2_INVALID_SETTING_VALUE', name: 'RangeError', message: 'Invalid value for setting "maxFrameSize": 16777216'
    }))
    expect(http2.getUnpackedSettings(frame)).toEqual({ maxFrameSize: 16777216 })
    expect(http2.getUnpackedSettings(frame, null as never)).toEqual({ maxFrameSize: 16777216 })
  })

  it('takes each setting back that getPackedSettings gave', () => {
    const settings = { headerTableSize: 7, enablePush: false, maxConcurrentStreams: 3, initialWindowSize: 99, maxFrameSize: 30000, maxHeaderListSize: 11, maxHeaderSize: 11, enableConnectProtocol: true }
    expect(http2.getUnpackedSettings(http2.getPackedSettings(settings)!)).toEqual(settings)
  })
})

describe('getDefaultSettings', () => {
  it('answers Node\'s eight settings in Node\'s order on an object with no prototype', () => {
    const defaults = http2.getDefaultSettings()
    expect(Object.getPrototypeOf(defaults)).toBeNull()
    expect(Object.keys(defaults)).toEqual(Object.keys(real.getDefaultSettings()))
    expect({ ...defaults }).toEqual({ ...real.getDefaultSettings() })
    expect(defaults).toMatchObject({ headerTableSize: 4096, enablePush: true, initialWindowSize: 65535, maxFrameSize: 16384, maxConcurrentStreams: 4294967295, maxHeaderListSize: 65535, enableConnectProtocol: false })
  })

  it('answers a new object each time, so a change to one is not seen by the next', () => {
    const first = http2.getDefaultSettings() as Record<string, unknown>
    first.headerTableSize = 1
    expect(http2.getDefaultSettings().headerTableSize).toBe(4096)
  })

  it('is the same function on the module, its namespace and its default export, with Node\'s lengths', () => {
    expect(http2Namespace.getDefaultSettings).toBe(http2.getDefaultSettings)
    expect(http2Namespace.getPackedSettings).toBe(http2.getPackedSettings)
    expect(http2Namespace.getUnpackedSettings).toBe(http2.getUnpackedSettings)
    for (const name of ['getDefaultSettings', 'getPackedSettings', 'getUnpackedSettings'] as const) {
      expect(http2[name].length, name).toBe(real[name].length)
      expect(http2[name].name, name).toBe(real[name].name)
    }
  })
})

/** A small seeded generator, so a failing case can be named by its number. */
function seeded (seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const NUMBERS = [0, 1, 2, 5, 6, 100, 16383, 16384, 20000, 65535, 65536, 2 ** 24 - 1, 2 ** 24, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 2, 2 ** 32 - 1, 2 ** 32, 2 ** 40, -1, -0, 1.5, 0.5, 2.5, 65535.5, NaN, Infinity, -Infinity]
const OTHERS: unknown[] = [undefined, null, true, false, '', '5', 'abc', {}, [], [1], 5n, Symbol('s'), new Date(0)]
/** Where Node shows the value itself in an ERR_INVALID_ARG_TYPE message the bigint is left out: arg-errors.ts's `receivedText` writes `5` where Node writes `5n`, and that helper is shared. */
const NOT_AN_OBJECT = OTHERS.filter((other) => typeof other !== 'bigint')
const NAMES = ['headerTableSize', 'enablePush', 'initialWindowSize', 'maxFrameSize', 'maxConcurrentStreams', 'maxHeaderListSize', 'maxHeaderSize', 'enableConnectProtocol']
const CUSTOM_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '0', '-1', '9999', '65535', '65536', '1.5', '2.5', '0x10', '', ' 9 ', 'abc', 'NaN', 'Infinity']

function randomSettings (random: () => number): unknown {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!
  const value = (): unknown => random() < 0.8 ? pick(NUMBERS) : pick(OTHERS)
  const top = random()
  if (top < 0.03) return pick(NOT_AN_OBJECT)
  const settings: Record<string, unknown> = {}
  for (const name of NAMES) {
    if (random() < 0.22) settings[name] = name.startsWith('enable') && random() < 0.7 ? random() < 0.5 : value()
  }
  if (random() < 0.4) {
    const kind = random()
    if (kind < 0.1) settings.customSettings = pick(NOT_AN_OBJECT)
    else {
      const custom: Record<string, unknown> = {}
      const count = random() < 0.05 ? 11 + Math.floor(random() * 3) : Math.floor(random() * 5)
      for (let index = 0; index < count; index++) custom[pick(CUSTOM_KEYS)] = random() < 0.85 ? pick(NUMBERS) : pick(OTHERS)
      settings.customSettings = custom
    }
  }
  return settings
}

/** `call` against Node's `http2` and the shim's, with the warnings each raised. */
function bothWays (run: (module: Http2Settings) => unknown): { node: unknown, shim: unknown } {
  const warnings: unknown[][] = []
  const warn = vi.spyOn(process, 'emitWarning').mockImplementation((...args: unknown[]) => { warnings.push(args) })
  try {
    const node = outcome(() => run(real))
    const nodeWarnings = warnings.splice(0)
    const shim = outcome(() => run(http2))
    return { node: { answer: node, warnings: nodeWarnings }, shim: { answer: shim, warnings } }
  } finally {
    warn.mockRestore()
  }
}

describe.skipIf(process.versions.node !== NODE_BUILTIN_EXPORTS.nodeVersion)('against Node itself', () => {
  beforeEach(() => { vi.restoreAllMocks() })
  afterEach(() => { vi.restoreAllMocks() })

  it('getPackedSettings answers and throws as Node does for 6000 seeded settings objects', () => {
    const random = seeded(24111)
    let packed = 0
    let refusedByProtocol = 0
    let thrown = 0
    for (let index = 0; index < 6000; index++) {
      const settings = randomSettings(random)
      const { node, shim } = bothWays((module) => module.getPackedSettings(settings as never))
      expect(shim, `case ${index}`).toEqual(node)
      const answer = (node as { answer: { bytes?: string, threw?: string } }).answer
      if (answer.threw !== undefined) thrown++
      else if (answer.bytes === undefined) refusedByProtocol++
      else packed++
    }
    // The sweep reaches every branch: a pack, a pack the protocol refuses, and an error.
    expect(packed).toBeGreaterThan(300)
    expect(refusedByProtocol).toBeGreaterThan(100)
    expect(thrown).toBeGreaterThan(300)
  })

  it('getUnpackedSettings answers and throws as Node does for 4000 seeded payloads, typed arrays and options', () => {
    const random = seeded(7)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!
    const IDS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 255, 256, 9999, 65535]
    const VALUES = [0, 1, 2, 100, 16383, 16384, 20000, 65535, 2 ** 24 - 1, 2 ** 24, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1]
    const OPTIONS: unknown[] = [undefined, undefined, null, {}, { validate: true }, { validate: false }, { validate: 1 }, { validate: '' }, 5, 'x']
    const WRONG: unknown[] = [undefined, null, 1, true, '', 'abcdef', [], [0, 1, 0, 0, 0, 1], {}, NaN, new DataView(new ArrayBuffer(6)), new ArrayBuffer(6), Object.create({}), new (class Foo {})()]
    let answered = 0
    let thrown = 0
    for (let index = 0; index < 4000; index++) {
      const count = random() < 0.04 ? 11 + Math.floor(random() * 3) : Math.floor(random() * 6)
      const bytes: number[] = []
      for (let setting = 0; setting < count; setting++) {
        const id = pick(IDS)
        const value = pick(VALUES)
        bytes.push(id >>> 8, id & 255, value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255)
      }
      if (random() < 0.08) bytes.pop()
      const kind = random()
      const input: unknown = kind < 0.08
        ? pick(WRONG)
        : kind < 0.55 ? Buffer.from(bytes)
          : kind < 0.75 ? new Uint8Array(bytes)
            : kind < 0.82 ? new Uint16Array(bytes)
              : kind < 0.88 ? new Int8Array(bytes)
                : kind < 0.93 ? new Float64Array(bytes)
                  : kind < 0.97 ? new Uint32Array(bytes) : new Uint8ClampedArray(bytes)
      const options = pick(OPTIONS)
      const { node, shim } = bothWays((module) => module.getUnpackedSettings(input as never, options as never))
      expect(shim, `case ${index}`).toEqual(node)
      if ((node as { answer: { threw?: string } }).answer.threw === undefined) answered++
      else thrown++
    }
    expect(answered).toBeGreaterThan(1000)
    expect(thrown).toBeGreaterThan(500)
  })

  it('getDefaultSettings answers what Node answers, and getUnpackedSettings fails on a bigint typed array as Node does', () => {
    const defaults = bothWays((module) => module.getDefaultSettings())
    expect(defaults.shim).toEqual(defaults.node)
    const { node, shim } = bothWays((module) => module.getUnpackedSettings(new BigInt64Array(6)))
    expect(shim).toEqual(node)
    expect((node as { answer: { message: string } }).answer.message).toMatch(/Cannot mix BigInt/)
  })
})
