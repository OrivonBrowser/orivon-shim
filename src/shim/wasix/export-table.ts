// The functions a program exports, held in one table of its own. The toolchain exports every function a program does not keep to its
// file, tens of thousands in a large one, and an engine makes a JavaScript function of each export as it instantiates, in every
// thread: 2 to 3 microseconds each. Of what stands in a table it makes one when it is asked for. So the module that is compiled
// exports the table, the names stay in the module's info, and `named` gives an instance its exports back, each found when it is read.

import type { ExportInfo, ModuleInfo } from './module-info.js'
import { MalformedModule, Reader } from './module-info.js'
import { constant, extended, HEADER_BYTES, joined, leb, SECTION, type Section, sections, Unknown } from './wasm-code.js'

const TABLE = '__orivon_exports'
/** With fewer the engine is as fast. */
const WORTH = 256
const FUNCREF = 0x70
const END = 0x0b
/** The order the sections that may be missing stand in: each before the first of these that is there. */
const AFTER_TABLES: ReadonlySet<number> = new Set([SECTION.MEMORY, SECTION.TAG, SECTION.GLOBAL, SECTION.EXPORT, SECTION.START, SECTION.ELEMENT, SECTION.DATA_COUNT, SECTION.CODE, SECTION.DATA])
const AFTER_ELEMENTS: ReadonlySet<number> = new Set([SECTION.DATA_COUNT, SECTION.CODE, SECTION.DATA])

/** What the host itself reads by name stays an export, there or not: the toolchain's names, and few more. C++ writes its own as `_Z`. */
const stays = (name: string): boolean => (name.startsWith('_') && !name.startsWith('_Z')) || /^(asyncify_|wasi_|malloc$|free$|memory$)/.test(name)
const moves = (entry: ExportInfo): boolean => entry.kind === 'function' && !stays(entry.name)

const named = (text: string): number[] => {
  const encoded = new TextEncoder().encode(text)
  return [...leb(encoded.length), ...encoded]
}
const section = (id: number, body: Uint8Array): Uint8Array => joined([[id, ...leb(body.length)], body])

/** `bytes` with its functions exported by one table, `info` what is known of it; the same bytes where they are few. */
export function exportByTable (bytes: Uint8Array, info: ModuleInfo): Uint8Array {
  const moved = info.exports.filter(moves)
  if (moved.length < WORTH) return bytes
  try {
    const all = sections(bytes)
    const find = (id: number): Section | undefined => all.find((entry) => entry.id === id)
    const [exports, tables, elements] = [find(SECTION.EXPORT), find(SECTION.TABLE), find(SECTION.ELEMENT)]
    if (exports === undefined) return bytes
    const own = tables === undefined ? 0 : new Reader(bytes, tables.body, tables.end).unsigned()
    const index = info.imports.filter((entry) => entry.kind === 'table').length + own
    const reader = new Reader(bytes, exports.body, exports.end)
    const kept: Uint8Array[] = []
    for (let left = reader.unsigned(), at = 0; left > 0; left--, at++) {
      const from = reader.at
      reader.skipName()
      reader.byte()
      reader.unsigned()
      if (!moves(info.exports[at] as ExportInfo)) kept.push(bytes.subarray(from, reader.at))
    }
    const table = [FUNCREF, 1, ...leb(moved.length), ...leb(moved.length)]
    // An active segment that names its table, of functions by their number.
    const segment = joined([[2, ...leb(index), 0x41, ...constant(0), END, 0], leb(moved.length), ...moved.map((entry) => leb(entry.index))])
    const added = (id: number, found: Section | undefined, item: Uint8Array | readonly number[]): Uint8Array =>
      found === undefined ? section(id, joined([[1], item])) : extended(bytes, found, [item])
    const replaced = new Map<number, Uint8Array>([
      [SECTION.TABLE, added(SECTION.TABLE, tables, table)],
      [SECTION.EXPORT, section(SECTION.EXPORT, joined([leb(kept.length + 1), ...kept, [...named(TABLE), 1, ...leb(index)]]))],
      [SECTION.ELEMENT, added(SECTION.ELEMENT, elements, segment)]
    ])
    const out: Uint8Array[] = [bytes.subarray(0, HEADER_BYTES)]
    for (const entry of all) {
      if (tables === undefined && replaced.has(SECTION.TABLE) && AFTER_TABLES.has(entry.id)) { out.push(replaced.get(SECTION.TABLE)!); replaced.delete(SECTION.TABLE) }
      if (elements === undefined && replaced.has(SECTION.ELEMENT) && AFTER_ELEMENTS.has(entry.id)) { out.push(replaced.get(SECTION.ELEMENT)!); replaced.delete(SECTION.ELEMENT) }
      out.push(entry.id === SECTION.CUSTOM ? bytes.subarray(entry.start, entry.end) : replaced.get(entry.id) ?? bytes.subarray(entry.start, entry.end))
    }
    return joined(out)
  } catch (error) {
    if (error instanceof Unknown || error instanceof MalformedModule) return bytes
    throw error
  }
}

const places = new WeakMap<ModuleInfo, ReadonlyMap<string, number>>()

/** Where each moved function stands. Made for the first name that is asked for: most threads ask none. */
function placesOf (info: ModuleInfo): ReadonlyMap<string, number> {
  let found = places.get(info)
  if (found === undefined) places.set(info, found = new Map(info.exports.filter(moves).map((entry, at) => [entry.name, at])))
  return found
}

/** `instance` with all its exports under their names: itself where none were moved. `info` is what `exportByTable` was given. */
export function withNames (instance: WebAssembly.Instance, info: ModuleInfo): WebAssembly.Instance {
  const { exports } = instance
  const table = exports[TABLE] as WebAssembly.Table | undefined
  if (table === undefined) return instance
  const read = (name: string | symbol): unknown => {
    if (typeof name !== 'string') return undefined
    const own = exports[name]
    if (own !== undefined || stays(name)) return own
    const at = placesOf(info).get(name)
    return at === undefined ? undefined : table.get(at)
  }
  const all = new Proxy(Object.create(null) as WebAssembly.Exports, {
    get: (_, name) => read(name),
    has: (_, name) => read(name) !== undefined,
    ownKeys: () => [...Object.keys(exports), ...placesOf(info).keys()],
    getOwnPropertyDescriptor: (_, name) => {
      const value = read(name)
      return value === undefined ? undefined : { value, enumerable: true, configurable: true, writable: false }
    }
  })
  return { exports: all } as WebAssembly.Instance
}
