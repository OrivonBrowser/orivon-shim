// C lets a function be called through a pointer of another type, and wasm traps. A module is rewritten (casts-stubs.ts)
// so that each `call_indirect` of a table entry that has another type calls it as the type it has, with a missing argument 0, an extra one dropped, a missing result 0 and numbers converted as C converts
// them. A float given for an integer, or the reverse, where Linux reads another register, is converted too and said once.
// Each table slot's type is remembered in an array the module holds, so that a call of the right type costs a compare
// more than it did. The rewritten module exports CASTS_MARK, by which its libraries are rewritten too. A program whose
// environment has ORIVON_CALL_CASTS=0 is left as it came.

import { type FunctionType, type ModuleInfo, readModuleInfo, Reader } from './module-info.js'
import { candidates, type Choice, worthSaying } from './casts-choice.js'
import { resolveBody, typeOfBody } from './casts-late.js'
import { BYTES, type Cache, type Known, sayBody, site, slowStub } from './casts-stubs.js'
import { withoutPlaces } from './code-metadata.js'
import { tableTypes } from './casts-table.js'
import { ARRAY_TYPE, blockType, constant, extended, FUNC_TYPE, I32, importedFunctions, instruction, joined, leb, SECTION, type Section, sections, typeCount, Unknown } from './wasm-code.js'

export const CASTS_ENV = 'ORIVON_CALL_CASTS'
const CASTS_MARK = '__orivon_call_casts'
/** The function that empties the cache, for whoever puts another function in a table slot. */
export const CASTS_FORGET = '__orivon_casts_forget'
/** A table of one, where the guest puts the function that prints a line, and the section that holds the lines. */
export const CASTS_HOOK = '__orivon_casts_hook'
export const CASTS_LINES = 'orivon.casts'
/** The function that says which type a table slot holds, and the table the host fills with what it makes (casts-late.ts). */
export const CASTS_TYPE_OF = '__orivon_casts_type_of'
export const CASTS_ADAPTERS = '__orivon_casts_adapters'

/** Exported where a call through a slot this thread has yet to fill asks the host first, which looks at what other threads did. */
export const CASTS_FETCH = '__orivon_casts_fetch'

/** Whether no thread of such a program has to be waited for when another one gives a table slot a function. */
export const fetchesSlots = (info: ModuleInfo): boolean => info.exports.some((entry) => entry.name === CASTS_FETCH)

export const allowsCasts = (info: ModuleInfo): boolean => info.exports.some((entry) => entry.name === CASTS_MARK)

/** A tiny module of an array type: what the cache is made of, which an engine without WebAssembly GC refuses. */
const GC_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x5e, 0x7f, 1])

export const engineHasCasts = (wasm: typeof WebAssembly): boolean => wasm.validate(GC_PROBE)

/** Whether a family's first program, started with this environment, has it. */
export const asksForCasts = (env: readonly string[]): boolean => !env.includes(`${CASTS_ENV}=0`)

/** What a program that trapped on such a call is told, after the engine's own words. */
export function castHint (message: string, info: ModuleInfo): string {
  if (!message.includes('signature mismatch') || info.castsRefused !== true) return ''
  return `
a function was called through a pointer of another type, which Linux allows and wasm does not: start the program without ${CASTS_ENV}=0 to run such calls`
}

const CALL = 0x10
const CALL_INDIRECT = 0x11
const RETURN_CALL_INDIRECT = 0x13
const END = 0x0b
/** The most parameters of the all-i32 types a module that loads libraries is also given, for their functions. */
const LIBRARY_PARAMETERS = 6
/** The cache's entries: at least this many, twice the table it starts with, and no more than the second. */
const CACHE_ENTRIES = [1024, 65_536] as const

const nameOf = (type: FunctionType): string => `${type.parameters.join()}>${type.results.join()}`
const writable = (type: FunctionType): boolean => type.results.length <= 1 && [...type.parameters, ...type.results].every((kind) => BYTES[kind] !== undefined)

function typeEntry ({ parameters, results }: FunctionType): number[] {
  const bytes = (kinds: FunctionType['parameters']): number[] => [...leb(kinds.length), ...kinds.map((kind) => BYTES[kind] as number)]
  return [FUNC_TYPE, ...bytes(parameters), ...bytes(results)]
}

