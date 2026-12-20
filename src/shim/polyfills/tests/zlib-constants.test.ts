// `zlib.constants` and the flat aliases of its names on the module object, held to the Node 24.11.1 they were read
// from: the names in Node's order, every value, and the attributes of the table and of each name.

import { describe, expect, it } from 'vitest'
import nodeZlib from 'node:zlib'
import * as shimZlib from '../zlib.js'
import shim from '../zlib.js'
import { NODE_BUILTIN_EXPORTS } from '../../node-builtin-exports.js'
import { ZLIB_CONSTANTS } from '../zlib-constants.js'

/** The table's own keys in order, each with its attributes and value: everything an app can observe of it. */
function shapeOf (table: object): unknown {
  return {
    prototype: Object.getPrototypeOf(table) === null ? 'null' : 'other',
    extensible: Object.isExtensible(table),
    properties: Object.entries(Object.getOwnPropertyDescriptors(table)).map(([name, descriptor]) => [
      name, { writable: descriptor.writable, enumerable: descriptor.enumerable, configurable: descriptor.configurable }, descriptor.value
    ])
  }
}

const sameNode = process.versions.node === NODE_BUILTIN_EXPORTS.nodeVersion
const table = shimZlib.constants as Record<string, number>
const attributes = { writable: false, enumerable: true, configurable: false }

describe('zlib.constants', () => {
  it.skipIf(!sameNode)('is the table of the Node it was read from, name for name, value for value and attribute for attribute', () => {
    expect(shapeOf(shimZlib.constants)).toEqual(shapeOf(nodeZlib.constants))
    expect(Object.keys(shimZlib.constants)).toEqual(Object.keys(nodeZlib.constants))
  })

  it('has the names and values of the data it was built from, in order', () => {
    expect(Object.keys(table)).toEqual(Object.keys(ZLIB_CONSTANTS))
    expect(Object.keys(table)).toHaveLength(170)
    expect(table.Z_BEST_COMPRESSION).toBe(9)
    expect(table.Z_DEFAULT_COMPRESSION).toBe(-1)
    expect(table.Z_SYNC_FLUSH).toBe(2)
    expect(table.Z_MAX_CHUNK).toBe(Infinity)
    expect(table.Z_DEFAULT_CHUNK).toBe(16384)
    expect(table.BROTLI_MAX_QUALITY).toBe(11)
    expect(table.BROTLI_DECODER_ERROR_UNREACHABLE).toBe(-31)
    expect(table.ZSTD_c_compressionLevel).toBe(100)
    expect(table.ZSTD_CLEVEL_DEFAULT).toBe(3)
    expect(table.ZSTD_COMPRESS).toBe(10)
    expect(table.ZSTD_DECOMPRESS).toBe(11)
  })

  it('has no prototype, is not sealed, and holds every name read-only, enumerable and permanent', () => {
    expect(Object.getPrototypeOf(table)).toBeNull()
    expect(Object.isExtensible(table)).toBe(true)
    expect(Object.isSealed(table)).toBe(false)
    expect(Object.isFrozen(table)).toBe(false)
    for (const name of Object.keys(table)) {
      const { value, ...own } = Object.getOwnPropertyDescriptor(table, name) as PropertyDescriptor
      expect([name, own]).toEqual([name, attributes])
      expect(typeof value).toBe('number')
    }
  })

  it('refuses a write, a delete and a redefinition of a name, and takes a new one', () => {
    expect(() => { table.Z_OK = 5 }).toThrow(TypeError)
    expect(() => { delete table.Z_OK }).toThrow(TypeError)
    expect(() => Object.defineProperty(table, 'Z_OK', { value: 5 })).toThrow(TypeError)
    expect(table.Z_OK).toBe(0)
    try {
      table.added = 1
      expect(table.added).toBe(1)
    } finally {
      delete table.added
    }
  })

  it('is the one table whether it is imported by name or read off the default export', () => {
    expect(shim.constants).toBe(shimZlib.constants)
    const { value, ...own } = Object.getOwnPropertyDescriptor(shim, 'constants') as PropertyDescriptor
    expect(value).toBe(shimZlib.constants)
    expect(own).toEqual(attributes)
    expect(Object.keys(shim)).toContain('constants')
    expect(() => { (shim as { constants: unknown }).constants = {} }).toThrow(TypeError)
  })
})

describe('the flat aliases of the constants on the module object', () => {
  const flat = Object.keys(ZLIB_CONSTANTS).filter((name) => !name.startsWith('BROTLI'))

  it('are every name but the Brotli ones, each read-only, permanent and hidden from enumeration', () => {
    expect(flat).toHaveLength(107)
    for (const name of flat) {
      expect([name, Object.getOwnPropertyDescriptor(shim, name)]).toEqual([name, { value: table[name], writable: false, enumerable: false, configurable: false }])
    }
    // The package's own `Z_*` constants and its `Zlib` binding are not enumerable on the module; `ZstdCompress` and `ZstdDecompress` are Node's classes and are.
    expect(Object.keys(shim).filter((name) => /^Z_|^Zlib$|^[A-Z]+$/.test(name))).toEqual([])
    expect(Object.getOwnPropertyNames(shim).filter((name) => name.startsWith('BROTLI'))).toEqual([])
  })

  it.skipIf(!sameNode)('are those Node has, with its attributes, and Node has no others of these kinds', () => {
    for (const name of flat) expect([name, Object.getOwnPropertyDescriptor(shim, name)]).toEqual([name, Object.getOwnPropertyDescriptor(nodeZlib, name)])
    const flatOfNode = Object.getOwnPropertyNames(nodeZlib).filter((name) => /^(Z_|ZLIB_|ZSTD_)/.test(name) || (/^[A-Z]+$/.test(name)))
    const flatOfShim = Object.getOwnPropertyNames(shim).filter((name) => /^(Z_|ZLIB_|ZSTD_)/.test(name) || (/^[A-Z]+$/.test(name)))
    expect(flatOfShim.sort()).toEqual(flatOfNode.sort())
  })

  it('are not the package\'s own: its Z_TREES, Z_BINARY, Z_TEXT, Z_UNKNOWN, Z_DEFLATED and Zlib are not on the module', () => {
    for (const name of ['Z_TREES', 'Z_BINARY', 'Z_TEXT', 'Z_UNKNOWN', 'Z_DEFLATED', 'Zlib']) expect([name, Object.hasOwn(shim, name)]).toEqual([name, false])
  })

  it('still serve the options the package reads them for', () => {
    const packed = shim.gzipSync('a response large enough to be compressed '.repeat(40), { level: shim.Z_BEST_COMPRESSION })
    expect(String(shim.gunzipSync(packed)).length).toBe(40 * 'a response large enough to be compressed '.length)
    expect(shim.Z_SYNC_FLUSH).toBe(table.Z_SYNC_FLUSH)
  })
})
