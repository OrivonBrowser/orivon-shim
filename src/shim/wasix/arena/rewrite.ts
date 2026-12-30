// A module rewritten to have the arena: it imports it as memory 1, its own memory stops below it, and every
// instruction that touches a memory asks which of the two the address is in.

import { Moved, namesPlaces } from '../code-metadata.js'
import { MalformedModule, Reader } from '../module-info.js'
import { ARRAY_TYPE, blockType, extended, FUNC_TYPE, HEADER_BYTES, I32, importedFunctions, instruction, joined, leb, type MemoryInstruction, SECTION, type Section, sections, typeCount, Unknown } from '../wasm-code.js'
import { accessHelper, bulkHelper, inline } from './emit.js'
import { ARENA_IMPORT, ARENA_PAGES, OWN_PAGES } from './layout.js'
import { Writer } from './writer.js'

/** `inline` puts the check where the instruction was; `helper` calls a function that holds it. */
export type ArenaForm = 'inline' | 'helper'

const MEMORY_KIND = 2
const SHARED_WITH_MAXIMUM = 3
/** V8's limit on the bytes of one function, which checks put in line can pass: an interpreter's loop does. */
const MOST_FUNCTION = 7_654_321

function name (text: string): number[] {
  const encoded = new TextEncoder().encode(text)
  return [...leb(encoded.length), ...encoded]
}

/** The import section with the program's memory capped below the arena and the arena after it. */
function imports (bytes: Uint8Array, found: Section): Uint8Array {
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  const entries: Array<Uint8Array | readonly number[]> = []
  let memories = 0
  for (let index = 0; index < count; index++) {
    const start = reader.at
    reader.name()
    reader.name()
    const kind = reader.byte()
    if (kind === MEMORY_KIND) {
      memories++
      const limitsAt = reader.at
      const limits = reader.limits()
      if (!limits.shared) throw new Unknown()
      const maximum = Math.min(limits.maximum ?? OWN_PAGES, OWN_PAGES)
      entries.push(joined([bytes.subarray(start, limitsAt), [SHARED_WITH_MAXIMUM, ...leb(limits.minimum), ...leb(maximum)]]))
      continue
    }
    if (kind === 0) reader.unsigned()
    else if (kind === 1) { reader.value(); reader.limits() } else if (kind === 3) { reader.value(); reader.byte() } else if (kind === 4) { reader.byte(); reader.unsigned() } else throw new Unknown()
    entries.push(bytes.subarray(start, reader.at))
  }
  if (memories !== 1) throw new Unknown()
  entries.push([...name(ARENA_IMPORT.module), ...name(ARENA_IMPORT.name), MEMORY_KIND, SHARED_WITH_MAXIMUM, 0, ...leb(ARENA_PAGES)])
  const body = joined([leb(entries.length), ...entries])
  return joined([[SECTION.IMPORT, ...leb(body.length)], body])
}

/** The number of parameters of each type, and of each function of the module's own. */
export function parameterCounts (bytes: Uint8Array, types: Section, functions: Section): number[] {
  const reader = new Reader(bytes, types.body, types.end)
  const byType = Array.from({ length: reader.unsigned() }, () => {
    if (reader.byte() === ARRAY_TYPE) { blockType(reader); reader.byte(); return 0 }
    const params = reader.unsigned()
    for (let index = 0; index < params; index++) blockType(reader)
    const results = reader.unsigned()
    for (let index = 0; index < results; index++) blockType(reader)
    return params
  })
  const list = new Reader(bytes, functions.body, functions.end)
  return Array.from({ length: list.unsigned() }, () => byType[list.unsigned()] ?? 0)
}

interface Helper {
  readonly params: readonly number[]
  readonly results: readonly number[]
  readonly body: number[]
}

class Helpers {
  readonly list: Helper[] = []
  readonly #numbers = new Map<string, number>()
  readonly #first: number

  constructor (first: number) {
    this.#first = first
  }