interface Site {
  readonly at: number
  readonly end: number
  readonly type: number
  /** A `return_call_indirect`, with which C++ ends a function: the callee takes the place of the caller's frame. */
  readonly last: boolean
}

/** The `call_indirect`s and `return_call_indirect`s of one body through table 0. */
function sitesOf (bytes: Uint8Array, start: number, end: number): Site[] {
  const reader = new Reader(bytes, start, end)
  const groups = reader.unsigned()
  for (let index = 0; index < groups; index++) { reader.unsigned(); blockType(reader) }
  const found: Site[] = []
  let at = reader.at
  const skip = (): void => { while (((bytes[at++] as number) & 0x80) !== 0) continue }
  while (at < end) {
    // The commonest instructions are stepped over here: a large program has millions, and it waits for this to start.
    const op = bytes[at] as number
    if ((op >= 0x45 && op <= 0xc4) || op === END || op === 0x05 || op === 0x1a) at++
    else if ((op >= 0x20 && op <= 0x24) || op === 0x41 || op === 0x42 || op === 0x0c || op === 0x0d || op === CALL) { at++; skip() }
    else if (op >= 0x28 && op <= 0x3e) {
      const flags = bytes[++at] as number
      skip()
      // Bit 6 of the alignment says a memory's number follows.
      if ((flags & 0x40) !== 0) skip()
      skip()
    } else if (op === CALL_INDIRECT || op === RETURN_CALL_INDIRECT) {
      reader.at = at + 1
      const type = reader.unsigned()
      if (reader.unsigned() === 0) found.push({ at, end: reader.at, type, last: op === RETURN_CALL_INDIRECT })
      at = reader.at
    } else {
      reader.at = at
      instruction(reader)
      at = reader.at
    }
  }
  return found
}

const named = (name: string): number[] => {
  const bytes = new TextEncoder().encode(name)
  return [...leb(bytes.length), ...bytes]
}

/** The order the sections that are not custom stand in. */
const ORDER: readonly number[] = [SECTION.TYPE, SECTION.IMPORT, SECTION.FUNCTION, SECTION.TABLE, SECTION.MEMORY, SECTION.TAG, SECTION.GLOBAL,
  SECTION.EXPORT, SECTION.START, SECTION.ELEMENT, SECTION.DATA_COUNT, SECTION.CODE, SECTION.DATA]

const entries = (bytes: Uint8Array, found: Section | undefined): number => found === undefined ? 0 : new Reader(bytes, found.body, found.end).unsigned()

/** The initial length of the table a module calls through. */
function tableLength (bytes: Uint8Array, info: ModuleInfo, table: Section | undefined): number {
  for (const entry of info.imports) if (entry.kind === 'table') return entry.limits.minimum
  if (table === undefined) return 0
  const reader = new Reader(bytes, table.body, table.end)
  reader.unsigned()
  reader.value()
  return reader.limits().minimum
}

