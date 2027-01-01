// What the host has to know of a program that `WebAssembly.Module` does not say: the limits of the memory and table it
// imports, the type of each function, which globals can change, and what its dynamic-linking section asks for. Read
// straight from the module's bytes; code and data are skipped. Plain data, so it crosses to a guest's Worker.

import { SIZE_SECTION } from './memory-size.js'

export type ValueKind = 'i32' | 'i64' | 'f32' | 'f64' | 'v128' | 'ref'

export interface FunctionType {
  readonly parameters: readonly ValueKind[]
  readonly results: readonly ValueKind[]
}

export interface Limits {
  readonly minimum: number
  readonly maximum: number | undefined
  readonly shared: boolean
}

export type ImportInfo =
  | { readonly module: string, readonly name: string, readonly kind: 'function', readonly type: number }
  | { readonly module: string, readonly name: string, readonly kind: 'table' | 'memory', readonly limits: Limits }
  | { readonly module: string, readonly name: string, readonly kind: 'global', readonly value: ValueKind, readonly mutable: boolean }
  | { readonly module: string, readonly name: string, readonly kind: 'tag', readonly type: number }

export interface ExportInfo {
  readonly name: string
  readonly kind: 'function' | 'table' | 'memory' | 'global' | 'tag'
  /** Its index in that kind's space, imports first. */
  readonly index: number
}

/** The `dylink.0` section: present on a library and on a main program that can load one. */
export interface DynamicLinking {
  readonly memorySize: number
  /** A power of two, as the section writes it. */
  readonly memoryAlignment: number
  readonly tableSize: number
  readonly tableAlignment: number
  readonly needed: readonly string[]
  readonly runtimePath: readonly string[]
  /** Symbol flags of exports and imports that carry one (weak, thread-local, ...). */
  readonly exportFlags: Readonly<Record<string, number>>
  readonly importFlags: Readonly<Record<string, number>>
}

export interface ModuleInfo {
  readonly types: readonly FunctionType[]
  readonly imports: readonly ImportInfo[]
  readonly exports: readonly ExportInfo[]
  /** The type index of every function, imported ones first. */
  readonly functions: readonly number[]
  /** Every global, imported ones first. */
  readonly globals: ReadonlyArray<{ readonly value: ValueKind, readonly mutable: boolean }>
  readonly dynamic: DynamicLinking | undefined
  /** The page that holds the word with the memory's size, in a program rewritten to have one (memory-size.ts). */
  readonly sizePage?: number
  /** Whether that word is all its `memory.grow` and `memory.size` go by, so that its memory may be grown ahead. */
  readonly goesBySize?: boolean
  /** The functions whose callers in the module go through a table the dynamic linker fills, in its order (interposed.ts). */
  readonly interposed?: readonly string[]
  /**
   * What the module's own segments put in its table, two numbers for each slot: the function's index and its type's, or -1 twice
   * for a slot they leave empty (casts-table.ts). Undefined for a program that loads libraries, whose table others fill too.
   */
  readonly table?: Int32Array | undefined
  /** One of `types` without making the others: how a thread, which is sent them as bytes, looks at a few. */
  readonly typeAt?: (index: number) => FunctionType | undefined
  /** False where no code of the program takes an exception it does not know (catch-all.ts); unsaid, some may. */
  readonly catchesAll?: boolean
  /** Set where the module was compiled without calls of another type, as it was asked (call-casts.ts castHint). */
  readonly castsRefused?: boolean
}

/** A `ModuleInfo` on its way to a thread, its types as bytes where they are many: few threads ever look at one. */
export interface ThreadInfo extends Omit<ModuleInfo, 'types'> {
  readonly types: readonly FunctionType[] | Uint32Array
  /** The exports and the functions of a program that loads libraries, or of a library: JSON, one copy for all threads (`Listed`). */
  readonly listed?: SharedArrayBuffer
}

/** The custom section of a library rewritten by interposed.ts: the names, in the order of its table. */
export const INTERPOSED_SECTION = 'orivon.interposed'

/** The name of its own by whose import a library says that its names go by the first definition (the C library's scrt1.c). */
export const BY_NAME = '__orivon_by_name'

/** Whether it says so. One that does not was linked with -Bsymbolic, as all were before the compiler left that to who asks for it. */
export const goesByName = ({ imports }: ModuleInfo): boolean => imports.some(({ module, name }) => name === BY_NAME && module === 'GOT.mem')

/** The exports as three lists, which read several times faster than an object for each. */
interface Listed { readonly names: string[], readonly kinds: number[], readonly indices: number[], readonly functions: readonly number[] }