  call (key: string, make: () => Helper): number[] {
    let number = this.#numbers.get(key)
    if (number === undefined) {
      number = this.list.push(make()) - 1
      this.#numbers.set(key, number)
    }
    return [0x10, ...leb(this.#first + number)]
  }
}

/** The locals a function gains: an address, and up to two more operands of each type. */
export class Scratch {
  readonly types: number[] = []
  readonly #first: number

  constructor (first: number) {
    this.#first = first
  }

  /** Locals of these types, the same ones for the same request: no two are in use at once. */
  take (types: readonly number[]): number[] {
    const used = new Set<number>()
    return types.map((type) => {
      let index = this.types.findIndex((held, at) => held === type && !used.has(at))
      if (index < 0) index = this.types.push(type) - 1
      used.add(index)
      return this.#first + index
    })
  }
}

function replace (out: Writer, found: MemoryInstruction, form: ArenaForm, scratch: Scratch, helpers: Helpers): void {
  if (found.kind === 'bulk') {
    const key = `bulk ${found.code} ${found.segment}`
    out.put(helpers.call(key, () => ({ params: found.params, results: [], body: bulkHelper(found) })))
    return
  }
  // A wait or a notify costs far more than a call.
  if (form === 'helper' || (found.kind === 'atomic' && found.params.length === 3)) {
    const key = JSON.stringify([found.op, found.tail, found.offset, found.align])
    out.put(helpers.call(key, () => ({ params: found.params, results: found.results, body: accessHelper(found) })))
    return
  }
  const [address, ...rest] = scratch.take([I32, ...found.params.slice(1)])
  inline(out, found, address as number, rest)
}

/**
 * Writes into `out` a function's body, size first, with its memory instructions replaced. False, and nothing written,
 * when it has none. `code` is room to write in, taken from the start each time. `steps` gets what moved, where that is asked:
 * a place in the body, and how much further on begins what was there or after it.
 */
function rewritten (bytes: Uint8Array, start: number, end: number, params: number, form: ArenaForm, helpers: Helpers, code: Writer, out: Writer, steps: Array<[number, number]> | undefined): boolean {
  const body = new Reader(bytes, start, end)
  const groups = body.unsigned()
  let declared = 0
  const groupsAt = body.at
  for (let group = 0; group < groups; group++) { declared += body.unsigned(); blockType(body) }
  const codeAt = body.at
  const scratch = new Scratch(params + declared)
  code.at = 0
  let copied = codeAt
  let changed = false
  while (body.at < end) {
    const at = body.at
    const found = instruction(body)
    if (found === undefined) continue
    if (found.kind !== 'bulk' && found.memory !== 0) throw new Unknown()
    code.copy(bytes, copied, at)
    replace(code, found, form, scratch, helpers)
    copied = body.at
    changed = true
    steps?.push([copied - start, code.at - (copied - codeAt)])
  }
  if (!changed) return false
  code.copy(bytes, copied, end)
  const locals = joined([leb(groups + scratch.types.length), bytes.subarray(groupsAt, codeAt), ...scratch.types.map((type) => [1, type])])
  if (steps !== undefined) {
    // The locals grew before all of it.
    const front = locals.length - (codeAt - start)
    for (const step of steps) step[1] += front
    steps.unshift([codeAt - start, front])
  }
  out.unsigned(locals.length + code.at)
  out.put(locals)
  out.put(code.taken())
  return true
}

/**
 * The bytes to compile for a program or library that has the arena. Its memory must already be an imported shared one.
 * Throws for a module this cannot read: one rewritten by halves would read the wrong memory.
 */
export function addArena (bytes: Uint8Array, form: ArenaForm = 'inline'): Uint8Array {
  try {
    return rewrite(bytes, form)
  } catch (error) {
    if (error instanceof Unknown) throw new MalformedModule('the module uses what cannot be rewritten to share memory')
    throw error
  }
}

function rewrite (bytes: Uint8Array, form: ArenaForm): Uint8Array {
  const all = sections(bytes)
  const find = (id: number): Section | undefined => all.find((entry) => entry.id === id)
  const types = find(SECTION.TYPE)
  const importSection = find(SECTION.IMPORT)
  const functions = find(SECTION.FUNCTION)
  const code = find(SECTION.CODE)
  if (types === undefined || importSection === undefined || functions === undefined || code === undefined) throw new Unknown()

  const firstType = typeCount(bytes, types)
  const counts = parameterCounts(bytes, types, functions)
  const reader = new Reader(bytes, code.body, code.end)
  const count = reader.unsigned()
  const imported = importedFunctions(bytes, importSection)
  const helpers = new Helpers(imported + count)
  // Kept only for a module that names places: a large program has millions of accesses.
  const moved = all.some((entry) => namesPlaces(bytes, entry)) ? new Moved() : undefined
  // Room for what an access grows to, so that it is not copied again and again as it grows.
  const bodies = new Writer((code.end - code.body) * 3)
  const room = new Writer(1 << 16)
  for (let index = 0; index < count; index++) {
    const sizeAt = reader.at
    const size = reader.unsigned()
    const start = reader.at
    reader.at = start + size
    const from = bodies.at
    let steps: Array<[number, number]> | undefined
    const change = (as: ArenaForm): boolean => {
      steps = moved === undefined ? undefined : []
      return rewritten(bytes, start, start + size, counts[index] as number, as, helpers, room, bodies, steps)
    }
    if (!change(form)) bodies.copy(bytes, sizeAt, start + size)
    else if (bodies.at - from > MOST_FUNCTION) { bodies.at = from; change('helper') }
    for (const [place, by] of steps ?? []) moved?.note(imported + index, place, by)
  }

  const added = helpers.list
  const signatures = added.map(({ params, results }) => [FUNC_TYPE, params.length, ...params, results.length, ...results])
  const codeBody = joined([leb(count + added.length), bodies.taken(), ...added.map(({ body }) => joined([leb(body.length), body]))])
  const replaced = new Map<Section, Uint8Array>([
    [types, extended(bytes, types, signatures)],
    [importSection, imports(bytes, importSection)],
    [functions, extended(bytes, functions, added.map((_, index) => leb(firstType + index)))],
    [code, joined([[SECTION.CODE, ...leb(codeBody.length)], codeBody])]
  ])
  return joined([bytes.subarray(0, HEADER_BYTES), ...all.map((entry) => replaced.get(entry) ?? moved?.section(bytes, entry) ?? bytes.subarray(entry.start, entry.end))])
}
