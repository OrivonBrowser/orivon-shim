// A library rewritten so that its own calls of a function it exports go where the loader says, as on Linux, where the first
// definition of a name wins and a library's own is one of several. The compiler calls such a function directly, so each named
// one becomes a call through a table of the module's own, which the dynamic linker fills (guest/dynamic/linker.ts); what it was
// stands after the module's other functions and is what the module exports by that name. Only names that another module defines
// are given: every other library stays as it came.

import { withoutPlaces } from './code-metadata.js'
import { INTERPOSED_SECTION, Reader } from './module-info.js'
import { constant, HEADER_BYTES, importedFunctions, joined, leb, SECTION, type Section, sections, Unknown } from './wasm-code.js'

/** The table's export. */
export const INTERPOSED = '__orivon_interposed'

const LOCAL_GET = 0x20
const CALL_INDIRECT = 0x11
const END = 0x0b
const FUNCREF = 0x70
const FUNCTION_KIND = 0
const TABLE_KIND = 1
/** The order the sections stand in: a table comes before each of these. */
const AFTER_TABLES: ReadonlySet<number> = new Set([SECTION.MEMORY, SECTION.TAG, SECTION.GLOBAL, SECTION.EXPORT, SECTION.START, SECTION.ELEMENT, SECTION.DATA_COUNT, SECTION.CODE, SECTION.DATA])

const named = (text: string): number[] => {
  const encoded = new TextEncoder().encode(text)
  return [...leb(encoded.length), ...encoded]
}
const section = (id: number, body: Uint8Array): Uint8Array => joined([[id, ...leb(body.length)], body])

/** How many parameters each type has. */
function parameters (bytes: Uint8Array, types: Section): number[] {
  const reader = new Reader(bytes, types.body, types.end)
  return reader.list(() => {
    if (reader.byte() !== 0x60) throw new Unknown()
    const count = reader.list(() => reader.value()).length
    reader.list(() => reader.value())
    return count
  })
}

/** `names` are functions the module exports and defines. The same bytes where there are none. */
export function interposable (bytes: Uint8Array, names: readonly string[]): Uint8Array {
  const all = withoutPlaces(bytes, sections(bytes))
  const find = (id: number): Section => {
    const found = all.find((entry) => entry.id === id)
    if (found === undefined) throw new Unknown()
    return found
  }
  if (names.length === 0) return bytes
  const [types, functions, exports, code] = [find(SECTION.TYPE), find(SECTION.FUNCTION), find(SECTION.EXPORT), find(SECTION.CODE)]
  const importSection = all.find((entry) => entry.id === SECTION.IMPORT)
  const tableSection = all.find((entry) => entry.id === SECTION.TABLE)
  const imported = importedFunctions(bytes, importSection)
  const counts = parameters(bytes, types)
  const list = new Reader(bytes, functions.body, functions.end)
  const typeOf = list.list(() => list.unsigned())

  const wanted = new Set(names)
  const exportReader = new Reader(bytes, exports.body, exports.end)
  const entries = exportReader.list(() => ({ name: exportReader.name(), kind: exportReader.byte(), index: exportReader.unsigned() }))
  /** Which entry of the table each rewritten function calls; two names of one function are one. */
  const entryOf = new Map<number, number>()
  const order: string[] = []
  for (const { name, kind, index } of entries) {
    if (kind !== FUNCTION_KIND || !wanted.has(name) || index < imported || entryOf.has(index)) continue
    entryOf.set(index, order.push(name) - 1)
  }
  if (order.length === 0) return bytes

  let tables = tableSection === undefined ? 0 : new Reader(bytes, tableSection.body, tableSection.end).unsigned()
  if (importSection !== undefined) tables += importedTables(bytes, importSection)
  const first = imported + typeOf.length
  /** Where each one's own code now is. */
  const moved = new Map([...entryOf].map(([index, entry]) => [index, first + entry]))

  const reader = new Reader(bytes, code.body, code.end)
  const count = reader.unsigned()
  const bodies: Array<Uint8Array | readonly number[]> = []
  const own: Uint8Array[] = Array.from({ length: order.length })
  let copied = reader.at
  for (let index = 0; index < count; index++) {
    const start = reader.at
    const size = reader.unsigned()
    reader.at += size
    if (reader.at > code.end) throw new Unknown()
    const entry = entryOf.get(imported + index)
    if (entry === undefined) continue
    bodies.push(bytes.subarray(copied, start))
    copied = reader.at
    own[entry] = bytes.subarray(start, reader.at)
    const type = typeOf[index] as number
    const gets = Array.from({ length: counts[type] as number }, (_, local) => [LOCAL_GET, ...leb(local)]).flat()
    const body = [0, ...gets, 0x41, ...constant(entry), CALL_INDIRECT, ...leb(type), ...leb(tables), END]
    bodies.push([...leb(body.length), ...body])
  }
  bodies.push(bytes.subarray(copied, code.end))

  const table = [FUNCREF, 0, ...leb(order.length)]
  const newTables = tableSection === undefined
    ? section(SECTION.TABLE, joined([[1], table]))
    : section(SECTION.TABLE, joined([leb(new Reader(bytes, tableSection.body, tableSection.end).unsigned() + 1), afterCount(bytes, tableSection), table]))
  const replaced = new Map<Section, Uint8Array>([
    [functions, section(SECTION.FUNCTION, joined([leb(typeOf.length + order.length), afterCount(bytes, functions), ...[...entryOf.keys()].map((index) => leb(typeOf[index - imported] as number))]))],
    [exports, section(SECTION.EXPORT, joined([
      leb(entries.length + 1),
      ...entries.map(({ name, kind, index }) => [...named(name), kind, ...leb(kind === FUNCTION_KIND ? moved.get(index) ?? index : index)]),
      [...named(INTERPOSED), TABLE_KIND, ...leb(tables)]
    ]))],
    [code, section(SECTION.CODE, joined([leb(count + order.length), ...bodies, ...own]))]
  ])
  if (tableSection !== undefined) replaced.set(tableSection, newTables)
  const out: Uint8Array[] = [bytes.subarray(0, HEADER_BYTES)]
  let placed = tableSection !== undefined
  for (const entry of all) {
    if (!placed && AFTER_TABLES.has(entry.id)) { placed = true; out.push(newTables) }
    out.push(replaced.get(entry) ?? bytes.subarray(entry.start, entry.end))
  }
  out.push(section(SECTION.CUSTOM, joined([named(INTERPOSED_SECTION), leb(order.length), ...order.map(named)])))
  return joined(out)
}

/** A counted section's entries, without their number. */
function afterCount (bytes: Uint8Array, found: Section): Uint8Array {
  const reader = new Reader(bytes, found.body, found.end)
  reader.unsigned()
  return bytes.subarray(reader.at, found.end)
}

function importedTables (bytes: Uint8Array, found: Section): number {
  const reader = new Reader(bytes, found.body, found.end)
  let tables = 0
  reader.list(() => {
    reader.name()
    reader.name()
    const kind = reader.byte()
    if (kind === FUNCTION_KIND) reader.unsigned()
    else if (kind === TABLE_KIND) { reader.value(); reader.limits(); tables++ } else if (kind === 2) reader.limits()
    else if (kind === 3) { reader.value(); reader.byte() } else if (kind === 4) { reader.byte(); reader.unsigned() } else throw new Unknown()
  })
  return tables
}