const KINDS: readonly ValueKind[] = ['i32', 'i64', 'f32', 'f64', 'v128', 'ref']
const forThreads = new WeakMap<ModuleInfo, ThreadInfo>()

/** How many types there are and where each begins; there, how many parameters, their kinds, how many results, theirs. */
function packed (types: readonly FunctionType[]): Uint32Array {
  const words = [types.length, ...types.map(() => 0)]
  types.forEach(({ parameters, results }, index) => {
    words[index + 1] = words.length
    for (const kinds of [parameters, results]) words.push(kinds.length, ...kinds.map((kind) => KINDS.indexOf(kind)))
  })
  return Uint32Array.from(words)
}

function typeFrom (words: Uint32Array, index: number): FunctionType | undefined {
  if (index < 0 || index >= (words[0] as number)) return undefined
  const kinds = (at: number): ValueKind[] => Array.from(words.subarray(at + 1, at + 1 + (words[at] as number)), (kind) => KINDS[kind] as ValueKind)
  const at = words[index + 1] as number
  return { parameters: kinds(at), results: kinds(at + 1 + (words[at] as number)) }
}

function listedOf ({ exports, functions }: ModuleInfo): SharedArrayBuffer {
  const listed: Listed = { names: exports.map(({ name }) => name), kinds: exports.map(({ kind }) => EXTERNAL_KINDS.indexOf(kind)), indices: exports.map(({ index }) => index), functions }
  const bytes = new TextEncoder().encode(JSON.stringify(listed))
  const shared = new SharedArrayBuffer(bytes.length)
  new Uint8Array(shared).set(bytes)
  return shared
}

/** The program as the thread's Worker reads it, from what `infoForThread` made. */
export function infoOfThread (sent: ThreadInfo): ModuleInfo {
  const { types, listed } = sent
  if (listed !== undefined) {
    let all: Pick<ModuleInfo, 'exports' | 'functions'> | undefined
    const read = (): Pick<ModuleInfo, 'exports' | 'functions'> => {
      if (all !== undefined) return all
      // A decoder takes no shared bytes.
      const { names, kinds, indices, functions } = JSON.parse(new TextDecoder().decode(new Uint8Array(listed).slice())) as Listed
      return all = { exports: names.map((name, at) => ({ name, kind: EXTERNAL_KINDS[kinds[at] as number] as ExportInfo['kind'], index: indices[at] as number })), functions }
    }
    const { listed: _, ...others } = sent
    // orivon:locked-global -- the target is a new object of this module's, never a page global
    return Object.defineProperties(infoOfThread(others), {
      exports: { enumerable: true, get: () => read().exports },
      functions: { enumerable: true, get: () => read().functions }
    })
  }
  if (!(types instanceof Uint32Array)) return sent as ModuleInfo
  let read: FunctionType[] | undefined
  const info = { ...sent, typeAt: (index: number) => typeFrom(types, index) } as unknown as ModuleInfo
  return Object.defineProperty(info, 'types', { enumerable: true, get: () => read ??= Array.from({ length: types[0] as number }, (_, index) => typeFrom(types, index) as FunctionType) })
}

/**
 * What a thread of the program needs of it, which is copied to its Worker each time one starts: without libraries no function is
 * looked for by its name but by `dlsym`, and a large program has tens of thousands. With libraries any may be, by few threads:
 * they are sent as bytes all threads share, which one that asks reads.
 */
export function infoForThread (info: ModuleInfo): ThreadInfo {
  let small = forThreads.get(info)
  if (small === undefined && info.dynamic !== undefined) {
    forThreads.set(info, small = { ...info, types: packed(info.types), functions: [], exports: [], listed: listedOf(info) })
  }
  if (small === undefined) {
    // guest/local/static-symbols.ts, and code the program makes, which imports by name (guest/local/code.ts)
    const named = info.imports.some((entry) => entry.kind === 'function' && ['dlsym', 'code_install', 'code_keep'].includes(entry.name))
    const exports = info.exports.filter((entry) => entry.kind === 'global' || (named && entry.kind === 'function'))
    forThreads.set(info, small = { ...info, types: packed(info.types), functions: [], exports })
  }
  return small
}

export class MalformedModule extends Error {}

const SECTION = { CUSTOM: 0, TYPE: 1, IMPORT: 2, FUNCTION: 3, GLOBAL: 6, EXPORT: 7 } as const
const EXTERNAL_KINDS = ['function', 'table', 'memory', 'global', 'tag'] as const
const DYLINK = { MEMORY: 1, NEEDED: 2, EXPORTS: 3, IMPORTS: 4, RUNTIME_PATH: 5 } as const
/** `\0asm`, version 1: a core module, not a script or a component. */
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
/** No engine takes more types, functions, imports, exports or globals than this, nor more sections. */
export const MOST_ITEMS = 1_000_000
/** The most parameters or results of one function type, as engines have it. */
const MOST_VALUES = 1000
const SHORT_NAME = 16
const decoder = new TextDecoder()
/** The most bytes a 64-bit number takes. */
const LEB_BYTES = 10