function rewrite (bytes: Uint8Array): Uint8Array {
  const all = withoutPlaces(bytes, sections(bytes))
  const find = (id: number): Section | undefined => all.find((entry) => entry.id === id)
  const types = find(SECTION.TYPE)
  const functions = find(SECTION.FUNCTION)
  const code = find(SECTION.CODE)
  if (types === undefined || functions === undefined || code === undefined) return bytes
  const info = readModuleInfo(bytes)
  if (allowsCasts(info)) return bytes
  const firstType = typeCount(bytes, types)

  const added: number[][] = []
  const addType = (type: FunctionType): number => firstType + added.push(typeEntry(type)) - 1
  const known = new Map<string, Known>()
  const held = tableTypes(bytes, info, all)
  info.types.forEach((type, index) => { if (held?.has(index) !== false && writable(type) && !known.has(nameOf(type))) known.set(nameOf(type), { index, type }) })
  if (info.dynamic !== undefined) {
    for (let count = 0; count <= LIBRARY_PARAMETERS; count++) {
      for (const results of [[], ['i32' as const]]) {
        const type: FunctionType = { parameters: Array<'i32'>(count).fill('i32'), results }
        if (!known.has(nameOf(type))) known.set(nameOf(type), { index: addType(type), type })
      }
    }
  }
  const list: Choice[] = [...known.values()].map((other, number) => ({ ...other, number }))
  const numbered = new Map(list.map((other) => [nameOf(other.type), other]))

  /** The lines the module may print, each the numbers of the type it has and the type it was called as. */
  const pairs: number[] = []
  const said = (has: Choice, wants: Choice): number | undefined =>
    worthSaying(has.type, wants.type) ? pairs.push(has.number, wants.number) / 2 - 1 : undefined

  const importedCount = importedFunctions(bytes, find(SECTION.IMPORT))
  const count = entries(bytes, code)
  const firstStub = importedCount + count
  const unheld: FunctionType[] = []
  /** The types that have a stub, in order: the function `firstStub + n` is the nth's. */
  const stubbed = new Map<string, { ordinal: number, wanted: Choice, others: Choice[] }>()
  const stubOf = (type: number): { ordinal: number, wanted: Choice } | undefined => {
    const wanted = info.types[type]
    if (wanted === undefined || !writable(wanted)) return undefined
    let made = stubbed.get(nameOf(wanted))
    if (made === undefined) {
      // A type called but not in the table has a number of its own.
      let named = numbered.get(nameOf(wanted))
      if (named === undefined) {
        named = { index: type, type: wanted, number: list.length + unheld.push(wanted) - 1 }
      }
      const others = candidates(list, named)
      // Nothing else in the table could be meant, nor filled later: the call stays as it is.
      if (others.length === 0 && held !== undefined) return undefined
      made = { ordinal: stubbed.size, wanted: { ...named, index: type }, others }
      stubbed.set(nameOf(wanted), made)
    }
    return made
  }

  // The array's type, which the sites name, comes first of what is added after the library types.
  const array = firstType + added.push([ARRAY_TYPE, I32, 1]) - 1
  const length = tableLength(bytes, info, find(SECTION.TABLE))
  let size: number = CACHE_ENTRIES[0]
  while (size < CACHE_ENTRIES[1] && size < 2 * length) size *= 2
  const hookType = addType({ parameters: ['i32'], results: [] })
  const tables = info.imports.filter((entry) => entry.kind === 'table').length + entries(bytes, find(SECTION.TABLE))
  const resolveType = addType({ parameters: ['i32', 'i32'], results: ['i32'] })
  const cache: Cache = {
    array,
    global: info.imports.filter((entry) => entry.kind === 'global').length + entries(bytes, find(SECTION.GLOBAL)),
    size,
    hookTable: tables,
    hookType
  }
  // Every type of the module that can be written, so that no function of its own is one the host cannot name.
  const typed = new Map<string, Known>(known)
  info.types.forEach((type, index) => { if (writable(type) && !typed.has(nameOf(type))) typed.set(nameOf(type), { index, type }) })

  const reader = new Reader(bytes, code.body, code.end)
  reader.unsigned()
  const bodies: Uint8Array[] = []
  for (let index = 0; index < count; index++) {
    const sizeAt = reader.at
    const bodySize = reader.unsigned()
    const start = reader.at
    reader.at += bodySize
    const sites = sitesOf(bytes, start, start + bodySize).flatMap((found) => {
      const made = stubOf(found.type)
      return made === undefined ? [] : [{ ...found, ...made }]
    })
    if (sites.length === 0) { bodies.push(bytes.subarray(sizeAt, start + bodySize)); continue }
    // The body gains one i32 local, numbered after its parameters and the locals it declares.
    const locals = new Reader(bytes, start, start + bodySize)
    const groups = locals.unsigned()
    const declared = locals.at
    let local = info.types[info.functions[importedCount + index] as number]?.parameters.length as number
    for (let group = 0; group < groups; group++) { local += locals.unsigned(); blockType(locals) }
    const parts: Uint8Array[] = [new Uint8Array(leb(groups + 1)), bytes.subarray(declared, locals.at), new Uint8Array([1, I32])]
    let copied = locals.at
    for (const found of sites) {
      parts.push(bytes.subarray(copied, found.at), new Uint8Array(site(cache, found.wanted, found.ordinal, firstStub + found.ordinal, local, found.last)))
      copied = found.end
    }
    parts.push(bytes.subarray(copied, start + bodySize))
    const body = joined(parts)
    bodies.push(joined([leb(body.length), body]))
  }

  // Nothing to change: the module stays as it came. One that loads libraries is marked, so that theirs are rewritten.
  if (stubbed.size === 0 && info.dynamic === undefined) return bytes

  const signatures: number[] = []
  const stubs: Uint8Array[] = []
  // The functions that print and resolve follow the stubs.
  const say = firstStub + stubbed.size
  const resolve = say + 1
  for (const made of stubbed.values()) {
    signatures.push(addType({ parameters: [...made.wanted.type.parameters, 'i32'], results: made.wanted.type.results }))
    stubs.push(slowStub(cache, made.wanted, made.ordinal, say, { resolve, table: tables + 1, number: made.wanted.number }, made.others.map((other) => ({ ...other, said: said(other, made.wanted) }))))
  }
  signatures.push(hookType)
  stubs.push(sayBody(cache))
  signatures.push(resolveType)
  stubs.push(resolveBody(cache.hookTable, resolveType))
  // array.fill: every entry 0 again. The flags of the lines printed lie past them and stay.
  const forget = firstStub + stubs.length
  signatures.push(addType({ parameters: [], results: [] }))
  const fill = [0, 0x23, ...leb(cache.global), 0x41, 0, 0x41, 0, 0x41, ...constant(size), 0xfb, 0x10, ...leb(array), END]
  stubs.push(joined([leb(fill.length), fill]))
  const typeOf = firstStub + stubs.length
  signatures.push(addType({ parameters: ['i32'], results: ['i32'] }))
  stubs.push(typeOfBody([...typed.values()]))

  const codeBody = joined([leb(count + stubs.length), ...bodies, ...stubs])
  const global = [0x64, ...constant(array), 0, 0x41, ...constant(size + pairs.length / 2), 0xfb, 0x07, ...leb(array), END]
  // Entry 0 prints, entry 1 resolves; the second table grows with what the host makes.
  const hooks = [0x70, 1, 2, 2]
  const adapters = [0x70, 0, 0]
  const exported = [[...named(CASTS_MARK), 0, 0], [...named(CASTS_FORGET), 0, ...leb(forget)], [...named(CASTS_HOOK), 1, ...leb(cache.hookTable)],
    [...named(CASTS_ADAPTERS), 1, ...leb(cache.hookTable + 1)], [...named(CASTS_TYPE_OF), 0, ...leb(typeOf)],
    ...(held === undefined ? [[...named(CASTS_FETCH), 0, ...leb(resolve)]] : [])]
  const empty = (id: number): Section => ({ id, start: 0, body: 0, end: 0 })
  const grown = (id: number, items: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array => {
    const found = find(id)
    return found === undefined ? extended(new Uint8Array([0]), { ...empty(id), end: 1 }, items) : extended(bytes, found, items)
  }
  const changed = new Map<number, Uint8Array>([
    [SECTION.TYPE, grown(SECTION.TYPE, added)],
    [SECTION.FUNCTION, grown(SECTION.FUNCTION, signatures.map((type) => leb(type)))],
    [SECTION.TABLE, grown(SECTION.TABLE, [hooks, adapters])],
    [SECTION.GLOBAL, grown(SECTION.GLOBAL, [global])],
    [SECTION.EXPORT, grown(SECTION.EXPORT, exported)],
    [SECTION.CODE, joined([[SECTION.CODE, ...leb(codeBody.length)], codeBody])]
  ])

  const parts: Uint8Array[] = [bytes.subarray(0, 8)]
  const missing = [...changed.keys()].filter((id) => find(id) === undefined)
  for (const section of all) {
    const rank = ORDER.indexOf(section.id)
    for (const id of missing.splice(0)) {
      if (rank >= 0 && ORDER.indexOf(id) < rank) parts.push(changed.get(id) as Uint8Array)
      else missing.push(id)
    }
    parts.push(changed.get(section.id) ?? bytes.subarray(section.start, section.end))
  }
  parts.push(...missing.map((id) => changed.get(id) as Uint8Array))
  const note = joined([named(CASTS_LINES), new TextEncoder().encode(JSON.stringify({ types: [...list.map((other) => other.type), ...unheld], pairs, typed: [...typed.values()].map((other) => other.type) }))])
  parts.push(joined([[SECTION.CUSTOM, ...leb(note.length)], note]))
  return joined(parts)
}

/** `bytes` with its indirect calls made to allow another type; as they came where this cannot read them. */
export function allowCallCasts (bytes: Uint8Array): Uint8Array {
  try {
    return rewrite(bytes)
  } catch (error) {
    if (!(error instanceof Unknown)) throw error
    console.warn('orivon WASIX host: a module could not be read to allow calls through a pointer of another type, so one traps (signature mismatch)')
    return bytes
  }
}