export class Reader {
  readonly bytes: Uint8Array
  at: number
  readonly end: number

  constructor (bytes: Uint8Array, at: number, end: number) {
    if (end > bytes.length) throw new MalformedModule('a section runs past the end of the module')
    this.bytes = bytes
    this.at = at
    this.end = end
  }

  byte (): number {
    if (this.at >= this.end) throw new MalformedModule('a section ends in the middle of a value')
    return this.bytes[this.at++] as number
  }

  /** An unsigned LEB128 of up to 64 bits, as a number: a 64-bit limit past 2^53 loses its low bits, which no caller reads. */
  unsigned (): number {
    let value = 0
    for (let index = 0, scale = 1; index < LEB_BYTES; index++, scale *= 128) {
      const byte = this.byte()
      value += (byte & 0x7f) * scale
      if ((byte & 0x80) === 0) return value
    }
    throw new MalformedModule('a number is longer than 64 bits')
  }

  skipLeb (): void {
    while ((this.byte() & 0x80) !== 0) continue
  }

  name (): string {
    const from = this.skipName()
    // Most names are a few letters, which are read faster than a decoder is called.
    if (this.at - from <= SHORT_NAME) {
      let text = ''
      let at = from
      for (; at < this.at && (this.bytes[at] as number) < 0x80; at++) text += String.fromCharCode(this.bytes[at] as number)
      if (at === this.at) return text
    }
    return decoder.decode(this.bytes.slice(from, this.at))
  }

  /** Reads past a name, and answers where its text begins. */
  skipName (): number {
    const length = this.unsigned()
    const from = this.at
    this.at += length
    if (this.at > this.end) throw new MalformedModule('a name runs past the end of its section')
    return from
  }

  list<T> (read: () => T, most: number = MOST_ITEMS): T[] {
    const length = this.unsigned()
    // Every item takes a byte or more, so a longer list is a lie, refused before anything is made for it.
    if (length > this.end - this.at) throw new MalformedModule('a list is longer than its section')
    if (length > most) throw new MalformedModule('a list is longer than an engine takes')
    return Array.from({ length }, read)
  }

  value (): ValueKind {
    const byte = this.byte()
    switch (byte) {
      case 0x7f: return 'i32'
      case 0x7e: return 'i64'
      case 0x7d: return 'f32'
      case 0x7c: return 'f64'
      case 0x7b: return 'v128'
      // (ref null ht) and (ref ht) name their heap type after the byte.
      case 0x63: case 0x64: this.skipLeb(); return 'ref'
      default: return 'ref'
    }
  }

  limits (): Limits {
    const flags = this.byte()
    const minimum = this.unsigned()
    return { minimum, maximum: (flags & 1) !== 0 ? this.unsigned() : undefined, shared: (flags & 2) !== 0 }
  }
}

function functionType (reader: Reader): FunctionType {
  const form = reader.byte()
  // The array type call-casts.ts adds for its cache: no function has it.
  if (form === 0x5e) { reader.value(); reader.byte(); return { parameters: ['ref'], results: ['ref'] } }
  // A type in a recursive group or marked as a subtype wraps the function type; the compilers these programs come from emit neither.
  if (form !== 0x60) throw new MalformedModule(`type form 0x${form.toString(16)} is not a function's`)
  return { parameters: reader.list(() => reader.value(), MOST_VALUES), results: reader.list(() => reader.value(), MOST_VALUES) }
}

function importEntry (reader: Reader): ImportInfo {
  const module = reader.name()
  const name = reader.name()
  switch (EXTERNAL_KINDS[reader.byte()]) {
    case 'function': return { module, name, kind: 'function', type: reader.unsigned() }
    case 'table': reader.value(); return { module, name, kind: 'table', limits: reader.limits() }
    case 'memory': return { module, name, kind: 'memory', limits: reader.limits() }
    case 'global': return { module, name, kind: 'global', value: reader.value(), mutable: reader.byte() === 1 }
    case 'tag': reader.byte(); return { module, name, kind: 'tag', type: reader.unsigned() }
    default: throw new MalformedModule(`the import ${module}.${name} is of no kind this host knows`)
  }
}

/** Skips a constant expression: what a global starts as. */
function skipExpression (reader: Reader): void {
  for (;;) {
    const opcode = reader.byte()
    if (opcode === 0x0b) return
    // array.new_default, the only instruction of the GC prefix a global here starts with.
    if (opcode === 0xfb) { reader.skipLeb(); reader.skipLeb(); continue }
    if (opcode === 0x43) reader.at += 4 // f32.const
    else if (opcode === 0x44) reader.at += 8 // f64.const
    else if (opcode === 0xfd) { reader.skipLeb(); reader.at += 16 } // v128.const
    else if (opcode === 0x41 || opcode === 0x42 || opcode === 0x23 || opcode === 0xd0 || opcode === 0xd2) reader.skipLeb()
    // Anything left is an extended-constant operator (i32.add and its like), which has no immediate.
  }
}

function dynamicSection (reader: Reader): DynamicLinking {
  let memory = { memorySize: 0, memoryAlignment: 0, tableSize: 0, tableAlignment: 0 }
  let needed: string[] = []
  let runtimePath: string[] = []
  const exportFlags: Record<string, number> = {}
  const importFlags: Record<string, number> = {}
  while (reader.at < reader.end) {
    const kind = reader.byte()
    const size = reader.unsigned()
    const end = reader.at + size
    if (end > reader.end) throw new MalformedModule('a dylink.0 part runs past its section')
    const part = new Reader(reader.bytes, reader.at, end)
    if (kind === DYLINK.MEMORY) memory = { memorySize: part.unsigned(), memoryAlignment: part.unsigned(), tableSize: part.unsigned(), tableAlignment: part.unsigned() }
    else if (kind === DYLINK.NEEDED) needed = part.list(() => part.name())
    else if (kind === DYLINK.EXPORTS) part.list(() => { const name = part.name(); exportFlags[name] = part.unsigned() })
    else if (kind === DYLINK.IMPORTS) part.list(() => { const module = part.name(); const name = part.name(); importFlags[`${module}.${name}`] = part.unsigned() })
    else if (kind === DYLINK.RUNTIME_PATH) runtimePath = part.list(() => part.name())
    reader.at = end
  }
  return { ...memory, needed, runtimePath, exportFlags, importFlags }
}

export function readModuleInfo (bytes: Uint8Array): ModuleInfo {
  let types: FunctionType[] = []
  let imports: ImportInfo[] = []
  let exports: ExportInfo[] = []
  let own: number[] = []
  let ownGlobals: Array<{ value: ValueKind, mutable: boolean }> = []
  let dynamic: DynamicLinking | undefined
  let sizePage: number | undefined
  let goesBySize = false
  let interposed: string[] | undefined
  if (HEADER.some((byte, index) => bytes[index] !== byte)) throw new MalformedModule('these bytes are not a WebAssembly module')
  const file = new Reader(bytes, HEADER.length, bytes.length)
  while (file.at < file.end) {
    const id = file.byte()
    const size = file.unsigned()
    const reader = new Reader(bytes, file.at, file.at + size)
    file.at = reader.end
    if (id === SECTION.TYPE) types = reader.list(() => functionType(reader))
    else if (id === SECTION.IMPORT) imports = reader.list(() => importEntry(reader))
    else if (id === SECTION.FUNCTION) own = reader.list(() => reader.unsigned())
    else if (id === SECTION.GLOBAL) {
      ownGlobals = reader.list(() => {
        const value = reader.value()
        const mutable = reader.byte() === 1
        skipExpression(reader)
        return { value, mutable }
      })
    } else if (id === SECTION.EXPORT) {
      exports = reader.list(() => {
        const name = reader.name()
        const kind = EXTERNAL_KINDS[reader.byte()]
        if (kind === undefined) throw new MalformedModule(`the export ${name} is of no kind this host knows`)
        return { name, kind, index: reader.unsigned() }
      })
    } else if (id === SECTION.CUSTOM) {
      const name = reader.name()
      if (name === 'dylink.0') dynamic = dynamicSection(reader)
      else if (name === SIZE_SECTION) {
        sizePage = reader.unsigned()
        goesBySize = reader.at < reader.end && reader.byte() === 1
      }
      else if (name === INTERPOSED_SECTION) interposed = reader.list(() => reader.name())
    }
  }
  const functions = [...imports.flatMap((entry) => entry.kind === 'function' ? [entry.type] : []), ...own]
  const globals = [...imports.flatMap((entry) => entry.kind === 'global' ? [{ value: entry.value, mutable: entry.mutable }] : []), ...ownGlobals]
  return { types, imports, exports, functions, globals, dynamic, ...(sizePage === undefined ? {} : { sizePage, goesBySize }), ...(interposed === undefined ? {} : { interposed }) }
}
